import { h, ministryChoices, field, val, opts, byName, sum, money, today, fmtDate, ageFromBirthday, modal, menu, confirmDialog, toast, download, toCsv, empty, attendanceCount, avatar, photoPicker, bulkBar, pdfHeader, printPage, niceOpts, amountLooksRight, inIds } from '../ui.js';
import { icon } from '../icons.js';
import { idCards } from './printables.js';
import { parseCSV } from '../csv.js';
import { isXlsx, readXlsx } from '../xlsx.js';
import { rowsToMemberRecords, planMemberImport, splitMinistryNames, matchMinistry, prettyMinistryName, normalizePhone, isValidEmail } from '../importers.js';
import { TYPES as TX_TYPES, METHODS, typesFor, givingTabsOf } from './finance.js';

// 'inactive' covers a member who has simply stopped attending; 'deceased' is kept as its own,
// separate status rather than folded into 'inactive' so reports and the members list can tell
// the two apart at a glance.
export const STATUSES = ['member', 'visitor', 'new convert', 'inactive', 'deceased'];
const GENDERS = ['', 'female', 'male'];
const MARITAL = ['', 'Single', 'Married', 'Divorced', 'Widowed'];
// Giving types a member's own profile can quick-record against — excludes 'expense' (not
// something a member "gives") and 'pledge payment' (that flow needs a pledge picked from
// finance.js's txForm, which is more machinery than belongs in a quick add-on-the-spot form).
const GIVING_TYPES = TX_TYPES.filter((t) => t !== 'expense' && t !== 'pledge payment');

// Which member is open in the detail pane, and which of its tabs — kept at module scope (like
// main.js's own pendingMemberQuery/pendingMinistryId) rather than as local state inside
// membersView(), because every mutation (an edit, a bulk action, recording giving) calls the
// app's outer rerender(), which throws away and rebuilds this whole view from scratch. Without
// this surviving the remount, recording a gift from someone's Giving tab would bounce you back
// to an empty, unselected list every time you saved one.
let selectedMemberId = null;
// Another screen (a ministry's member list) asks for one person's profile: it opens on their Overview.
// `back` ({ label, tab }) adds a "‹ Back to …" button above the list, to return to where they came from.
let returnTo = null;
// Another screen (Home's "Add IDs", "Open visitors", "Send greeting") opens the list already filtered:
// { status, gender, clockin, sort } as in the drop-downs, or { ids, label, kind } for a named group of
// people (today's birthdays, who missed the last 3 services) shown with a "Show everyone" link.
let presetFilters = null;
export function showMembersFiltered(filters) { presetFilters = filters; selectedMemberId = null; }
export function showMemberProfile(id, back = null) { selectedMemberId = id; mobileDetailHidden = false; activeDetailTab = 'details'; returnTo = back; }
let activeDetailTab = 'details';
// On phone, "‹ Back to list" hides the detail pane without clearing selectedMemberId (so the
// same member's still there if you tap back into the list) — but a remount doesn't know that on
// its own: it just sees selectedMemberId still set and would reselect that member, which on
// phone means re-showing the detail pane and silently undoing "Back". A remount can happen at
// any moment thanks to a *background* sync's render() (see main.js's isEditingPage/sync()), not
// just something the person did — so this needs to survive it the same way selectedMemberId
// does. True only while genuinely showing the detail pane on phone; irrelevant on desktop, where
// both panes are always visible.
let mobileDetailHidden = false;

export function memberForm({ repo, user, ministries, households, member = {}, onDone }) {
  const isLeader = user.role === 'leader';
  const mine = new Set(member.ministryIds ?? []);
  // Each main ministry followed by its sub-ministries ("Women Ministry › Joy").
  const ids = new Set(ministries.map((m) => m.id)), isSub = (m) => m.parentId && ids.has(m.parentId);
  const parentName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const ordered = ministries.filter((m) => !isSub(m)).sort(byName).flatMap((m) => [m, ...ministries.filter((x) => x.parentId === m.id).sort(byName)]);
  const boxes = ordered.map((m) => h('label', { class: `check ${isSub(m) ? 'sub-check' : ''}`.trim() },
    h('input', { type: 'checkbox', name: 'min', value: m.id, checked: mine.has(m.id) }), ' ', isSub(m) ? `${parentName[m.parentId]} › ${m.name}` : m.name));
  let photo = member.photo ?? null;
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const ministryIds = [...f.querySelectorAll('input[name=min]:checked')].map((c) => c.value);
    if (isLeader && !ministryIds.length) return toast('Pick at least one of your ministries.', 'err');
    let householdId = val(f, 'householdId') || undefined;
    const newHousehold = f.elements.newHousehold ? val(f, 'newHousehold') : '';
    if (newHousehold) householdId = await repo.save('households', { name: newHousehold, address: val(f, 'address') });
    else if (householdId && val(f, 'address')) {
      const hh = households.find((x) => x.id === householdId);
      if (hh && hh.address !== val(f, 'address')) await repo.save('households', { ...hh, address: val(f, 'address') });
    }
    const id = await repo.save('members', { ...member, name: val(f, 'name'), phone: val(f, 'phone'), phone2: val(f, 'phone2'), email: val(f, 'email'),
      gender: val(f, 'gender'), birthday: val(f, 'birthday'), status: val(f, 'status'), joined: val(f, 'joined') || today(),
      householdId, notes: val(f, 'notes'), ministryIds,
      hometown: val(f, 'hometown'), maritalStatus: val(f, 'maritalStatus'), children: val(f, 'children'), occupation: val(f, 'occupation'),
      fatherName: val(f, 'fatherName'), motherName: val(f, 'motherName'), deviceUserId: val(f, 'deviceUserId') || undefined, photo: photo ?? undefined,
      // Where they stay is kept on the member (it used to go only to their household, so a member with
      // no household lost it). A leader's form has no Address box: their edit keeps what was there.
      address: f.elements.address ? (val(f, 'address') || undefined) : member.address });
    toast(member.id ? 'Member updated' : 'Member added'); onDone?.(id);
  } },
    photoPicker(photo, (p) => { photo = p; }, { round: true, label: 'Passport picture' }),
    h('p', { class: 'hint' }, '* Required — everything else is optional.'),
    h('div', { class: 'row' },
      field('Full name *', h('input', { name: 'name', required: true, value: member.name ?? '', autocomplete: 'off' })),
      field('Phone', h('input', { name: 'phone', type: 'tel', value: member.phone ?? '', placeholder: '024 123 4567' })),
      field('Other phone', h('input', { name: 'phone2', type: 'tel', value: member.phone2 ?? '', placeholder: 'A second number, if any' })),
      field('Email', h('input', { name: 'email', type: 'email', value: member.email ?? '' })),
      field('Gender', h('select', { name: 'gender' }, opts(GENDERS.map((g) => [g, g || '—']), member.gender ?? ''))),
      field('Birthday', h('input', { name: 'birthday', type: 'date', value: member.birthday ?? '' })),
      // Status/Date joined are technically optional (both come pre-filled with a sensible
      // default -- 'member' and today -- so there's nothing to leave blank), unlike the fields
      // above/below that submit empty when untouched. Left unlabeled rather than "(optional)"
      // for that reason, and unlike "*" fields they're never blocked at submit.
      field('Status', h('select', { name: 'status' }, opts(STATUSES, member.status ?? 'member'))),
      field('Date joined', h('input', { name: 'joined', type: 'date', value: member.joined ?? today() })),
      !isLeader && field('Household / family', h('select', { name: 'householdId' }, h('option', { value: '' }, '— none —'), opts(households.slice().sort(byName).map((x) => [x.id, x.name]), member.householdId))),
      !isLeader && field('…or new household', h('input', { name: 'newHousehold', placeholder: 'e.g. Mensah family' })),
      !isLeader && field('Address', h('input', { name: 'address', placeholder: 'Where they stay', value: member.address ?? households.find((x) => x.id === member.householdId)?.address ?? '' })),
      field('Hometown', h('input', { name: 'hometown', value: member.hometown ?? '' })),
      field('Marital status', h('select', { name: 'maritalStatus' }, opts([...new Set([...MARITAL, member.maritalStatus].filter((g) => g !== undefined))].map((g) => [g, g || '—']), member.maritalStatus ?? ''))),
      field('Number of children', h('input', { name: 'children', type: 'number', min: '0', inputmode: 'numeric', value: member.children ?? '' })),
      field('Occupation', h('input', { name: 'occupation', value: member.occupation ?? '' })),
      field("Father's name", h('input', { name: 'fatherName', value: member.fatherName ?? '' })),
      field("Mother's name", h('input', { name: 'motherName', value: member.motherName ?? '' })),
      field('Clock-in device ID', h('input', { name: 'deviceUserId', value: member.deviceUserId ?? '', placeholder: 'e.g. 1024' }), 'The person/employee number this member is enrolled as on the attendance clock-in device.')),
    // Ministries is the one field whose required-ness depends on who's filling the form out: a
    // leader can only add/edit members within their own ministries, so it's enforced (see the
    // onsubmit check above) for them specifically, and left optional for everyone else.
    field(isLeader ? 'Ministries *' : 'Ministries', h('div', {}, boxes.length ? boxes : h('span', { class: 'hint' }, 'No ministries yet.'))),
    field('Notes', h('textarea', { name: 'notes', rows: 2 }, member.notes ?? '')),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, member.id ? 'Save changes' : 'Add member')));
  return f;
}

