import { h, field, val, timePicker, opts, byName, sum, money, today, fmtDate, fmtTime, modal, confirmDialog, toast, empty, monthKey, signedAmount, photoPicker, attendanceCount, attendanceChecklist, avatar, niceOpts, amountLooksRight } from '../ui.js';
import { showMemberProfile } from './members.js';
import { icon } from '../icons.js';
import { TYPES, METHODS, post } from './finance.js';
import { SERVICES } from './attendance.js';

// The ministry open as its own page (null = the list of ministry cards). Kept between redraws, so
// adding someone to the roster or saving attendance stays on the ministry; choosing Ministries in the
// menu goes back to the list (closeMinistryPage, called from main.js).
let openMinistryId = null;
// Home's "Set meeting days" shows only the ministries that have none (until "Show all ministries" or the menu).
let onlyNoMeetDay = false;
export const closeMinistryPage = () => { openMinistryId = null; onlyNoMeetDay = false; };
export const showMinistriesWithoutMeetingDay = () => { openMinistryId = null; onlyNoMeetDay = true; };
// The side menu's Ministries list opens one ministry's page directly.
export const openMinistryPage = (id) => { openMinistryId = id; onlyNoMeetDay = false; };
export const currentMinistryId = () => openMinistryId;

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// A ministry can meet on more than one day (e.g. a choir that rehearses Wednesdays AND
// Fridays) — `meetDays` is the list of them, ticked from checkboxes rather than one select.
// `meetDay` (singular) is kept around only for a ministry saved before this existed; it's
// read as a one-day `meetDays` and never written again once that ministry is next edited.
const meetDaysOf = (m) => (m.meetDays?.length ? m.meetDays : m.meetDay ? [m.meetDay] : []);
// Backward-compatible meeting-time label: a ministry now stores structured day(s) + time
// (meetDays/meetTime, shown as e.g. "Wednesdays & Fridays · 6:00 PM"), but one saved before
// any of this existed still carries the old freeform `meets` text ("Fridays 6pm"), shown
// as-is until that ministry is next edited.
// "Fridays" for one day, "Wednesdays & Fridays" for two, "Sundays, Wednesdays & Fridays" for
// three or more — always in DAYS (week) order, not tick order.
const joinDays = (days) => {
  const ordered = DAYS.filter((d) => days.includes(d)).map((d) => `${d}s`);
  return ordered.length > 1 ? `${ordered.slice(0, -1).join(', ')} & ${ordered.at(-1)}` : ordered[0] ?? '';
};
const meetLabel = (m) => {
  const days = meetDaysOf(m);
  return days.length || m.meetTime ? [days.length && joinDays(days), m.meetTime && fmtTime(m.meetTime)].filter(Boolean).join(' · ') : (m.meets ?? '');
};

