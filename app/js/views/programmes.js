// Annual programme calendar: a short list of church-wide events (Harvest, Watch Night,
// Annual Convention…), each optionally repeating every year on the same date. The
// dashboard shows whichever of these fall within the next two weeks, with a countdown.
import { h, field, val, opts, byName, modal, menu, confirmDialog, toast, empty, fmtDate, nextOccurrence, daysUntil, dateKey, countdownLabel, bulkBar, download, toCsv, pdfHeader, printPage, memberChoices, photoPicker, today } from '../ui.js';
import { icon } from '../icons.js';
import { fmtTime } from '../ui.js';
import { sessionsEditor, timesLabel } from '../sessions.js';
import { DAY_NAMES, isSpecialWeek, specialDates } from '../importers.js';
import { linkProgrammeSession, rollYearlyProgrammes, sessionDaysOf, programmeDates } from '../programme-link.js';

const REG_STATUSES = ['registered', 'attended', 'cancelled'];
const REG_LABEL = { registered: 'Registered', attended: 'Attended', cancelled: 'Cancelled' };
// Which list and which programme are open, kept while the app runs (see the split view below).
let progTab = 'upcoming', selectedProgrammeId = null;
const regView = { id: null, q: '', status: '' };

export async function programmesView({ repo, user, members, rerender, go }) {
  const canManage = ['owner', 'admin', 'secretary'].includes(user.role);
  const [raw, regs, churchName, settingsList] = await Promise.all([repo.list('programmes'), repo.list('registrations'), repo.churchName(), repo.list('settings')]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  let services = await repo.list('services').catch(() => []); // special weeks, for Free dates (and the roll-over below)
  if (canManage && await rollYearlyProgrammes(repo, raw, services).catch(() => false)) return programmesView({ repo, user, members, rerender, go });
  const grace = Number(cs.lateGraceMinutes ?? 15);
  const withOcc = raw.map((p) => { const occ = nextOccurrence(p.date, p.recurring); return { ...p, occ, days: daysUntil(occ) }; });
  const upcoming = withOcc.filter((p) => p.days >= 0).sort((a, b) => a.days - b.days);
  const past = withOcc.filter((p) => p.days < 0).sort((a, b) => b.occ - a.occ);

  const regsFor = (programmeId) => regs.filter((r) => r.programmeId === programmeId);
  const regCounts = (programmeId) => {
    const rs = regsFor(programmeId);
    return REG_STATUSES.reduce((acc, s) => ({ ...acc, [s]: rs.filter((r) => r.status === s).length }), { total: rs.length });
  };
  // A member-linked registration always shows that member's *current* name/phone (looked up
  // live here) rather than a copy frozen at sign-up time, the same way attendance's presentIds
  // works — a guest who was never added as a member has nowhere to look that up, so their name
  // and phone are the only fields stored directly on the registration itself.
  const regDisplay = (r) => {
    if (!r.memberId) return { name: r.name, phone: r.phone };
    const m = members.find((x) => x.id === r.memberId);
    return { name: m?.name ?? '(removed member)', phone: m?.phone };
  };

  // ---- split view (list on the left, the chosen programme on the right): Upcoming / Previous
  // switch, search and a registrant count per programme, then the chosen one's registrants with
  // Registered / Attended / Cancelled tags. Which programme and which list are open is remembered
  // while the app runs, so saving something doesn't jump back to the top.
  const detailPane = h('div', { class: 'card prog-detail' });
  const listBox = h('ul', { class: 'prog-list' });
  let listQ = '';
  const refreshRegs = async () => { regs.length = 0; regs.push(...(await repo.list('registrations'))); drawList(); const p = withOcc.find((x) => x.id === selectedProgrammeId); if (p) renderDetail(p); };

  const addRegistrant = (p) => {
      const alreadyIn = new Set(regsFor(p.id).filter((r) => r.status !== 'cancelled').map((r) => r.memberId).filter(Boolean));
      const pickable = members.filter((m) => !alreadyIn.has(m.id)).sort(byName);
      const mode = h('select', { name: 'mode' }, h('option', { value: 'member' }, 'An existing member'), h('option', { value: 'guest' }, 'A guest (not yet a member)'));
      const memberField = field('Member', h('select', { name: 'memberId' }, pickable.length ? opts(memberChoices(pickable)) : h('option', { value: '' }, 'Everyone is already registered')));
      const guestFields = h('div', { class: 'row' }, field('Name', h('input', { name: 'name', placeholder: 'Guest name' })), field('Phone', h('input', { name: 'phone', placeholder: 'Optional' })));
      guestFields.hidden = true;
      mode.onchange = () => { const isGuest = mode.value === 'guest'; memberField.hidden = isGuest; guestFields.hidden = !isGuest; };
      const f = h('form', { onsubmit: async (e) => {
        e.preventDefault();
        if (mode.value === 'guest') {
          const name = val(f, 'name');
          if (!name) return toast('Enter the guest\'s name.', 'err');
          await repo.save('registrations', { programmeId: p.id, name, phone: val(f, 'phone'), status: 'registered', at: Date.now() });
        } else {
          const memberId = f.elements.memberId.value;
          if (!memberId) return toast('Choose a member to register.', 'err');
          // Re-registering someone whose earlier sign-up was cancelled reopens that same record
          // instead of creating a second one for them.
          const cancelled = regsFor(p.id).find((r) => r.memberId === memberId && r.status === 'cancelled');
          if (cancelled) await repo.save('registrations', { ...cancelled, status: 'registered', at: Date.now() });
          else await repo.save('registrations', { programmeId: p.id, memberId, status: 'registered', at: Date.now() });
        }
        dlg.close(); toast('Registered'); await refreshRegs();
      } },
        field('Register', mode), memberField, guestFields,
        h('p', { class: 'actions' }, h('button', { class: 'btn' }, icon('plus', { size: 14 }), 'Add')));
      const dlg = modal('Add registrant', f);
  };

  const renderDetail = (p) => {
    // The registrant search and status filter survive a status change on the same programme.
    if (regView.id !== p.id) Object.assign(regView, { id: p.id, q: '', status: '' });
    let q = regView.q, statusFilter = regView.status;
    const regList = h('div', {});
    const counts = h('div', { class: 'prog-counts' });
    const sel = canManage ? bulkBar([
      { label: 'Mark attended', run: (ids) => bulkSetStatus(ids, 'attended') },
      { label: 'Cancel', run: (ids) => bulkSetStatus(ids, 'cancelled') },
      { label: 'Remove', danger: true, run: bulkRemove },
    ]) : null;
    async function bulkSetStatus(ids, status) {
      for (const id of ids) { const r = regs.find((x) => x.id === id); if (r) await repo.save('registrations', { ...r, status }); }
      toast(`${ids.length} marked ${REG_LABEL[status].toLowerCase()}`); await refreshRegs();
    }
    async function bulkRemove(ids) {
      if (!(await confirmDialog(`Remove ${ids.length} registration${ids.length === 1 ? '' : 's'}? This can't be undone.`, 'Remove'))) return;
      for (const id of ids) await repo.remove('registrations', id);
      toast(`${ids.length} registration${ids.length === 1 ? '' : 's'} removed`); await refreshRegs();
    }
    const exportRegs = () => download(`${p.name.replace(/[^\w-]+/g, '-').toLowerCase()}-registrations.csv`, toCsv([['name', 'phone', 'status'],
      ...regsFor(p.id).map((r) => { const d = regDisplay(r); return [d.name, d.phone ?? '', REG_LABEL[r.status]]; })]), 'text/csv');
    const actions = menu('Actions', [
      canManage && { label: 'Add registrant', icon: 'plus', onclick: () => addRegistrant(p) },
      canManage && { label: 'Edit programme', icon: 'edit', onclick: () => editForm(p) },
      { label: 'Export registrants (spreadsheet)', icon: 'download', onclick: exportRegs },
      canManage && { label: 'Delete programme', icon: 'trash', danger: true, onclick: async () => {
        if (await confirmDialog(`Delete "${p.name}"? This can't be undone.`)) { await linkProgrammeSession(repo, { ...p, takeAttendance: false }, services); await repo.remove('programmes', p.id); selectedProgrammeId = null; rerender(); } } },
    ]);
    const rowsBox = h('div', {});
    regList.replaceChildren(...[
      h('div', { class: 'filters' },
        h('input', { type: 'search', placeholder: 'Find a registrant…', value: q, oninput: (e) => { q = e.target.value; regView.q = q; draw(); } }),
        h('select', { onchange: (e) => { statusFilter = e.target.value; regView.status = statusFilter; draw(); } },
          h('option', { value: '' }, 'All statuses'), opts(REG_STATUSES.map((s) => [s, REG_LABEL[s]]), statusFilter))),
      sel?.bar, rowsBox,
      canManage && h('p', { class: 'actions' }, h('button', { class: 'btn ghost sm', onclick: () => addRegistrant(p) }, icon('plus', { size: 14 }), 'Add registrant'))].filter(Boolean)); // replaceChildren would print false/null as text
    const draw = () => {
      const c = regCounts(p.id);
      counts.replaceChildren(...[['total', 'Signed up'], ['registered', 'Registered'], ['attended', 'Attended'], ['cancelled', 'Cancelled']]
        .map(([k, label]) => h('div', { class: `prog-count ${k}` }, h('b', {}, c[k]), h('span', {}, label))));
      const rows = regsFor(p.id).map((r) => ({ r, ...regDisplay(r) }))
        .filter((x) => !statusFilter || x.r.status === statusFilter)
        .filter((x) => !q || x.name?.toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
      // Only the rows are redrawn, so the search box keeps the cursor while typing.
      rowsBox.replaceChildren(
        rows.length ? h('div', { class: 'reg-table' },
          h('div', { class: 'reg-head' }, sel && h('span', { class: 'sel-col' }, sel.headBox()), h('span', {}, 'Registrants'), h('span', {}, '')),
          ...rows.map(({ r, name, phone }) => h('div', { class: 'reg-row' },
            sel && h('span', { class: 'sel-col' }, sel.box(r.id)),
            h('div', { class: 'reg-who' }, h('b', {}, name), phone ? h('a', { class: 'hint', href: `tel:${phone}` }, phone) : null),
            h('div', { class: 'reg-status' },
              canManage
                ? h('select', { class: `reg-pill ${r.status}`, 'aria-label': `Status for ${name}`, onchange: async (e) => { await repo.save('registrations', { ...r, status: e.target.value }); await refreshRegs(); } },
                    opts(REG_STATUSES.map((s) => [s, REG_LABEL[s]]), r.status))
                : h('span', { class: `reg-pill ${r.status}` }, REG_LABEL[r.status]),
              canManage && h('button', { type: 'button', class: 'icon-btn', title: 'Remove', onclick: async () => {
                if (await confirmDialog(`Remove ${name} from this programme's registration list?`, 'Remove')) { await repo.remove('registrations', r.id); toast('Removed'); await refreshRegs(); }
              } }, icon('trash', { size: 14 }))))))
          : empty(regsFor(p.id).length ? 'No registrants match that search.' : 'No one has registered yet.'));
      sel?.sync(rows.map(({ r }) => r.id));
    };
    draw();
    detailPane.replaceChildren(...[
      h('div', { class: 'prog-detail-head' },
        p.image && h('button', { type: 'button', class: 'prog-image', title: 'See the flyer', onclick: () => modal(p.name, h('img', { class: 'prog-image-full', src: p.image, alt: p.name }), { wide: true }) }, h('img', { src: p.image, alt: '' })),
        h('div', { class: 'prog-detail-text' }, h('h2', {}, p.name),
          h('div', { class: 'hint' }, [p.occ.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }), p.location, p.recurring && 'Every year'].filter(Boolean).join(' · ')),
          h('span', { class: `pill ${p.days >= 0 && p.days <= 1 ? 'warn' : p.days < 0 ? 'muted' : ''}` }, p.days < 0 ? `Held ${fmtDate(dateKey(p.occ))}` : countdownLabel(p.days))),
        h('div', { class: 'actions' }, actions)),
      p.notes && h('p', {}, p.notes),
      p.takeAttendance && h('div', { class: 'prog-takes' }, icon('clock', { size: 15 }),
        h('span', {}, `Takes attendance${p.sessions?.length ? `: ${timesLabel(p)}` : p.start ? ` from ${fmtTime(p.start)}` : ''}${sessionDaysOf(p) > 1 ? `, for ${sessionDaysOf(p)} days${p.heldDays?.length && p.heldDays.length < 7 ? ` (${p.heldDays.map((d) => d.slice(0, 3)).join(', ')})` : ''}` : ''}. Clock-in on ${sessionDaysOf(p) > 1 ? 'those days' : 'that day'} counts for it.`),
        p.serviceId && go && h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { const s = await import('./services.js'); s.openServicePage(p.serviceId); go('services'); } }, 'See its attendance')),
      counts, regList].filter(Boolean));
  };

  const drawList = () => {
    const source = progTab === 'previous' ? past : upcoming;
    const rows = source.filter((p) => !listQ || `${p.name} ${p.location ?? ''}`.toLowerCase().includes(listQ.toLowerCase()));
    listBox.replaceChildren(...rows.map((p) => {
      const c = regCounts(p.id);
      return h('li', { class: `prog-row ${p.id === selectedProgrammeId ? 'selected' : ''}`, onclick: () => { selectedProgrammeId = p.id; drawList(); renderDetail(p); } },
        p.image && h('img', { class: 'prog-thumb', src: p.image, alt: '' }),
        h('div', { class: 'prog-row-who' }, h('b', {}, p.name), h('span', { class: 'hint' }, fmtDate(dateKey(p.occ)))),
        p.recurring && h('span', { class: 'prog-yearly', title: 'Every year' }, icon('sync', { size: 14 })),
        h('span', { class: 'prog-badge', title: progTab === 'previous' ? 'Attended / signed up' : 'Signed up' }, progTab === 'previous' && c.total ? `${c.attended}/${c.total}` : String(c.total)));
    }));
    if (!rows.length) listBox.append(h('li', {}, empty(source.length ? 'No programme matches that search.' : progTab === 'previous' ? 'No past programmes yet.' : (canManage ? 'No programmes coming up — add one below.' : 'No programmes scheduled yet.'))));
  };
  const tabBtns = [['upcoming', 'Upcoming'], ['previous', 'Previous']].map(([k, label]) => h('button', { type: 'button', class: progTab === k ? 'on' : '',
    onclick: () => { progTab = k; tabBtns.forEach((b, i) => b.classList.toggle('on', ['upcoming', 'previous'][i] === k)); pickDefault(); drawList(); } }, label));
  const pickDefault = () => {
    const source = progTab === 'previous' ? past : upcoming;
    if (!source.some((p) => p.id === selectedProgrammeId)) selectedProgrammeId = source[0]?.id ?? null;
    const p = withOcc.find((x) => x.id === selectedProgrammeId);
    if (p) renderDetail(p); else detailPane.replaceChildren(h('div', { class: 'people-detail-empty' }, icon('calendar', { size: 30 }),
      empty(withOcc.length ? 'Choose a programme from the list.' : 'No programmes yet.'),
      canManage && h('button', { class: 'btn sm', onclick: () => editForm() }, icon('plus', { size: 14 }), 'Add programme')));
  };
  if (!withOcc.some((p) => p.id === selectedProgrammeId)) selectedProgrammeId = null;
  if (selectedProgrammeId) progTab = upcoming.some((p) => p.id === selectedProgrammeId) ? 'upcoming' : 'previous';
  else if (!upcoming.length && past.length) progTab = 'previous';
  tabBtns.forEach((b, i) => b.classList.toggle('on', ['upcoming', 'previous'][i] === progTab));
  pickDefault(); drawList();
  const listPane = h('div', { class: 'card prog-list-pane' },
    h('div', { class: 'tabs prog-tabs' }, tabBtns),
    h('input', { type: 'search', placeholder: 'Search programmes…', oninput: (e) => { listQ = e.target.value; drawList(); } }),
    listBox,
    canManage && h('div', { class: 'prog-list-foot' },
      h('button', { class: 'btn ghost sm', onclick: () => editForm() }, icon('plus', { size: 14 }), 'Add'),
      h('button', { class: 'btn ghost sm', disabled: withOcc.length === 0, title: 'Edit the chosen programme', onclick: () => { const p = withOcc.find((x) => x.id === selectedProgrammeId); if (p) editForm(p); else toast('Choose a programme first.', 'err'); } }, icon('edit', { size: 14 }), 'Edit')));

  const editForm = (p = {}) => {
    // The weekdays its days fall on (a Friday to Monday convention: Fri, Sat, Sun, Mon), for the sessions' "Held on".
    // "Held on": Monday to Sunday, always all seven, with nothing ticked: the days it is held are ticked
    // by hand. (A programme saved before this choice existed shows the days it ran on.)
    const MON_FIRST = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const weekdaysOf = (date, n) => { if (!date) return []; const out = new Set(); for (let i = 0; i < Math.min(n, 7); i++) { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + i); out.add(DAY_NAMES[d.getDay()]); } return MON_FIRST.filter((x) => out.has(x)); };
    const heldStart = p.heldDays?.length ? p.heldDays : p.id && p.takeAttendance ? weekdaysOf(p.date, sessionDaysOf(p)) : [];
    const heldBoxes = MON_FIRST.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'heldDays', value: d, checked: heldStart.includes(d) }), ' ', d.slice(0, 3)));
    const ticked = () => heldBoxes.map((l) => l.querySelector('input')).filter((x) => x.checked).map((x) => x.value);
    const datesHint = h('div', { class: 'hint' });
    const times = sessionsEditor({ start: p.start, end: p.end, sessions: p.sessions, dayChoices: heldStart, graceMinutes: grace });
    // Its logo or flyer: shrunk on the way in (at most 900 pixels and about 300 KB, whatever size the
    // file was), so it shows sharply but stays light to keep and to load.
    let image = p.image ?? null;
    const imagePick = photoPicker(image, (x) => { image = x; }, { label: 'Logo or flyer (optional)', fit: 'contain', compress: { maxSize: 900, maxBytes: 300 * 1024 } });
    const dlg = modal(p.id ? 'Edit programme' : 'New programme', h('form', { onsubmit: async (e) => {
      e.preventDefault(); const f = e.target;
      const take = f.elements.takeAttendance.checked;
      if (take && !ticked().length) return toast('Tick at least one day it is held on.', 'err');
      const t = take ? times.read() : { start: p.start, end: p.end, sessions: p.sessions };
      if (t.error) return toast(t.error, 'err');
      const rec = { ...p, name: val(f, 'name'), date: val(f, 'date'), recurring: f.elements.recurring.checked,
        location: val(f, 'location'), notes: val(f, 'notes'), image: image ?? undefined, takeAttendance: take,
        start: t.start, end: t.end, sessions: t.sessions,
        sessionDays: take ? sessionDaysOf({ sessionDays: val(f, 'sessionDays') }) : p.sessionDays, heldDays: take ? ticked() : p.heldDays };
      try {
        delete rec.occ; delete rec.days;
        const id = await repo.save('programmes', rec); rec.id = rec.id ?? id;
        if (take || p.serviceId) await repo.save('programmes', await linkProgrammeSession(repo, rec, services));
        if (take) toast(`Saved. Clock-in on ${rec.sessionDays === 1 ? 'that day' : `those ${rec.sessionDays} days`} counts for ${rec.name}.`);
        selectedProgrammeId = rec.id;
      } catch (ex) { return toast(ex.message, 'err'); }
      dlg.close(); if (!f.elements.takeAttendance.checked) toast('Saved'); rerender();
    } },
      h('div', { class: 'row' }, field('Programme name', h('input', { name: 'name', required: true, value: p.name ?? '', placeholder: 'Annual Convention, Harvest, Watch Night…' })),
        field('Date', h('input', { name: 'date', type: 'date', required: true, value: p.date ?? '' })),
        field('Location', h('input', { name: 'location', value: p.location ?? '', placeholder: 'Main auditorium' }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'recurring', checked: p.recurring ?? false }), 'Repeats every year on this date'),
      field('Notes', h('textarea', { name: 'notes', rows: 2 }, p.notes ?? '')),
      imagePick,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'takeAttendance', checked: !!p.takeAttendance }), 'Take attendance and clock-in for this programme'),
      h('div', { class: 'prog-session' },
        h('p', { class: 'hint' }, 'Clock-in scans on its dates count for this programme instead of the usual service, and its start time decides who is late. It shows in Services under Special weeks.'),
        h('div', { class: 'row' }, field('Runs for (days)', h('input', { name: 'sessionDays', type: 'number', min: 1, max: 31, value: p.sessionDays ?? 1 }), 'How many days it is held on')),
        field('Held on', h('div', { class: 'day-checks held-days' }, heldBoxes), datesHint),
        times.el),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save'),
        p.id && h('button', { type: 'button', class: 'btn del', onclick: async () => {
          if (await confirmDialog(`Delete "${p.name}"? This can't be undone.`)) { await linkProgrammeSession(repo, { ...p, takeAttendance: false }, services); await repo.remove('programmes', p.id); selectedProgrammeId = null; dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete'))), { wide: true });
    const box = dlg.el?.querySelector('.prog-session'), tick = dlg.el?.querySelector('input[name=takeAttendance]');
    if (box && tick) { box.hidden = !tick.checked; tick.addEventListener('change', () => { box.hidden = !tick.checked; }); }
    const form = dlg.el?.querySelector('form');
    const redays = () => {
      const date = form.elements.date.value, n = sessionDaysOf({ sessionDays: form.elements.sessionDays.value });
      times.setDayChoices(ticked());
      // The actual dates, so it is plain what "Runs for" and the ticks add up to.
      const ds = date ? programmeDates({ date, recurring: form.elements.recurring.checked, sessionDays: n, heldDays: ticked() }) : [];
      datesHint.textContent = !ticked().length ? 'Tick the days it is held on.' : ds.length ? `Dates: ${ds.map((d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })).join(', ')}` : '';
    };
    heldBoxes.forEach((l) => l.querySelector('input').addEventListener('change', redays));
    form?.elements.date.addEventListener('change', redays); form?.elements.sessionDays.addEventListener('input', redays); form?.elements.recurring.addEventListener('change', redays); redays();
  };

  // Export CSV / PDF — the whole calendar (upcoming and past), each programme's own
  // registration counts included, same as the on-screen "N registered" button per row.
  const exportRows = [...upcoming, ...past].map((p) => ({ p, c: regCounts(p.id) }));
  const exportCsv = () => download('programme-calendar.csv', toCsv([
    ['programme', 'date', 'location', 'recurring', 'registered', 'attended', 'cancelled', 'total'],
    ...exportRows.map(({ p, c }) => [p.name, dateKey(p.occ), p.location ?? '', p.recurring ? 'yes' : 'no', c.registered, c.attended, c.cancelled, c.total])]), 'text/csv');
  const printHead = pdfHeader(churchName, cs, 'Programme calendar', h('div', {}, `${raw.length} programme${raw.length === 1 ? '' : 's'}`), user.name);
  const printSection = (label, list) => list.length ? h('div', {}, h('h4', {}, label),
    h('table', { class: 'print-table' }, h('thead', {}, h('tr', {}, ['Programme', 'Date', 'Location', 'Registered', 'Attended', 'Cancelled'].map((t) => h('th', {}, t)))),
      h('tbody', {}, list.map((p) => { const c = regCounts(p.id); return h('tr', {},
        h('td', {}, p.name), h('td', {}, fmtDate(dateKey(p.occ))), h('td', {}, p.location ?? ''), h('td', {}, c.registered), h('td', {}, c.attended), h('td', {}, c.cancelled)); })))) : null;

  // ---- Free dates: a month calendar of which days already have a programme or special week, so a free
  // day, weekend or week for a new programme is easy to find. Weekly services (Sunday service, Bible
  // studies…) happen every week, so they don't count as busy.
  let freeMonth = today().slice(0, 7);
  const busyIn = (year) => {
    const busy = new Map(); // date -> [names]
    const mark = (d, name) => { if (!busy.has(d)) busy.set(d, []); if (!busy.get(d).includes(name)) busy.get(d).push(name); };
    for (const p of raw) {
      const base = p.recurring ? `${year}${p.date.slice(4)}` : p.date;
      const ds = p.takeAttendance ? programmeDates({ ...p, date: base, recurring: false }) : [base];
      for (const d of ds) mark(d, p.name);
    }
    for (const sp of services.filter(isSpecialWeek)) if (!sp.programmeId) for (const d of specialDates(sp)) mark(d, sp.name);
    return busy;
  };
  const freeDates = () => {
    const body = h('div', { class: 'free-dates' });
    const draw = () => {
      const [y, m] = freeMonth.split('-').map(Number);
      const busy = new Map([...busyIn(y - 1), ...busyIn(y), ...busyIn(y + 1)]);
      const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
      const lead = (first.getDay() + 6) % 7; // weeks start on Monday
      const iso = (d) => `${freeMonth}-${String(d).padStart(2, '0')}`;
      const todayIso = today();
      const cells = [...Array(lead)].map(() => h('div', { class: 'fd-cell empty' }));
      for (let d = 1; d <= days; d++) {
        const k = iso(d), names = busy.get(k) ?? [], wkday = new Date(y, m - 1, d).getDay(), past = k < todayIso;
        cells.push(h(names.length || past || !canManage ? 'div' : 'button', {
          type: 'button', class: `fd-cell ${names.length ? 'busy' : 'free'} ${wkday === 0 || wkday === 6 ? 'weekend' : ''} ${past ? 'past' : ''} ${k === todayIso ? 'today' : ''}`.replace(/\s+/g, ' ').trim(),
          title: names.length ? names.join(', ') : past ? '' : 'Free: add a programme on this day',
          ...(!names.length && !past && canManage && { onclick: () => { dlg.close(); editForm({ date: k }); } }) },
          h('span', { class: 'fd-day' }, d), ...names.slice(0, 2).map((n) => h('span', { class: 'fd-name' }, n)), names.length > 2 && h('span', { class: 'fd-name' }, `+${names.length - 2} more`)));
      }
      // Free weekends (Saturday and Sunday both free) and free whole weeks (Monday to Sunday) this month.
      const free = (d) => d >= todayIso && !busy.has(d);
      const fmt = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
      const weekends = [], weeks = [];
      for (let d = 1; d <= days; d++) {
        const dt = new Date(y, m - 1, d), k = iso(d);
        if (dt.getDay() === 6) { const sun = dateKey(new Date(y, m - 1, d + 1)); if (free(k) && free(sun)) weekends.push(`${fmt(k)} – ${fmt(sun)}`); }
        if (dt.getDay() === 1) { const all = [...Array(7)].map((_, i) => dateKey(new Date(y, m - 1, d + i))); if (all.every(free)) weeks.push(`${fmt(all[0])} – ${fmt(all[6])}`); }
      }
      const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      body.replaceChildren(
        h('div', { class: 'bar' },
          h('div', { class: 'giving-chart-tools' },
            h('button', { type: 'button', class: 'icon-btn', title: 'Earlier month', 'aria-label': 'Earlier month', onclick: () => { freeMonth = dateKey(new Date(y, m - 2, 1)).slice(0, 7); draw(); } }, icon('chevronLeft', { size: 16 })),
            h('span', { class: 'giving-chart-month' }, monthName),
            h('button', { type: 'button', class: 'icon-btn', title: 'Later month', 'aria-label': 'Later month', onclick: () => { freeMonth = dateKey(new Date(y, m, 1)).slice(0, 7); draw(); } }, h('span', { style: 'display:flex;transform:rotate(180deg)' }, icon('chevronLeft', { size: 16 })))),
          h('div', { class: 'fd-key hint' }, h('span', { class: 'k-free' }, 'Free'), h('span', { class: 'k-busy' }, 'Has a programme'))),
        h('div', { class: 'fd-summary' },
          h('div', {}, h('b', {}, 'Free weekends: '), weekends.length ? weekends.join(' · ') : 'none left this month'),
          h('div', {}, h('b', {}, 'Free whole weeks: '), weeks.length ? weeks.join(' · ') : 'none this month')),
        h('div', { class: 'fd-grid' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => h('div', { class: 'fd-head' }, x)), cells),
        canManage && h('p', { class: 'hint' }, 'Click a free day to add a programme on it.'));
    };
    draw();
    const dlg = modal('Free dates for a programme', body, { xwide: true });
  };

  return h('div', {},
    printHead, h('div', { class: 'print-only' }, printSection('Upcoming', upcoming), printSection('Past', past)),
    h('div', { class: 'bar noprint' }, h('h2', {}, 'Programme calendar'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', onclick: () => printPage() }, icon('print', { size: 15 }), 'Export PDF'),
        h('button', { class: 'btn ghost', onclick: exportCsv }, icon('download', { size: 15 }), 'Export CSV'),
        h('button', { class: 'btn ghost', onclick: () => freeDates() }, icon('calendar', { size: 15 }), 'Free dates'),
        canManage && h('button', { class: 'btn', onclick: () => editForm() }, icon('plus', { size: 15 }), 'Add programme'))),
    h('p', { class: 'hint noprint' }, "Your church's yearly calendar of programmes. Whichever one is coming up within the next two weeks also shows on the Home dashboard, counting down to the day."),
    h('div', { class: 'prog-shell noprint' }, listPane, detailPane));
}