// A quick color cue in the list and the detail header — same five statuses the Edit form
// itself offers (STATUSES above). 'member'/'new convert' keep the plain default pill (a light
// teal wash) since those are the two unremarkable, expected states; 'visitor'/'deceased' reuse
// the app's existing warn/bad pill colors, and 'inactive' gets a new plain gray one.
const STATUS_PILL_CLASS = { visitor: 'warn', deceased: 'bad', inactive: 'muted' };
const statusPill = (status) => h('span', { class: `pill ${STATUS_PILL_CLASS[status] ?? ''}` }, status);

// ---- an upload's review window: fix what couldn't be read, person by person, before anything is saved ----
// toFix: the planned import actions that have problems (see planMemberImport). Each person gets a box
// for each detail that needs fixing, filled in with what the sheet said. "Save all" checks every box,
// puts the fixed values into the actions and resolves true; closing or "Cancel upload" resolves false
// (nothing is saved). A box left empty is saved without that detail, and stays on the "things to
// check" list shown afterwards.
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function reviewImport(toFix, readyCount) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    const thisYear = Number(today().slice(0, 4));
    const two = (n) => String(n).padStart(2, '0');
    const items = toFix.map((a) => {
      const issue = Object.fromEntries(a.issues.map((i) => [i.field, i]));
      const controls = [], boxes = [];
      if (issue.email) {
        const inp = h('input', { type: 'email', value: issue.email.value ?? '', placeholder: 'name@example.com', autocomplete: 'off' });
        controls.push({ field: 'email', read: () => { const v = inp.value.trim(); if (!v) return {}; return isValidEmail(v) ? { value: v.toLowerCase() } : { error: 'Email: it needs an @ and a dot, like kofi@gmail.com.' }; } });
        boxes.push(field('Email', inp));
      }
      if (issue.birthday) {
        const day = h('select', { 'aria-label': 'Day' }, h('option', { value: '' }, 'Day'), [...Array(31)].map((_, i) => h('option', { value: String(i + 1) }, String(i + 1))));
        const mon = h('select', { 'aria-label': 'Month' }, h('option', { value: '' }, 'Month'), MONTH_NAMES.map((n, i) => h('option', { value: String(i + 1) }, n)));
        const yr = h('input', { type: 'number', min: '1900', max: String(thisYear), inputmode: 'numeric', placeholder: 'Year', value: issue.birthday.year ?? '', 'aria-label': 'Year' });
        controls.push({ field: 'birthday', read: () => {
          if (!day.value && !mon.value && !yr.value) return {};
          if (!day.value || !mon.value || !yr.value) return { error: 'Birthday: choose the day, month and year (or clear all three to add it later).' };
          const y = Number(yr.value), iso = `${y}-${two(mon.value)}-${two(day.value)}`, d = new Date(`${iso}T00:00:00`);
          if (y < 1900 || iso > today() || d.getDate() !== Number(day.value)) return { error: `Birthday: ${day.value} ${MONTH_NAMES[mon.value - 1]} ${yr.value} isn't a real date.` };
          return { value: iso };
        } });
        boxes.push(field(issue.birthday.value ? `Birthday (the sheet says “${issue.birthday.value}”)` : 'Birthday', h('div', { class: 'fix-date' }, day, mon, yr)));
      }
      const phoneBox = (key, label, start) => {
        const inp = h('input', { type: 'tel', value: key === 'phone' ? (issue.phone.value ?? '') : '', placeholder: start ? `Starts ${start}…` : '024 123 4567', autocomplete: 'off' });
        controls.push({ field: key, read: () => { const v = inp.value.trim(); if (!v) return {}; const p = normalizePhone(v); return p ? { value: p } : { error: `${label}: “${v}” isn't a phone number.` }; } });
        boxes.push(field(label, inp));
      };
      if (issue.phone) phoneBox('phone', 'Phone');
      if (issue.phone2) phoneBox('phone2', 'Other phone', issue.phone2.start);
      const leaveOut = h('input', { type: 'checkbox' });
      const errBox = h('div', { class: 'fix-err', role: 'alert' });
      const card = h('div', { class: 'fix-card' },
        h('div', { class: 'fix-head' }, avatar(a.fields.name, null, 34), h('div', {}, h('b', {}, a.fields.name),
          h('ul', { class: 'fix-why' }, a.issues.map((i) => h('li', {}, i.message.replace(/ -- /g, ' — ')))))),
        boxes.length > 0 && h('div', { class: 'row' }, boxes),
        h('label', { class: 'check fix-leave' }, leaveOut, ' Leave this person out of the upload'),
        errBox);
      leaveOut.onchange = () => { card.classList.toggle('left-out', leaveOut.checked); card.classList.remove('bad'); errBox.textContent = ''; updateCount(); };
      // Correcting a box clears its red mark straight away (it is checked again on "Save all").
      const clear = () => { card.classList.remove('bad'); errBox.textContent = ''; };
      card.addEventListener('input', clear); card.addEventListener('change', clear);
      return { a, controls, leaveOut, errBox, card };
    });

    const save = () => {
      let firstBad = null;
      const results = items.map((it) => {
        it.errBox.textContent = ''; it.card.classList.remove('bad');
        if (it.leaveOut.checked) return { it, leave: true };
        const read = it.controls.map((c) => ({ c, r: c.read() }));
        const errors = read.filter((x) => x.r.error).map((x) => x.r.error);
        if (errors.length) { it.errBox.textContent = errors.join(' '); it.card.classList.add('bad'); firstBad ??= it.card; }
        return { it, read };
      });
      if (firstBad) { firstBad.scrollIntoView({ behavior: 'smooth', block: 'center' }); toast('A few boxes still need fixing — they are marked in red.', 'err'); return; }
      for (const { it, leave, read } of results) {
        if (leave) { it.a.type = 'skip'; it.a.reason = 'left out'; continue; }
        for (const { c, r } of read) {
          if (!r.value) continue;
          it.a.fields[c.field] = r.value;
          it.a.issues = it.a.issues.filter((i) => i.field !== c.field);
        }
        if (!it.a.issues.length) delete it.a.issues;
      }
      finish(true); m.close();
    };
    const saveBtn = h('button', { type: 'button', class: 'btn', onclick: () => save() });
    function updateCount() { const n = readyCount - items.filter((it) => it.leaveOut.checked).length; saveBtn.textContent = `Save all ${n} ${n === 1 ? 'person' : 'people'}`; }
    const body = h('div', { class: 'fix-list' },
      h('p', {}, `${readyCount - toFix.length} ${readyCount - toFix.length === 1 ? 'person is' : 'people are'} ready. `,
        h('b', {}, `${toFix.length} ${toFix.length === 1 ? 'person has' : 'people have'} details the sheet got wrong`),
        ' — fix them here before saving. Anything you leave empty is saved without that detail, and you can add it later from their profile.'),
      items.map((it) => it.card),
      h('p', { class: 'actions fix-actions' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => m.close() }, 'Cancel upload'),
        saveBtn));
    updateCount();
    const m = modal(`Check ${toFix.length} ${toFix.length === 1 ? 'person' : 'people'} before saving`, body, { wide: true, onClose: () => finish(false) });
  });
}