export async function ministriesView({ repo, user, ministries, members, rerender, go, tabs = [] }) {
  // 'ministries' is only ever a reachable tab for owner/admin/secretary/leader (see main.js's
  // TABS) — all four of whom can also read 'attendance' (permissions.js), so unlike 'transactions'
  // (which excludes secretary) the attendance fetch below needs no role gate of its own.
  const [updates, tx, recs] = await Promise.all([repo.list('ministryUpdates'),
    ['owner', 'admin', 'treasurer', 'leader'].includes(user.role) ? repo.list('transactions') : [], repo.list('attendance')]);
  updates.sort((a, b) => (b.date + (b.at ?? 0)).localeCompare(a.date + (a.at ?? 0)));
  const isAdmin = ['owner', 'admin'].includes(user.role);
  const canPost = user.role !== 'treasurer';
  const month = monthKey(today());
  // Sub-ministries (Joy and YS2 under Women Ministry): a ministry with parentId belongs under that one.
  // One level only: a sub-ministry cannot have sub-ministries of its own.
  const byId = Object.fromEntries(ministries.map((m) => [m.id, m]));
  const parentOf = (m) => (m.parentId && byId[m.parentId] && !byId[m.parentId].parentId ? byId[m.parentId] : null);
  const subsOf = (m) => ministries.filter((x) => x.parentId === m.id).sort(byName);
  const logoBadge = (m, size) => (m.logo ? h('img', { src: m.logo, class: `ministry-logo${size === 'lg' ? ' lg' : ''}`, alt: '' }) : icon('church', { size: size === 'lg' ? 26 : 18 }));

  const editForm = (m = {}, { focusDays = false } = {}) => {
    let logo = m.logo ?? null;
    const checkedDays = new Set(meetDaysOf(m));
    const dayBoxes = DAYS.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'meetDays', value: d, checked: checkedDays.has(d) }), ' ', d));
    const dlg = modal(m.id ? 'Edit ministry' : 'New ministry', h('form', { onsubmit: async (e) => {
      e.preventDefault(); const f = e.target;
      const meetDays = [...f.querySelectorAll('input[name=meetDays]:checked')].map((c) => c.value);
      await repo.save('ministries', { ...m, name: val(f, 'name'), leader: val(f, 'leader'),
        meetDays, meetDay: undefined, meetTime: val(f, 'meetTime') || undefined,
        description: val(f, 'description'), logo: logo ?? undefined, parentId: val(f, 'parentId') || undefined });
      dlg.close(); toast('Saved'); rerender();
    } },
      photoPicker(logo, (p) => { logo = p; }, { label: 'Ministry logo', fit: 'contain' }),
      h('div', { class: 'row' }, field('Ministry name', h('input', { name: 'name', required: true, value: m.name ?? '' })),
        // A ministry that already has sub-ministries stays a main one.
        field('Part of', h('select', { name: 'parentId', disabled: m.id && subsOf(m).length > 0 },
          h('option', { value: '' }, '— a main ministry —'),
          opts(ministries.filter((x) => x.id !== m.id && !x.parentId).sort(byName).map((x) => [x.id, x.name]), m.parentId ?? '')),
          m.id && subsOf(m).length ? `It has sub-ministries (${subsOf(m).map((x) => x.name).join(', ')}), so it stays a main ministry.` : 'Choose one to make this a sub-ministry, e.g. Joy under Women Ministry.'),
        field('Leader', h('input', { name: 'leader', value: m.leader ?? '' }), 'Create their login under Staff so they can update this ministry.'),
        field('Meeting time', timePicker('meetTime', m.meetTime))),
      field('Meeting day(s)', h('div', { class: 'meet-days' }, dayBoxes), 'Tick every day this ministry regularly meets.'),
      field('About', h('textarea', { name: 'description', rows: 2 }, m.description ?? '')),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save'),
        m.id && h('button', { type: 'button', class: 'btn del', onclick: async () => {
          const subs = subsOf(m);
          if (!(await confirmDialog(`Delete the ${m.name} ministry? Members stay in the register.${subs.length ? ` Its sub-ministries (${subs.map((x) => x.name).join(', ')}) become main ministries.` : ''}`))) return;
          for (const x of subs) await repo.save('ministries', { ...x, parentId: undefined });
          await repo.remove('ministries', m.id); openMinistryId = null; dlg.close(); rerender(); } }, icon('trash', { size: 15 }), 'Delete'))));
    // Opened from "No meeting day set": straight to the day boxes, highlighted.
    if (focusDays) requestAnimationFrame(() => {
      const box = dlg.el.querySelector('.meet-days');
      box?.scrollIntoView({ block: 'center' }); box?.classList.add('attention-flash'); box?.querySelector('input')?.focus();
    });
  };

  // Owner/admin already manage everything about a ministry; a ministry's own leader gets just
  // enough here to run their roster — see openMinistry's rosterList/addRow below. Nobody else
  // (secretary, treasurer) gets roster controls on this screen.
  const canManageRoster = isAdmin || user.role === 'leader';

  const openMinistry = (m) => { openMinistryId = m.id; window.scrollTo(0, 0); rerender(); };
  const canOpenProfiles = tabs.includes('members') && typeof go === 'function';

  const ministryPage = (m) => {
    let ppl = members.filter((x) => x.ministryIds?.includes(m.id)).sort(byName);
    const mine = updates.filter((u) => u.ministryId === m.id);
    const feed = h('div');
    const drawFeed = () => feed.replaceChildren(...(mine.length ? mine.map((u) => h('div', { class: 'feed' }, h('span', { class: 'hint' }, `${fmtDate(u.date)} · ${u.author}`), h('div', {}, u.text),
      (isAdmin || u.author === user.name) && h('button', { class: 'btn del sm', onclick: async () => { await repo.remove('ministryUpdates', u.id); mine.splice(mine.indexOf(u), 1); drawFeed(); } }, icon('trash', { size: 13 })))) : [empty('No updates yet.')]));
    drawFeed();

    // Roster: add/remove members straight from the ministry, without touching anyone's personal
    // info (that stays exclusive to the Members section — see permissions.js's roster-only write
    // rule, which enforces the same boundary server-side). `directory` is only ever fetched for a
    // leader, whose local `members` already excludes anyone not already in one of their
    // ministries; an owner/admin already has everyone locally.
    let directory = null;
    const rosterHeading = h('h4', {}, `Members (${ppl.length})`);
    const rosterList = h('div');
    const addRow = h('div', { class: 'roster-add' });

    const removeMember = async (mem) => {
      if (!(await confirmDialog(`Remove ${mem.name} from ${m.name}? This only takes them off this ministry's roster — the rest of their record is unchanged.`, 'Remove'))) return;
      try {
        const updated = await repo.rosterChange(mem.id, m.id, 'remove');
        const idx = members.findIndex((x) => x.id === mem.id); if (idx >= 0) members[idx] = updated;
        ppl = ppl.filter((x) => x.id !== mem.id);
        drawRoster(); drawAddRow(); toast(`${updated.name} removed from ${m.name}`); rerender();
      } catch (e) { toast(e.message, 'err'); }
    };
    const addMember = async (id) => {
      try {
        const updated = await repo.rosterChange(id, m.id, 'add');
        const idx = members.findIndex((x) => x.id === id); if (idx >= 0) members[idx] = updated; else members.push(updated);
        ppl = [...ppl, updated].sort(byName);
        drawRoster(); drawAddRow(); toast(`${updated.name} added to ${m.name}`); rerender();
      } catch (e) { toast(e.message, 'err'); }
    };
    // One row per member: picture, name and phone. Clicking the name opens their full profile on the
    // Members page; the × beside it only takes them off this ministry.
    const drawRoster = () => {
      rosterHeading.textContent = `Members (${ppl.length})`;
      rosterList.replaceChildren(ppl.length
        ? h('ul', { class: 'roster-rows' }, ppl.map((x) => h('li', { class: 'roster-row' },
            h(canOpenProfiles ? 'button' : 'div', { type: canOpenProfiles ? 'button' : undefined, class: 'roster-who', title: canOpenProfiles ? `Open ${x.name}'s profile` : undefined,
              onclick: canOpenProfiles ? () => { showMemberProfile(x.id, { label: m.name, tab: 'ministries' }); go('members'); } : undefined },
              avatar(x.name, x.photo, 32), h('span', {}, h('b', {}, x.name), x.phone && h('small', {}, x.phone))),
            canManageRoster && h('button', { type: 'button', class: 'icon-btn roster-remove', title: `Remove ${x.name} from ${m.name}`, 'aria-label': `Remove ${x.name} from ${m.name}`, onclick: () => removeMember(x) }, icon('close', { size: 13 })))))
        : empty('No members assigned yet.'));
    };
    const drawAddRow = async () => {
      if (!canManageRoster) return;
      if (user.role === 'leader' && !directory) directory = await repo.memberDirectory().catch(() => []);
      const pool = isAdmin ? members : directory.map((d) => members.find((x) => x.id === d.id) ?? d);
      const already = new Set(ppl.map((x) => x.id));
      const avail = pool.filter((x) => !already.has(x.id)).sort(byName);
      const sel = h('select', {}, h('option', { value: '' }, avail.length ? 'Add an existing member…' : 'No other members to add'),
        ...avail.map((x) => h('option', { value: x.id }, x.name)));
      addRow.replaceChildren(h('form', { class: 'inline', onsubmit: (e) => { e.preventDefault(); if (sel.value) addMember(sel.value); } },
        sel, h('button', { class: 'btn ghost sm', disabled: !avail.length }, icon('plus', { size: 13 }), 'Add')));
    };
    drawRoster(); drawAddRow();

    // Attendance: same treatment as Finance below — kept inline instead of handing off to the
    // church-wide Attendance page (this used to be a "View attendance" button doing
    // `go('attendance', m.id)`). Every record here still posts into the shared 'attendance'
    // collection tagged with this ministry's id, so it shows up on the Attendance tab too,
    // filterable by ministry, exactly as before. Unlike Finance, this has no role gate — every
    // role that can even reach the Ministries screen (owner/admin/secretary/leader) can already
    // read and write attendance (permissions.js), the same set that could reach the old button.
    const memName = Object.fromEntries(members.map((x) => [x.id, x.name]));
    const myRecs = () => recs.filter((r) => r.ministryId === m.id).sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));
    const attendanceList = h('div');
    const drawAttendanceList = () => {
      const rows = myRecs();
      attendanceList.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Service', 'Total'].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => openAttendanceDetail(r) },
          h('td', {}, fmtDate(r.date)), h('td', {}, r.service), h('td', {}, attendanceCount(r))))))
        : empty('No attendance recorded for this ministry yet.'));
    };
    // Same reasoning as Finance's refreshTx: refetch the authoritative collection after any
    // write rather than hand-constructing what we think just got saved.
    const refreshRecs = async () => { recs.splice(0, recs.length, ...(await repo.list('attendance'))); drawAttendanceList(); };
    const ministryTakeForm = (rec = {}) => {
      const checklist = attendanceChecklist(ppl, rec);
      const counter = h('span', { class: 'hint' });
      const recount = () => { const c = checklist.counts(); counter.textContent = `${c.present} present · ${c.late} late · ${c.excused} excused`; };
      checklist.onChange(recount);
      const svc = h('input', { name: 'service', required: true, value: rec.service ?? SERVICES[0], list: 'ministry-svc-list' });
      const f = h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const { presentIds, lateIds, excusedIds } = checklist.result();
        await repo.save('attendance', { ...rec, date: val(f, 'date'), service: val(f, 'service'), ministryId: m.id, presentIds, lateIds, excusedIds, extra: Number(val(f, 'extra')) || 0 });
        dlg3.close(); toast('Attendance saved'); await refreshRecs(); rerender();
      } },
        h('datalist', { id: 'ministry-svc-list' }, SERVICES.map((s) => h('option', { value: s }))),
        h('div', { class: 'row' }, field('Date', h('input', { name: 'date', type: 'date', value: rec.date ?? today(), required: true })), field('Service / meeting', svc),
          field('Extra headcount', h('input', { name: 'extra', type: 'number', min: 0, value: rec.extra ?? 0 }), 'Visitors or children not on the register')),
        ppl.length ? h('div', {}, counter, checklist.el) : empty("Add members to this ministry's roster first to tick them present — or just enter a headcount."),
        h('p', { class: 'actions' }, h('button', { class: 'btn' }, rec.id ? 'Save changes' : 'Save attendance')));
      const dlg3 = modal(rec.id ? 'Edit attendance' : 'Take attendance', f, { wide: true }); recount();
    };
    const openAttendanceDetail = (r) => {
      const presentNames = (r.presentIds ?? []).map((id) => memName[id]).filter(Boolean);
      const lateNames = (r.lateIds ?? []).map((id) => memName[id]).filter(Boolean);
      const excusedNames = (r.excusedIds ?? []).map((id) => memName[id]).filter(Boolean);
      const dlg4 = modal(`${r.service} · ${fmtDate(r.date)}`, h('div', {},
        h('p', { class: 'hint' }, `${presentNames.length} present · ${lateNames.length} late · ${excusedNames.length} excused${r.extra ? ` · ${r.extra} extra` : ''}`),
        presentNames.length ? h('p', {}, presentNames.map((n) => h('span', { class: 'pill good' }, n))) : null,
        lateNames.length ? h('p', {}, h('b', {}, 'Late: '), lateNames.map((n) => h('span', { class: 'pill warn' }, n))) : null,
        excusedNames.length ? h('p', {}, h('b', {}, 'Excused: '), excusedNames.map((n) => h('span', { class: 'pill muted' }, n))) : null,
        !presentNames.length && !lateNames.length && !excusedNames.length ? empty('No individual names recorded.') : null,
        h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: () => { dlg4.close(); ministryTakeForm(r); } }, 'Edit'),
          h('button', { class: 'btn del', onclick: async () => { if (await confirmDialog('Delete this attendance record?')) { await repo.remove('attendance', r.id); dlg4.close(); await refreshRecs(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete'))));
    };
    drawAttendanceList();

    // Finance: kept inside this modal rather than handing off to the church-wide Finance page
    // (this used to just be a "View finance" button doing `go('finance', m.id)`) — a leader
    // shouldn't need a whole separate page just to record their own ministry's offering, and
    // nobody should lose their place in the ministry to check it. Every entry here still posts
    // into the exact same shared 'transactions' ledger the Finance tab reads, tagged with this
    // ministry's id, so it shows up there too — filterable by ministry — exactly as before; only
    // the "leave this screen to see or record it" part is gone.
    const canFinance = user.role !== 'secretary'; // matches who could reach the old "View finance" button
    const myTx = () => tx.filter((t) => t.ministryId === m.id).sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));
    const statTiles = h('div', { class: 'grid' });
    const drawStats = () => {
      const rows = myTx().filter((t) => t.date.startsWith(month));
      const giving = sum(rows.filter((t) => t.type !== 'expense'), signedAmount);
      const spent = sum(rows.filter((t) => t.type === 'expense'), signedAmount);
      statTiles.replaceChildren(h('div', { class: 'card stat' }, h('b', {}, money(giving)), h('span', {}, 'Income this month')),
        h('div', { class: 'card stat' }, h('b', {}, money(spent)), h('span', {}, 'Spent this month')));
    };
    const financeList = h('div');
    const drawFinanceList = () => {
      const rows = myTx();
      const reversalOf = Object.fromEntries(rows.filter((t) => t.reverses).map((t) => [t.reverses, t]));
      financeList.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Type', 'Amount', 'Member'].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows.map((t) => { const settled = t.reverses || reversalOf[t.id];
          return h('tr', { class: 'click', onclick: () => ministryTxForm(t) },
            h('td', {}, fmtDate(t.date)),
            h('td', {}, h('span', { class: `pill ${t.type === 'expense' ? 'bad' : ''}` }, t.type),
              t.reverses ? h('span', { class: 'pill', title: 'Reversal' }, 'reversal') : reversalOf[t.id] ? h('span', { class: 'pill bad', title: 'A reversal was posted for this entry' }, 'voided') : null),
            h('td', { class: (t.type === 'expense' ? 'neg' : '') + (settled ? ' voided' : '') }, (t.type === 'expense' ? '−' : '') + money(t.amount)),
            h('td', {}, memName[t.memberId] ?? '')); })))
        : empty('No finance recorded for this ministry yet.'));
    };
    // After any post (new entry, correction, or reversal) the in-memory `tx` this modal is
    // reading from (fetched once, up top in ministriesView) has to be brought back in line with
    // what the server/local store actually now holds — refetching it here, rather than
    // hand-constructing what we think just got written, is what a correction's own two writes
    // (the reversal AND the replacement) need anyway, and keeps this in lockstep with whatever
    // the shared 'transactions' collection settles on.
    const refreshTx = async () => { tx.splice(0, tx.length, ...(await repo.list('transactions'))); drawStats(); drawFinanceList(); };
    const ministryTxForm = (t = {}) => {
      const reversalOf = Object.fromEntries(myTx().filter((x) => x.reverses).map((x) => [x.reverses, x]));
      const voided = t.id && (t.reverses || reversalOf[t.id]);
      const memberSel = h('select', { name: 'memberId', disabled: voided }, h('option', { value: '' }, '— none —'), opts(members.slice().sort(byName).map((x) => [x.id, x.name]), t.memberId));
      const f = h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const amount = Number(val(f, 'amount'));
        if (!(amount > 0)) return toast('Enter an amount above zero.', 'err'); if (!(await amountLooksRight(amount))) return;
        const payload = { date: val(f, 'date'), type: val(f, 'type'), amount, method: val(f, 'method'), memberId: val(f, 'memberId') || undefined, ministryId: m.id, note: val(f, 'note') };
        if (t.id) {
          await post(repo, user, t, { reverses: t.id, note: `Correction — reverses entry from ${fmtDate(t.date)}` });
          await repo.save('transactions', { ...payload, correctsId: t.id, at: Date.now(), recordedBy: user.name });
          dlg2.close(); toast('Correction posted — the original stays on record'); await refreshTx(); rerender();
        } else {
          await repo.save('transactions', { ...payload, at: Date.now(), recordedBy: user.name });
          dlg2.close(); toast('Entry recorded'); await refreshTx(); rerender();
        }
      } },
        voided && h('p', { class: 'hint' }, t.reverses ? 'This is a reversal entry.' : 'This entry has been reversed — it is settled and can no longer be changed.'),
        h('div', { class: 'row' },
          field('Date', h('input', { name: 'date', type: 'date', value: t.date ?? today(), required: true, disabled: voided })),
          field('Type', h('select', { name: 'type', disabled: voided }, opts(niceOpts(TYPES), t.type ?? 'tithe'))),
          field('Amount', h('input', { name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true, value: t.amount ?? '', inputmode: 'decimal', disabled: voided })),
          field('Method', h('select', { name: 'method', disabled: voided }, opts(niceOpts(METHODS), t.method))),
          field('Member (optional)', memberSel),
          field('Note / reference', h('input', { name: 'note', value: t.note ?? '', placeholder: 'e.g. MoMo ref', disabled: voided }))),
        h('p', { class: 'actions' },
          !voided && h('button', { class: 'btn' }, t.id ? 'Post correction' : 'Record'),
          t.id && !voided && h('button', { type: 'button', class: 'btn del', onclick: async () => {
            if (await confirmDialog('Post a reversing entry to cancel this out? The original stays on record for the audit trail.', 'Reverse entry')) {
              await post(repo, user, t, { reverses: t.id, note: `Reversal of entry from ${fmtDate(t.date)}` });
              dlg2.close(); await refreshTx(); rerender();
            } } }, icon('trash', { size: 15 }), 'Reverse')));
      const dlg2 = modal(t.id ? (voided ? 'Entry (settled)' : 'Correct or reverse entry') : 'Record ministry income / expense', f);
    };
    if (canFinance) { drawStats(); drawFinanceList(); }

    const meets = meetLabel(m);
    // Same coloured header band as a member's profile: logo, name, leader and meeting days, then a
    // few counters for this month, so every "detail" screen in the app opens the same way.
    const monthRecs = myRecs().filter((r) => r.date.startsWith(month));
    const lastMet = myRecs()[0];
    const heroStats = [
      [String(ppl.length), ppl.length === 1 ? 'Member' : 'Members'],
      [String(monthRecs.length), monthRecs.length === 1 ? 'Meeting this month' : 'Meetings this month'],
      [monthRecs.length ? String(Math.round(sum(monthRecs, attendanceCount) / monthRecs.length)) : '—', 'Average attendance'],
    ]; // money stays in the Finance part below, which updates as entries are recorded
    const hero = h('div', { class: 'profile-hero ministry-page-hero' },
      h('div', { class: 'profile-photo ministry-hero-logo' }, m.logo ? h('img', { src: m.logo, alt: '' }) : icon('church', { size: 34 })),
      h('div', { class: 'profile-who' },
        h('h2', {}, m.name),
        (m.leader || meets || parentOf(m)) && h('div', { class: 'profile-sub' }, [parentOf(m) && `Part of ${parentOf(m).name}`, m.leader && `Leader: ${m.leader}`, meets && `Meets ${meets}`].filter(Boolean).join(' · ')),
        h('div', { class: 'profile-tags' },
          lastMet ? h('span', { class: 'profile-tag soft' }, `Last met ${fmtDate(lastMet.date)}`) : h('span', { class: 'profile-tag soft' }, 'No meetings recorded yet'),
          !meetDaysOf(m).length && (isAdmin
            ? h('button', { type: 'button', class: 'profile-tag tag-btn', title: 'Choose the days it meets', onclick: () => editForm(m, { focusDays: true }) }, 'No meeting day set — set it')
            : h('span', { class: 'profile-tag' }, 'No meeting day set')))),
      h('div', { class: 'profile-stats' }, heroStats.map(([v, label]) => h('div', { class: 'profile-stat' }, h('b', {}, v), h('span', {}, label)))),
      isAdmin && h('div', { class: 'profile-actions' }, h('button', { class: 'btn hero-btn', onclick: () => editForm(m) }, icon('edit', { size: 14 }), 'Edit')));
    // The ministry's own page: back link, the coloured banner, then attendance, money and updates on
    // the left and the member list on the right (one column on a phone).
    return h('div', { class: 'ministry-page' },
      h('div', { class: 'bar' }, h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { openMinistryId = null; rerender(); } }, icon('chevronLeft', { size: 15 }), user.role === 'leader' ? 'My ministries' : 'All ministries'),
        parentOf(m) && h('button', { type: 'button', class: 'btn ghost sm', onclick: () => openMinistry(parentOf(m)) }, icon('chevronLeft', { size: 15 }), parentOf(m).name)),
      hero,
      m.description && h('p', { class: 'ministry-desc' }, m.description),
      h('div', { class: 'ministry-page-grid' },
        h('div', { class: 'ministry-main' },
          h('div', { class: 'card' },
            h('div', { class: 'bar' }, h('h4', {}, 'Attendance'), h('button', { class: 'btn ghost sm', onclick: () => ministryTakeForm() }, icon('attendance', { size: 13 }), 'Take attendance')),
            attendanceList),
          canFinance && h('div', { class: 'card' },
            h('div', { class: 'bar' }, h('h4', {}, 'Finance'), h('button', { class: 'btn ghost sm', onclick: () => ministryTxForm() }, icon('finance', { size: 13 }), 'Record')),
            statTiles, financeList),
          h('div', { class: 'card' }, h('h4', {}, 'Updates'),
            canPost && h('form', { class: 'inline', onsubmit: async (e) => { e.preventDefault(); const t = e.target.elements.t.value.trim(); if (!t) return;
              const rec = { ministryId: m.id, text: t, date: today(), at: Date.now(), author: user.name }; rec.id = await repo.save('ministryUpdates', rec); mine.unshift(rec); e.target.reset(); drawFeed(); } },
              h('input', { name: 't', placeholder: 'Post an update for this ministry…' }), h('button', { class: 'btn' }, 'Post')),
            feed)),
        h('div', { class: 'ministry-side' },
          // A main ministry lists its sub-ministries (Joy, YS2 under Women Ministry) above its members.
          !parentOf(m) && (subsOf(m).length > 0 || isAdmin) && h('div', { class: 'card sub-ministries' },
            h('div', { class: 'bar' }, h('h4', {}, `Sub-ministries${subsOf(m).length ? ` (${subsOf(m).length})` : ''}`),
              isAdmin && h('button', { type: 'button', class: 'btn ghost sm', onclick: () => editForm({ parentId: m.id }) }, icon('plus', { size: 13 }), 'Add sub-ministry')),
            subsOf(m).length ? h('ul', { class: 'roster-rows' }, subsOf(m).map((x) => {
              const n = members.filter((p) => p.ministryIds?.includes(x.id)).length;
              return h('li', { class: 'roster-row' }, h('button', { type: 'button', class: 'roster-who', onclick: () => openMinistry(x) },
                h('span', { class: 'sub-ico' }, logoBadge(x)), h('span', {}, h('b', {}, x.name), h('small', {}, `${n} member${n === 1 ? '' : 's'}${meetDaysOf(x).length ? ` · meets ${meetLabel(x)}` : ''}`))));
            })) : h('p', { class: 'hint' }, `Groups inside ${m.name} (e.g. Joy, Young Singles) with their own members, attendance and updates.`)),
          h('div', { class: 'card ministry-roster' }, rosterHeading, addRow, rosterList))));
  };

  // Sub-buttons on each ministry's own card: once a ministry exists, its attendance and finance
  // are one click away without opening the card's own detail modal first. stopPropagation keeps
  // a sub-button click from also triggering the card's onclick (which opens that modal).
  const shown = ministries.slice().sort(byName).filter((m) => !onlyNoMeetDay || !meetDaysOf(m).length);
  if (onlyNoMeetDay && !shown.length) onlyNoMeetDay = false; // all done: back to every ministry
  // Sub-ministries show inside their main ministry's card, not as cards of their own (except in the no-meeting-day list).
  const listed = onlyNoMeetDay ? shown : ministries.slice().sort(byName).filter((m) => !parentOf(m));
  const cards = listed.map((m) => {
    const n = members.filter((x) => x.ministryIds?.includes(m.id)).length;
    const last = updates.find((u) => u.ministryId === m.id);
    return h('div', { class: 'card click', onclick: () => openMinistry(m) },
      h('div', { class: 'ministry-card-head' }, logoBadge(m), h('b', {}, m.name)),
      h('div', { class: 'hint' }, `${n} member${n === 1 ? '' : 's'}${m.leader ? ' · ' + m.leader : ''}`),
      // A ministry with no meeting day can't receive weekday clock-in scans (see importers.js attendanceTargetForDay).
      meetDaysOf(m).length ? h('div', { class: 'hint' }, `Meets ${meetLabel(m)}`)
        : isAdmin ? h('button', { type: 'button', class: 'hint warn-text link-btn', title: 'Choose the days it meets', onclick: (e) => { e.stopPropagation(); editForm(m, { focusDays: true }); } }, 'No meeting day set — set it')
          : h('div', { class: 'hint warn-text' }, 'No meeting day set'),
      last ? h('p', {}, h('span', { class: 'hint' }, `${fmtDate(last.date)}: `), last.text.length > 90 ? last.text.slice(0, 90) + '…' : last.text) : h('p', { class: 'hint' }, 'No updates yet'),
      parentOf(m) && h('div', { class: 'hint' }, `Part of ${parentOf(m).name}`),
      subsOf(m).length > 0 && h('div', { class: 'sub-chips' }, h('span', { class: 'hint' }, 'Sub-ministries:'),
        subsOf(m).map((x) => h('button', { type: 'button', class: 'pill sub-chip', onclick: (e) => { e.stopPropagation(); openMinistry(x); } }, x.name))),
      // Attendance and Finance both stay inside the ministry's own modal now (see openMinistry)
      // instead of jumping to a separate church-wide page, so these just open that modal.
      h('div', { class: 'actions', style: 'margin-top:8px' },
        h('button', { class: 'btn ghost sm', onclick: (e) => { e.stopPropagation(); openMinistry(m); } }, icon('attendance', { size: 13 }), 'Attendance'),
        user.role !== 'secretary' && h('button', { class: 'btn ghost sm', onclick: (e) => { e.stopPropagation(); openMinistry(m); } }, icon('finance', { size: 13 }), 'Finance')));
  });
  const current = openMinistryId && ministries.find((m) => m.id === openMinistryId);
  if (current) return ministryPage(current);
  openMinistryId = null; // it was deleted, or this login can't see it
  return h('div', {}, h('div', { class: 'bar' }, h('h2', {}, user.role === 'leader' ? 'My ministry' : 'Ministries'), isAdmin && h('button', { class: 'btn', onclick: () => editForm() }, icon('plus', { size: 15 }), 'New ministry')),
    onlyNoMeetDay && h('div', { class: 'people-only filter-banner' },
      h('span', {}, `No meeting day set · ${listed.length} ${listed.length === 1 ? 'ministry' : 'ministries'} — open each one and press Edit to choose its days`),
      h('button', { type: 'button', class: 'link-btn', onclick: () => { onlyNoMeetDay = false; rerender(); } }, 'Show all ministries')),
    cards.length ? h('div', { class: 'grid wide' }, cards) : h('div', { class: 'card' }, empty(isAdmin ? 'No ministries yet — add Choir, Youth, Ushers, Women\'s Fellowship…' : 'No ministry assigned to you yet.')));
}