export async function membersView(ctx) {
  const { repo, user, ministries, members, households, rerender, initialQuery = '' } = ctx;
  const canWrite = user.role !== 'treasurer';
  const canSeeGiving = ['owner', 'admin', 'treasurer'].includes(user.role);
  // Only for the printable PDF header (church name/logo) — local settings read plus the
  // already-cached church name, so opening Members doesn't cost an extra round trip offline.
  const [churchName, settingsList] = await Promise.all([repo.churchName(), repo.list('settings')]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const hName = Object.fromEntries(households.map((x) => [x.id, x.name]));
  // Where a member stays: their own address, or else their household's.
  const hAddr = Object.fromEntries(households.map((x) => [x.id, x.address]));
  const addressOf = (m) => m.address || hAddr[m.householdId] || '';
  const list = members.slice().sort(byName);
  const preset = presetFilters ?? {}; presetFilters = null;
  const state = { q: initialQuery.toLowerCase(), status: preset.status ?? '', ministry: '', gender: preset.gender ?? '', clockin: preset.clockin ?? '', sort: preset.sort ?? 'name-asc',
    only: preset.ids ? { ids: new Set(preset.ids), label: preset.label ?? 'Chosen members', kind: preset.kind } : null };
  const genderOf = (m) => { const g = String(m.gender ?? '').toLowerCase(); return g === 'male' || g === 'female' ? g : 'none'; };
  const hasId = (m) => String(m.deviceUserId ?? '').trim() !== '';
  // Clock-in IDs are numbers on the device: 2 before 10, and anyone without one at the end.
  const idNum = (m) => (hasId(m) ? (Number.isFinite(Number(m.deviceUserId)) ? Number(m.deviceUserId) : Infinity) : Infinity);
  // Applied to the visible list only (export/family lookups elsewhere still use `list`'s own
  // fixed alphabetical order) — a display preference, not a change to how records are stored.
  const SORTS = {
    'name-asc': { label: 'Name (A–Z)', cmp: byName },
    'name-desc': { label: 'Name (Z–A)', cmp: (a, b) => byName(b, a) },
    'joined-desc': { label: 'Recently joined', cmp: (a, b) => (b.joined ?? '').localeCompare(a.joined ?? '') },
    'joined-asc': { label: 'Oldest joined', cmp: (a, b) => (a.joined ?? '').localeCompare(b.joined ?? '') },
    status: { label: 'Status', cmp: (a, b) => (a.status ?? '').localeCompare(b.status ?? '') || byName(a, b) },
    gender: { label: 'Gender (women, then men)', cmp: (a, b) => genderOf(a).localeCompare(genderOf(b)) || byName(a, b) },
    clockin: { label: 'Clock-in ID (lowest first)', cmp: (a, b) => idNum(a) - idNum(b) || String(a.deviceUserId ?? '').localeCompare(String(b.deviceUserId ?? '')) || byName(a, b) },
  };

  const openForm = (member) => {
    const m = modal(member ? 'Edit member' : 'Add member', memberForm({ repo, user, ministries, households, member,
      // Adding someone new selects them once the list refreshes, the same way editing keeps
      // whoever was already open selected — either way you land back looking at that person.
      onDone: (id) => { m.close(); if (!member) { selectedMemberId = id; mobileDetailHidden = false; } rerender(); } }), { wide: true });
  };

  // ---- bulk actions: select several members (checkbox column) and change their status,
  // add/remove them from a ministry, or delete them all at once, instead of opening each
  // member's own profile one at a time. Hidden entirely for a role that can't edit members.
  const bulkChangeStatus = (ids) => {
    const statusSel = h('select', {}, opts(STATUSES, 'member'));
    const dlg = modal(`Change status for ${ids.length} member${ids.length === 1 ? '' : 's'}`, h('form', { onsubmit: async (e) => {
      e.preventDefault();
      for (const id of ids) { const m = members.find((x) => x.id === id); if (m) await repo.save('members', { ...m, status: statusSel.value }); }
      dlg.close(); toast(`Status updated for ${ids.length} member${ids.length === 1 ? '' : 's'}`); rerender();
    } }, field('New status', statusSel), h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Apply'))));
  };
  const bulkMinistryChange = (ids, mode) => {
    if (!ministries.length) return toast('No ministries to assign yet — add one under Ministries first.', 'err');
    const minSel = h('select', {}, opts(ministryChoices(ministries)));
    const verb = mode === 'add' ? 'Add' : 'Remove';
    const dlg = modal(`${verb} ${ids.length} member${ids.length === 1 ? '' : 's'} ${mode === 'add' ? 'to' : 'from'} a ministry`, h('form', { onsubmit: async (e) => {
      e.preventDefault();
      for (const id of ids) {
        const m = members.find((x) => x.id === id); if (!m) continue;
        const cur = new Set(m.ministryIds ?? []);
        if (mode === 'add') cur.add(minSel.value); else cur.delete(minSel.value);
        await repo.save('members', { ...m, ministryIds: [...cur] });
      }
      dlg.close(); toast(`${ids.length} member${ids.length === 1 ? '' : 's'} updated`); rerender();
    } }, field('Ministry', minSel), h('p', { class: 'actions' }, h('button', { class: 'btn' }, verb))));
  };
  const bulkDelete = async (ids) => {
    if (!(await confirmDialog(`Remove ${ids.length} member${ids.length === 1 ? '' : 's'} from the church register? This can't be undone.`, 'Remove'))) return;
    for (const id of ids) await repo.remove('members', id);
    if (ids.includes(selectedMemberId)) selectedMemberId = null;
    toast(`${ids.length} member${ids.length === 1 ? '' : 's'} removed`); rerender();
  };
  // ---- export only the members ticked, with the details picked ----
  const EXPORT_FIELDS = [
    ['phone', 'Phone', (m) => m.phone ?? ''], ['phone2', 'Other phone', (m) => m.phone2 ?? ''], ['email', 'Email', (m) => m.email ?? ''],
    ['gender', 'Gender', (m) => (m.gender ? m.gender[0].toUpperCase() + m.gender.slice(1) : '')], ['birthday', 'Birthday', (m) => (m.birthday ? fmtDate(m.birthday) : '')],
    ['status', 'Status', (m) => (m.status ? m.status[0].toUpperCase() + m.status.slice(1) : '')], ['ministries', 'Ministries', (m) => (m.ministryIds ?? []).map((i) => mName[i]).filter(Boolean).join(', ')],
    ['deviceUserId', 'Clock-in ID', (m) => m.deviceUserId ?? ''], ['household', 'Family', (m) => hName[m.householdId] ?? ''],
    ['address', 'Where they stay', (m) => addressOf(m)], ['occupation', 'Occupation', (m) => m.occupation ?? ''], ['joined', 'Joined', (m) => (m.joined ? fmtDate(m.joined) : '')],
  ];
  const exportPicked = (ids) => {
    const people = members.filter((m) => ids.includes(m.id)).sort(byName);
    const boxes = EXPORT_FIELDS.map(([k, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: k, checked: ['phone', 'ministries', 'status'].includes(k) }), ' ', label));
    const cols = () => EXPORT_FIELDS.filter(([k]) => boxes.find((b) => b.querySelector('input').value === k).querySelector('input').checked);
    const sheet = () => { const c = cols(); return [['Name', ...c.map(([, l]) => l)], ...people.map((m) => [m.name, ...c.map(([, , get]) => get(m))])]; };
    const printIt = () => {
      const [head, ...rows] = sheet();
      const pm = modal(`Members (${people.length})`, h('div', {}, pdfHeader(churchName, cs, `Members (${people.length})`, null, user.name),
        h('table', { class: 'export-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'No.'), head.map((x) => h('th', {}, x)))),
          h('tbody', {}, rows.map((r, i) => h('tr', {}, h('td', {}, i + 1), r.map((x) => h('td', {}, x)))))),
        h('p', { class: 'actions noprint' }, h('button', { class: 'btn', onclick: () => printPage({ classes: ['printing-modal'] }) }, icon('print', { size: 15 }), 'Print / save as PDF'),
          h('button', { class: 'btn ghost', onclick: () => pm.close() }, 'Close'))), { xwide: true });
    };
    const dlg = modal(`Export ${people.length} member${people.length === 1 ? '' : 's'}`, h('div', {},
      h('p', { class: 'hint' }, `Only the ${people.length === 1 ? 'member' : `${people.length} members`} you ticked. Choose what to include with each name:`),
      h('div', { class: 'day-checks export-fields' }, boxes),
      h('p', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { download(`members-selected-${today()}.csv`, toCsv(sheet()), 'text/csv'); toast(`${people.length} member${people.length === 1 ? '' : 's'} exported`); dlg.close(); } }, icon('download', { size: 15 }), 'Download spreadsheet'),
        h('button', { class: 'btn ghost', onclick: () => { dlg.close(); printIt(); } }, icon('print', { size: 15 }), 'Print / save as PDF'))));
  };
  const sel = canWrite ? bulkBar([
    { label: 'Export', run: exportPicked },
    { label: 'Change status', run: bulkChangeStatus },
    { label: 'Add to ministry', run: (ids) => bulkMinistryChange(ids, 'add') },
    { label: 'Remove from ministry', run: (ids) => bulkMinistryChange(ids, 'remove') },
    { label: 'Delete', danger: true, run: bulkDelete },
  ]) : null;

  // ---- "Print card" / "Full details": built as their own single-column printable document —
  // a tabbed screen layout doesn't make sense as something printed on paper — and opened in a
  // throwaway modal purely so window.print() gets the same proven .backdrop/.modal/
  // .printing-modal machinery the rest of the app already uses for printables (Finance's own
  // receipt does the same trick). Closed again right after, so it never lingers as a stray
  // second popup once the print dialog is dismissed.
  const printCard = async (m, full) => {
    const [tx, att] = await Promise.all([canSeeGiving ? repo.list('transactions') : [], repo.list('attendance')]);
    const mine = tx.filter((t) => t.memberId === m.id && t.type !== 'expense').sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));
    const attended = att.filter((a) => inIds(a.presentIds, m.id) || inIds(a.lateIds, m.id)).sort((a, b) => b.date.localeCompare(a.date));
    const family = m.householdId ? list.filter((x) => x.householdId === m.householdId && x.id !== m.id) : [];
    const cardHead = h('div', { class: 'print-only member-card-head' },
      h('div', { class: 'basic-only' }, pdfHeader(churchName, cs, 'Member Card', null, user.name)),
      h('div', { class: 'full-only' }, pdfHeader(churchName, cs, 'Member — Full Details', null, user.name)),
      h('div', { class: 'member-card-who' }, avatar(m.name, m.photo, 56),
        h('div', {}, h('h3', {}, m.name), statusPill(m.status))));
    // The "Full details" giving report is exactly three sections — Welfare, Tithe, Donation —
    // each its own line with its own subtotal, never combined into one grand total. Offering
    // (banked as a lump sum, not tracked as an individual's giving) and pledge payments (that's
    // Finance's own pledge-progress tracking) are left out.
    const GIVING_REPORT_TYPES = [...new Set(['welfare', 'tithe', 'donation', ...givingTabsOf(cs).map((g) => g.type)])];
    const givingSections = GIVING_REPORT_TYPES.map((type) => ({ type, entries: mine.filter((t) => t.type === type) })).filter((c) => c.entries.length > 0);
    const fullDetails = h('div', { class: 'full-only' },
      h('div', { class: 'grid' },
        h('div', { class: 'card stat' }, h('b', {}, attended.length), h('span', {}, `${user.role === 'leader' ? 'Times present at your ministry meetings' : 'Times present'} · last ${attended[0] ? fmtDate(attended[0].date) : 'never'}`))),
      canSeeGiving && h('div', { class: 'card' }, h('b', {}, 'Giving'), givingSections.length
        ? givingSections.map(({ type, entries }) => h('div', { class: 'giving-cat' },
            h('div', { class: 'giving-cat-head' }, h('b', {}, type[0].toUpperCase() + type.slice(1)), h('span', {}, money(sum(entries, (t) => t.amount)))),
            entries.slice(0, 8).map((t) => h('div', { class: 'feed' }, h('span', { class: 'hint' }, fmtDate(t.date)), h('b', {}, ' — ', money(t.amount))))))
        : h('p', { class: 'hint' }, 'No giving recorded yet.')));
    const box = h('div', {},
      cardHead,
      h('p', {}, avatar(m.name, m.photo, 64)), // cardHead above already covers the photo for print
      h('div', { class: 'kv' },
        [['Phone', m.phone], ['Other phone', m.phone2], ['Email', m.email], ['Address', addressOf(m)], ['Status', m.status], ['Birthday', m.birthday && fmtDate(m.birthday)], ['Joined', m.joined && fmtDate(m.joined)],
          ['Hometown', m.hometown], ['Marital status', m.maritalStatus], ['Children', m.children], ['Occupation', m.occupation], ["Father's name", m.fatherName], ["Mother's name", m.motherName],
          ['Household', hName[m.householdId]], ['Clock-in device ID', m.deviceUserId], ['Notes', m.notes]].filter(([, v]) => v).map(([k, v]) => h('div', {}, h('span', { class: 'hint' }, k), h('div', {}, v)))),
      (m.ministryIds ?? []).length > 0 && h('p', {}, (m.ministryIds ?? []).map((id) => h('span', { class: 'pill' }, mName[id] ?? '?'))),
      family.length > 0 && h('p', {}, h('span', { class: 'hint' }, 'Family: '), family.map((x) => x.name).join(', ')),
      fullDetails);
    const pm = modal(m.name, box);
    // This window exists only for the printer: invisible on screen, so it never shows up behind or
    // after the print window (a Mac keeps the print layout until the next click -- see printPage).
    pm.el.classList.add('print-ghost');
    printPage({ classes: ['printing-modal', ...(full ? ['printing-full'] : [])], after: () => pm.close() });
  };

  // ---- detail pane: a persistent side-by-side profile (ChurchTrac's own People screen layout)
  // instead of a modal you open and close per person — Details / Notes / Groups / Giving tabs,
  // the same underlying data the old single long profile modal showed, just split up.
  const DETAIL_TABS = [
    { key: 'details', label: 'Overview' },
    { key: 'attendance', label: 'Attendance' },
    { key: 'notes', label: 'Notes' },
    { key: 'groups', label: 'Groups' },
    canSeeGiving && { key: 'giving', label: 'Giving' },
  ].filter(Boolean);

  const detailPane = h('div', { class: 'card people-detail-pane' });
  const renderEmptyDetail = () => detailPane.replaceChildren(h('div', { class: 'people-detail-empty' },
    icon('members', { size: 30 }), empty('Select a member from the list to see their profile.'),
    canWrite && h('button', { class: 'btn sm', onclick: () => openForm() }, icon('plus', { size: 14 }), 'Add member')));

  // Only ever visible on phone (see the max-width:760px rule in style.css) — desktop always
  // shows both panes side by side, so there's nothing to "go back" from there.
  // This button only lives as long as the membersView() call that created it, and any full app
  // rerender() — adding a member, recording giving, the periodic background sync — replaces the
  // whole view with a brand new one, including a brand new `shell`. If that swap lands in the
  // gap between the person's finger going down and the click actually firing (a normal gap on a
  // phone, and one isEditingPage() in main.js can't always catch — iOS Safari doesn't focus a
  // tapped button the way a mouse click does), this handler still runs, but against the OLD,
  // now-detached shell — quietly changing nothing the person can see. shell.isConnected is true
  // exactly when this membersView() instance is still the one on screen (safe to mutate
  // directly); false means a newer one has taken its place, so fall back to whichever
  // .people-shell is actually live right now.
  const backToList = h('button', { class: 'btn ghost sm people-back', onclick: () => {
    mobileDetailHidden = true;
    (shell.isConnected ? shell : document.querySelector('.people-shell'))?.classList.remove('showing-detail');
  } }, '‹ Back to list');

  const renderDetail = async (m) => {
    const [tx, att] = await Promise.all([canSeeGiving ? repo.list('transactions') : [], repo.list('attendance')]);
    const mine = tx.filter((t) => t.memberId === m.id && t.type !== 'expense').sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));
    const year = today().slice(0, 4);
    const attended = att.filter((a) => inIds(a.presentIds, m.id) || inIds(a.lateIds, m.id)).sort((a, b) => b.date.localeCompare(a.date));
    const family = m.householdId ? list.filter((x) => x.householdId === m.householdId && x.id !== m.id) : [];

    const givingForm = canSeeGiving && h('form', { class: 'row', onsubmit: async (e) => { e.preventDefault();
      const amount = Number(val(givingForm, 'amount'));
      if (!(amount > 0)) return toast('Enter an amount above zero.', 'err'); if (!(await amountLooksRight(amount))) return;
      await repo.save('transactions', { type: val(givingForm, 'type'), amount, method: val(givingForm, 'method'),
        memberId: m.id, date: val(givingForm, 'date'), at: Date.now(), recordedBy: user.name });
      toast('Giving recorded'); rerender();
    } },
      field('Type', h('select', { name: 'type' }, opts(typesFor(cs).filter((t) => t !== 'expense' && t !== 'pledge payment'), 'tithe'))),
      field('Amount', h('input', { name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true, inputmode: 'decimal' })),
      field('Method', h('select', { name: 'method' }, opts(niceOpts(METHODS)))),
      field('Date', h('input', { name: 'date', type: 'date', value: today(), required: true })),
      h('p', { class: 'actions' }, h('button', { class: 'btn sm' }, icon('plus', { size: 14 }), 'Record giving')));

    // Offering is deliberately left out further down (givingSections in printCard) but shown
    // here in the on-screen history same as before — it's only excluded from the printed
    // "Full details" report, not from the person's own on-screen giving list.
    const givingHistory = mine.length
      ? h('div', {}, mine.slice(0, 10).map((t) => h('div', { class: 'feed' },
          h('span', { class: 'hint' }, `${fmtDate(t.date)} · ${t.type}`), h('b', {}, ' — ', money(t.amount)))),
          mine.length > 10 && h('p', { class: 'hint' }, `+ ${mine.length - 10} earlier ${mine.length - 10 === 1 ? 'entry' : 'entries'} — see Finance for the full ledger.`))
      : h('p', { class: 'hint' }, 'No giving recorded yet.');

    // A single "Edit ▾" menu instead of a row of separate buttons — closer to the reference
    // layout the person shared, and it scales better as more actions get added here later.
    const actionsMenu = menu('Edit', [
      canWrite && { label: 'Edit details', icon: 'edit', onclick: () => openForm(m) },
      { label: 'Print ID card', icon: 'print', onclick: () => idCards({ members: [m], ministries, churchName, cs, user, title: `${m.name} — ID card` }) },
      { label: 'Print full details', icon: 'print', onclick: () => printCard(m, true) },
      m.phone && { label: 'Call', icon: 'phone', href: `tel:${m.phone}` },
      m.phone && { label: 'WhatsApp', icon: 'chat', href: `https://wa.me/${m.phone.replace(/\D/g, '').replace(/^0/, '233')}`, target: '_blank', rel: 'noopener' },
      canWrite && { label: 'Remove', icon: 'trash', danger: true, onclick: async () => { if (await confirmDialog(`Remove ${m.name} from the church register?`, 'Remove')) { await repo.remove('members', m.id); selectedMemberId = null; toast('Member removed'); rerender(); } } },
    ]);
    // ---- profile header: a coloured band with the photo, name, a line of identifiers, status tags
    // and a few counters on the right, so who this is and how involved they are reads at a glance
    // before any detail. The photo opens larger on click (it is no longer repeated further down).
    const openPhoto = () => modal(m.name, h('div', { class: 'photo-lightbox' }, avatar(m.name, m.photo, 260)));
    const household = households.find((x) => x.id === m.householdId);
    const thisYear = attended.filter((a) => a.date.startsWith(year));
    const lateThisYear = thisYear.filter((a) => inIds(a.lateIds, m.id)).length;
    const ministryNames = (m.ministryIds ?? []).map((id) => mName[id]).filter(Boolean);
    const sub = [m.deviceUserId && `Clock-in ID ${m.deviceUserId}`, household?.name, m.joined && `Joined ${fmtDate(m.joined)}`].filter(Boolean).join(' · ');
    const stats = [
      [String(thisYear.length), user.role === 'leader' ? `At meetings in ${year}` : `Present in ${year}`],
      [String(lateThisYear), 'Times late'],
      [String(ministryNames.length), ministryNames.length === 1 ? 'Ministry' : 'Ministries'],
      canSeeGiving && [money(sum(mine.filter((t) => t.date.startsWith(year)), (t) => t.amount)), `Given in ${year}`],
    ].filter(Boolean);
    const header = h('div', {},
      backToList,
      h('div', { class: 'profile-hero' },
        h('button', { type: 'button', class: 'profile-photo', title: 'View larger', onclick: openPhoto }, avatar(m.name, m.photo, 84)),
        h('div', { class: 'profile-who' },
          h('h2', {}, m.name),
          sub && h('div', { class: 'profile-sub' }, sub),
          h('div', { class: 'profile-tags' },
            h('span', { class: 'profile-tag' }, m.status || 'member'),
            m.gender && h('span', { class: 'profile-tag' }, m.gender),
            ministryNames[0] && h('span', { class: 'profile-tag' }, ministryNames[0]),
            attended[0] && h('span', { class: 'profile-tag soft' }, `Last seen ${fmtDate(attended[0].date)}`))),
        h('div', { class: 'profile-stats' }, stats.map(([v, label]) => h('div', { class: 'profile-stat' }, h('b', {}, v), h('span', {}, label)))),
        h('div', { class: 'profile-actions' }, actionsMenu)));

    const tabsBar = h('div', { class: 'tabs profile-tabs' }, DETAIL_TABS.map((t) => h('button', { type: 'button', class: `tab ${activeDetailTab === t.key ? 'on' : ''}`,
      onclick: () => { activeDetailTab = t.key; renderDetail(m); } }, t.label)));

    let content;
    if (activeDetailTab === 'notes') {
      content = m.notes ? h('p', {}, m.notes) : empty('No notes yet — add some from Edit.');
    } else if (activeDetailTab === 'groups') {
      content = (m.ministryIds ?? []).length
        ? h('p', {}, (m.ministryIds ?? []).map((id) => h('span', { class: 'pill' }, mName[id] ?? '?')))
        : empty('Not part of any ministry yet.');
    } else if (activeDetailTab === 'attendance') {
      // Most recent first. Late is shown as its own tag, so the clock-in lateness rule is visible here too.
      content = attended.length
        ? h('div', { class: 'profile-att' }, attended.slice(0, 30).map((a) => h('div', { class: 'profile-att-row' },
            h('span', { class: 'profile-att-date' }, fmtDate(a.date)),
            h('span', { class: 'profile-att-svc' }, a.service ?? ''),
            inIds(a.lateIds, m.id) ? h('span', { class: 'pill warn' }, 'Late') : h('span', { class: 'pill good' }, 'Present'))),
          attended.length > 30 && h('p', { class: 'hint' }, `+ ${attended.length - 30} earlier — see Attendance for the full record.`))
        : empty('No attendance recorded yet.');
    } else if (activeDetailTab === 'giving' && canSeeGiving) {
      content = h('div', {},
        h('div', { class: 'card' }, h('b', {}, 'Record giving'), givingForm),
        h('div', { class: 'card' }, h('b', {}, 'History'), givingHistory));
    } else { // 'details' (Overview)
      // Grouped like a records office would: small grey label above each value, in a grid. Only filled-in
      // fields show, and a group with nothing in it is left out.
      const groups = [
        ['Personal', [
          ['Gender', m.gender && m.gender[0].toUpperCase() + m.gender.slice(1)],
          ['Birthday', m.birthday && `${fmtDate(m.birthday)} · Age ${ageFromBirthday(m.birthday)}`],
          ['Marital status', m.maritalStatus],
          ['Children', m.children],
          ['Occupation', m.occupation],
          ['Hometown', m.hometown]]],
        ['Contact', [
          ['Phone', m.phone],
          ['Other phone', m.phone2],
          // A line break is allowed just before the @, so a long address wraps as name / @domain, not mid-word.
          ['Email', m.email && (m.email.includes('@') ? h('span', {}, m.email.slice(0, m.email.indexOf('@')), h('wbr'), m.email.slice(m.email.indexOf('@'))) : m.email)],
          ['Address', addressOf(m)]]],
        ['Family', [
          ['Household', household?.name],
          ["Father's name", m.fatherName],
          ["Mother's name", m.motherName],
          ['Same household', family.length > 0 && family.map((x) => x.name).join(', ')]]],
        ['Church', [
          ['Status', statusPill(m.status)],
          ['Active', ['inactive', 'deceased'].includes(m.status) ? 'No' : 'Yes'],
          ['Date joined', m.joined && fmtDate(m.joined)],
          ['Ministries', ministryNames.length > 0 && h('span', {}, ministryNames.map((n) => h('span', { class: 'pill' }, n)))],
          ['Clock-in device ID', m.deviceUserId],
          [user.role === 'leader' ? 'Present at your ministry meetings' : 'Times present (all time)', `${attended.length}${attended[0] ? ` · last ${fmtDate(attended[0].date)}` : ''}`]]],
      ].map(([title, rows]) => [title, rows.filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)])
        .filter(([, rows]) => rows.length);
      content = h('div', { class: 'profile-groups' }, groups.map(([title, rows]) => h('section', { class: 'profile-group' },
        h('h3', {}, title),
        h('div', { class: 'profile-grid' }, rows.map(([k, v]) => h('div', { class: 'profile-field' },
          h('div', { class: 'profile-label' }, k), h('div', { class: 'profile-value' }, v)))))));
    }
    detailPane.replaceChildren(header, tabsBar, content);
  };

  // restoring: true means this call is a remount re-selecting whichever member was already
  // selected (see restoreSelected below), not the person actually picking someone — so it must
  // leave mobileDetailHidden as-is instead of clearing it, and must not force the detail pane
  // back open if they'd tapped "Back to list" on phone.
  const selectMember = (m, { keepTab = false, restoring = false } = {}) => {
    if (!keepTab && selectedMemberId !== m.id) activeDetailTab = 'details';
    selectedMemberId = m.id;
    if (!restoring) mobileDetailHidden = false;
    // `restoring` (see above) means this is the synchronous restoreSelected call still inside
    // membersView()'s own construction, below — `shell` hasn't been mounted yet at all, so it's
    // always the right (soon-to-be-current) one to write the class onto directly. Otherwise
    // (a person tapping a row) the same staleness question as backToList above applies, and is
    // resolved the same way.
    if (!mobileDetailHidden) (restoring || shell.isConnected ? shell : document.querySelector('.people-shell'))?.classList.add('showing-detail');
    renderDetail(m);
    draw();
  };

  // ---- the list pane itself, plus a matching hidden table used only for "Export PDF" (see
  // printTable below) — the on-screen list is now a compact ChurchTrac-style row list rather
  // than a wide multi-column table, but the exported PDF keeps its original tabular layout. ----
  const listEl = h('ul', { class: 'people-list' });
  const printBody = h('tbody');
  const count = h('span', { class: 'hint' });
  const pdfMeta = h('div', { class: 'pdf-header-meta' });
  // The list shows PAGE people at a time with "Show more" under them: drawing every row of a large
  // church (thousands of rows and photos) made the Members screen slow to open. Search, filters,
  // "select all", export and print still cover everyone who matches.
  const PAGE = 100;
  let shown = PAGE, lastRows = [];
  const fillPrint = () => printBody.replaceChildren(...lastRows.map((m) => h('tr', {},
    h('td', {}, m.name), h('td', {}, m.phone), h('td', {}, m.status), h('td', {}, hName[m.householdId] ?? ''),
    h('td', {}, (m.ministryIds ?? []).map((id) => mName[id]).filter(Boolean).join(', ')))));
  const draw = (keepShown) => {
    if (keepShown !== true) shown = PAGE;
    const rows = list.filter((m) => (!state.q || `${m.name} ${m.phone} ${m.phone2 ?? ''} ${m.email} ${hName[m.householdId] ?? ''} ${addressOf(m)} ${m.deviceUserId ? `id ${m.deviceUserId} ${m.deviceUserId}` : ''}`.toLowerCase().includes(state.q))
      && (!state.status || m.status === state.status) && (!state.ministry || m.ministryIds?.includes(state.ministry))
      && (!state.gender || genderOf(m) === state.gender)
      && (!state.clockin || (state.clockin === 'has') === hasId(m))
      && (!state.only || state.only.ids.has(m.id)))
      .sort(SORTS[state.sort].cmp);
    count.textContent = `${rows.length} of ${list.length}`;
    onlyBar.hidden = !state.only;
    if (state.only) onlyText.textContent = `${state.only.label} · ${rows.length} ${rows.length === 1 ? 'person' : 'people'}`;
    pdfMeta.textContent = `${rows.length} member${rows.length === 1 ? '' : 's'}`;
    lastRows = rows;
    listEl.replaceChildren(...rows.slice(0, shown).map((m) => h('li', { class: `people-row click ${m.id === selectedMemberId ? 'selected' : ''}`, onclick: () => selectMember(m) },
      sel && h('span', { class: 'sel-col noprint', onclick: (e) => e.stopPropagation() }, sel.box(m.id)),
      avatar(m.name, m.photo, 34),
      h('div', { class: 'people-row-who' }, h('b', {}, m.name), h('span', { class: 'hint' }, state.only?.kind === 'birthday' && m.birthday ? `Turns ${ageFromBirthday(m.birthday)} today 🎂`
        : state.only?.kind === 'birthday-soon' && m.birthday ? `Turns ${ageFromBirthday(m.birthday) + 1} on ${new Date(`${today().slice(0, 4)}-${m.birthday.slice(5)}T00:00:00`) < new Date(`${today()}T00:00:00`) ? fmtDate(`${Number(today().slice(0, 4)) + 1}-${m.birthday.slice(5)}`) : fmtDate(`${today().slice(0, 4)}-${m.birthday.slice(5)}`)} 🎂` : [m.phone || hName[m.householdId] || '', hasId(m) && `ID ${m.deviceUserId}`].filter(Boolean).join(' · '))),
      statusPill(m.status))));
    if (rows.length > shown) listEl.append(h('li', { class: 'show-more noprint' },
      h('button', { type: 'button', class: 'btn ghost', onclick: () => { shown += PAGE; draw(true); } }, `Show ${Math.min(PAGE, rows.length - shown)} more`),
      h('span', { class: 'hint' }, `Showing ${shown} of ${rows.length}`)));
    if (!rows.length) listEl.append(h('li', {}, empty(list.length ? 'No one matches those filters.' : 'No members yet — add your first member.')));
    sel?.sync(rows.map((m) => m.id));
    printBody.replaceChildren(); // filled just before printing (fillPrint)
  };

  const exportCsv = () => download(`members-${today()}.csv`, toCsv([['name', 'phone', 'other phone', 'email', 'status', 'birthday', 'household', 'ministries'],
    ...list.map((m) => [m.name, m.phone, m.phone2 ?? '', m.email, m.status, m.birthday, hName[m.householdId], (m.ministryIds ?? []).map((i) => mName[i]).join('; ')])]), 'text/csv');

  // A blank sheet to fill in and upload — headers exactly match what "Upload member
  // spreadsheet" understands (see importers.js's MEMBER_HEADERS), plus one filled-in example
  // row so it's obvious what each column expects (date format, one of the real status values,
  // etc.) without having to read a help page first. Column order matches Export's own, so a
  // sheet downloaded here, filled in, then re-uploaded round-trips cleanly.
  const downloadTemplate = () => download('member-upload-template.csv', toCsv([
    ['Name', 'Phone', 'Email', 'Gender', 'Status', 'Birthday', 'Household', 'Clock-in Device ID'],
    ['Kofi Mensah', '024 123 4567', 'kofi@example.com', 'male', 'member', '1990-05-12', 'Mensah Family', ''],
  ]), 'text/csv');

  // ---- upload a member spreadsheet (device-pull export, filled in, or a church's own sheet) ----
  // Household names are resolved to an id here (creating one if it's new) since that needs the
  // repo — the pure planMemberImport() only decides create/update/skip and which fields to set.
  const importMembers = async (file) => {
    let sheet;
    try { sheet = isXlsx(file) ? await readXlsx(await file.arrayBuffer()) : parseCSV(await file.text()); }
    catch (ex) { toast(`Could not read “${file.name}”: ${ex.message} Save it from Excel as .xlsx or CSV and try again.`, 'err'); return; }
    const rows = rowsToMemberRecords(sheet);
    const actions = planMemberImport(rows, members);
    // People whose details the sheet got wrong are shown for fixing first; nothing is saved until "Save all".
    const toFix = actions.filter((a) => a.type !== 'skip' && a.issues?.length);
    if (toFix.length && !(await reviewImport(toFix, actions.filter((a) => a.type !== 'skip').length))) { toast('Upload cancelled — nothing was saved.'); return; }
    const hhByName = new Map(households.map((hh) => [hh.name.toLowerCase(), hh.id]));
    // A sheet's Department column names ministries as plain text. Each is matched to an existing
    // ministry first (ignoring case and the word "Ministry"); one that doesn't exist yet is
    // created -- but only by owner/admin, the roles allowed to write ministries -- otherwise the
    // member is imported without it and the name is listed in the report below.
    const canCreateMinistries = ['owner', 'admin'].includes(user.role);
    const knownMinistries = ministries.slice();
    const createdMinistries = [], notFoundMinistries = new Set();
    const ministryIdFor = async (raw) => {
      const found = matchMinistry(raw, knownMinistries);
      if (found) return found.id;
      const name = prettyMinistryName(raw);
      if (!canCreateMinistries) { notFoundMinistries.add(name); return null; }
      const id = await repo.save('ministries', { name });
      knownMinistries.push({ id, name }); createdMinistries.push(name);
      return id;
    };
    let created = 0, updated = 0;
    const problems = []; // { name, messages[] } -- data in the sheet that couldn't be used
    for (const a of actions) {
      if (a.type === 'skip') continue;
      const fields = { ...a.fields };
      if (fields.household) {
        const key = fields.household.toLowerCase();
        let hid = hhByName.get(key);
        if (!hid) { hid = await repo.save('households', { name: fields.household }); hhByName.set(key, hid); }
        fields.householdId = hid; delete fields.household;
      }
      const ministryIds = [];
      for (const n of splitMinistryNames(fields.ministry)) { const id = await ministryIdFor(n); if (id) ministryIds.push(id); }
      delete fields.ministry;
      if (a.issues) problems.push({ name: a.fields.name, messages: a.issues.map((i) => i.message) });
      if (a.type === 'update') {
        const existing = members.find((m) => m.id === a.id);
        // The sheet's own join year is the one to keep (not the day it was uploaded), and
        // re-importing must never pile the same notes on twice or drop ministries they already belong to.
        if (fields.notes) fields.notes = existing.notes?.includes(fields.notes) ? existing.notes : [existing.notes, fields.notes].filter(Boolean).join('\n');
        if (ministryIds.length) fields.ministryIds = [...new Set([...(existing.ministryIds ?? []), ...ministryIds])];
        await repo.save('members', { ...existing, ...fields, id: a.id }); updated++;
      } else { await repo.save('members', { status: 'member', ...(ministryIds.length ? { ministryIds } : {}), ...fields }); created++; }
    }
    const skipped = actions.filter((a) => a.type === 'skip' && a.reason !== 'left out');
    const leftOut = actions.filter((a) => a.reason === 'left out').length;
    const mergedExtra = actions.reduce((n, a) => n + (a.merged ? a.merged - 1 : 0), 0);
    let msg = `${created} created, ${updated} updated`;
    if (mergedExtra) msg += ` — ${mergedExtra} repeat submission${mergedExtra > 1 ? 's' : ''} merged into the same person`;
    if (skipped.length) msg += ` — skipped ${skipped.length} row${skipped.length > 1 ? 's' : ''} with no name`;
    if (leftOut) msg += ` — ${leftOut} left out`;
    toast(msg, actions.length ? 'ok' : 'err');
    rerender();
    // Anything worth a second look goes in a report that stays open until dismissed -- a toast
    // vanishes before 20 names could be read, and these are exactly the ones someone has to fix by hand.
    if (problems.length || createdMinistries.length || notFoundMinistries.size) {
      const dlg = modal('Import finished — a few things to check', h('div', {},
        createdMinistries.length > 0 && h('p', {}, h('b', {}, 'New ministries created: '), createdMinistries.join(', '), '.'),
        notFoundMinistries.size > 0 && h('p', { class: 'err' }, `These ministries don't exist yet and you can't create them, so those members were imported without them: ${[...notFoundMinistries].join(', ')}.`),
        problems.length > 0 && h('div', {}, h('p', {}, h('b', {}, `${problems.length} ${problems.length > 1 ? 'people have' : 'person has'} details that couldn't be imported`), ' — they were still added, just without these. Open each one and fill them in:'),
          h('ul', {}, problems.map((p) => h('li', {}, h('b', {}, p.name), ' — ', p.messages.join('; '))))),
        h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: () => dlg.close() }, 'Done'))));
    }
  };
  const fileInput = h('input', { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', style: 'display:none',
    onchange: async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await importMembers(f); } });

  // Screen-hidden, print-only masthead + table for "Export PDF" (see .pdf-header/.print-table
  // in style.css) — the browser's own Print/Save-as-PDF prints whatever's on the page under the
  // print stylesheet, so these just need to exist in the DOM; invisible until window.print()
  // runs, at which point .people-shell (marked .noprint below) disappears and these take its
  // place instead.
  const directoryHeader = pdfHeader(churchName, cs, 'Member Directory', pdfMeta, user.name);
  const printTable = h('table', { class: 'print-table' },
    h('thead', {}, h('tr', {}, ['Name', 'Phone', 'Status', 'Household', 'Ministries'].map((t) => h('th', {}, t)))), printBody);

  // "Birthdays today · 2 people  [Show everyone]" -- only when the list was opened for a named group.
  const onlyText = h('span');
  const onlyBar = h('div', { class: 'people-only', hidden: true }, onlyText,
    h('button', { type: 'button', class: 'link-btn', onclick: () => { state.only = null; draw(); } }, 'Show everyone'));
  const filtersBlock = h('div', { class: 'people-filters' }, onlyBar,
    h('label', {}, 'Currently showing'),
    h('select', { onchange: (e) => { state.status = e.target.value; draw(); } }, h('option', { value: '' }, 'Everyone'), opts(STATUSES, state.status)),
    h('input', { type: 'search', placeholder: 'Search name, phone, clock-in ID, family…', value: initialQuery, oninput: (e) => { state.q = e.target.value.toLowerCase(); draw(); } }),
    ministries.length > 1 && h('select', { onchange: (e) => { state.ministry = e.target.value; draw(); } }, h('option', { value: '' }, 'All ministries'), opts(ministryChoices(ministries))),
    // Gender and clock-in ID side by side (Home's "Add IDs" opens the list with "No clock-in ID" chosen).
    h('div', { class: 'people-filter-pair' },
      h('select', { 'aria-label': 'Gender', onchange: (e) => { state.gender = e.target.value; draw(); } },
        opts([['', 'All genders'], ['male', 'Male'], ['female', 'Female'], ['none', 'Gender not recorded']], state.gender)),
      h('select', { 'aria-label': 'Clock-in ID', onchange: (e) => { state.clockin = e.target.value; draw(); } },
        opts([['', 'Any clock-in ID'], ['has', 'Has a clock-in ID'], ['missing', 'No clock-in ID']], state.clockin))),
    h('select', { 'aria-label': 'Sort by', onchange: (e) => { state.sort = e.target.value; draw(); } }, opts(Object.entries(SORTS).map(([k, v]) => [k, v.label]), state.sort)),
    count);

  const listPane = h('div', { class: 'card people-list-pane' },
    filtersBlock,
    sel && h('label', { class: 'check people-select-all' }, sel.headBox(), ' Select all'),
    sel?.bar,
    listEl);
  const shell = h('div', { class: 'people-shell noprint' }, listPane, detailPane);

  const back = returnTo; returnTo = null; // used once: only the screen drawn straight after the jump shows it
  const view = h('div', {}, back && typeof ctx.go === 'function' && h('div', { class: 'bar back-bar' },
    h('button', { type: 'button', class: 'btn ghost sm', onclick: () => ctx.go(back.tab) }, icon('chevronLeft', { size: 15 }), `Back to ${back.label}`)),
    h('div', { class: 'bar' }, h('h2', {}, 'Members'), h('div', { class: 'actions' },
    // The spreadsheet and printing actions share one menu so the toolbar is "Add member" and a single
    // "Import / Export" button, not five buttons in a row. "Export PDF" reuses the browser's own
    // Print/Save-as-PDF (same approach as Reports' giving statements): the print stylesheet hides the
    // nav, toolbar and filters and shows pdfHeader+printTable instead, in the church's teal/gold palette.
    menu('Import / Export', [
      { label: 'Export members (spreadsheet)', icon: 'download', onclick: exportCsv },
      { label: 'Export PDF / print', icon: 'print', onclick: () => { fillPrint(); printPage(); } },
      canWrite && { label: 'Upload member spreadsheet', icon: 'upload', onclick: () => fileInput.click() },
      canWrite && { label: 'Download blank template', icon: 'download', onclick: downloadTemplate },
    ], { cls: 'ghost' }), fileInput,
    canWrite && h('button', { class: 'btn', 'data-quick': 'add-member', onclick: () => openForm() }, icon('plus', { size: 15 }), 'Add member'))),
    directoryHeader, printTable, shell);

  // Opened for a named group (e.g. today's birthdays): show the first of them straight away.
  if (state.only && !selectedMemberId) selectedMemberId = list.find((m) => state.only.ids.has(m.id))?.id ?? null;
  const restoreSelected = selectedMemberId && list.find((m) => m.id === selectedMemberId);
  if (restoreSelected) selectMember(restoreSelected, { keepTab: true, restoring: true });
  else { draw(); renderEmptyDetail(); }
  return view;
}
