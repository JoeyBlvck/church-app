// Services: the church's weekly services -- Sunday service, Monday meeting, Tuesday Bible studies,
// Friday prayer meeting... Each is { id, name, day, start, end?, place?, leader?, description?, active }
// in the 'services' collection. Besides being the weekly timetable, they drive the clock-in device
// (importers.js attendanceTargetForDay / serviceStartFor): a day's scans are counted for that day's
// service, and its start time plus the grace period decides who is late.
import { h, field, val, timePicker, badTimeRange, dateKey, opts, today, fmtDate, fmtTime, modal, confirmDialog, toast, empty, attendanceCount, attendanceChecklist, byName } from '../ui.js';
import { icon } from '../icons.js';
import { sessionsEditor, timesLabel } from '../sessions.js';
import { importAttendanceRows, readAttendanceFile } from '../attendance-import.js';
import { rollYearlyProgrammes } from '../programme-link.js';
import { DAY_NAMES, dayNameFor, isActiveService, isSpecialWeek, specialOn, specialDates, sessionsOn, sessionServiceName } from '../importers.js';

// The service open as its own page (null = the week's list). Home's "Today" strip opens one.
let openServiceId = null;
export const openServicePage = (id) => { openServiceId = id; };
export const closeServicePage = () => { openServiceId = null; };
export const currentServiceId = () => openServiceId;

// One click to add the usual ones when a church starts with none.
const SUGGESTED = [
  ['Sunday service', 'Sunday', '08:00'], ['Monday meeting', 'Monday', '18:00'], ['Tuesday Bible studies', 'Tuesday', '18:00'],
  ['Wednesday midweek service', 'Wednesday', '18:00'], ['Friday prayer meeting', 'Friday', '18:30'],
];

const two = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
// Today if the service is held today, otherwise the most recent day it was held.
const lastOccurrence = (day) => {
  const d = new Date();
  for (let i = 0; i < 7; i++) { if (DAY_NAMES[d.getDay()] === day) return isoOf(d); d.setDate(d.getDate() - 1); }
  return today();
};
const timeRange = (s) => timesLabel(s); // "6:30 PM – 9:00 PM", or each session with its time

// Before this tab existed, Settings kept one start time per weekday. Those become services the first
// time an owner/admin opens this tab, so nothing set up before is lost (only once, and only when the
// church has no services yet).
async function carryOverServiceTimes(repo, cs, services) {
  if (services.length || cs.servicesCarriedOver || !cs.serviceTimes || !Object.values(cs.serviceTimes).some(Boolean)) return false;
  for (const [key, start] of Object.entries(cs.serviceTimes)) {
    const day = DAY_NAMES.find((d) => d.toLowerCase() === key);
    if (day && start) await repo.save('services', { name: day === 'Sunday' ? 'Sunday service' : `${day} service`, day, start, active: true });
  }
  await repo.save('settings', { ...cs, id: 'church', servicesCarriedOver: true });
  return true;
}

export async function servicesView(args) {
  const { repo, user, members, ministries = [], rerender } = args;
  const [servicesRaw, att, settingsList] = await Promise.all([repo.list('services'), repo.list('attendance'), repo.list('settings')]);
  const progs = await repo.list('programmes').catch(() => []);
  if (['owner', 'admin', 'secretary'].includes(user.role)) {
    if (await rollYearlyProgrammes(repo, progs, servicesRaw).catch(() => false)) return servicesView(args);
  }
  const progImage = (sp) => (sp.programmeId && progs.find((x) => x.id === sp.programmeId)?.image) || null;
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const canManage = ['owner', 'admin', 'secretary'].includes(user.role);
  if (['owner', 'admin'].includes(user.role) && await carryOverServiceTimes(repo, cs, servicesRaw)) { rerender(); return h('div'); }
  const specials = servicesRaw.filter((s) => s.kind === 'special').sort((a, b) => (b.from ?? '').localeCompare(a.from ?? ''));
  const services = servicesRaw.filter((s) => s.kind !== 'special').sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) || (a.start ?? '99').localeCompare(b.start ?? '99') || (a.name ?? '').localeCompare(b.name ?? ''));
  const grace = cs.lateGraceMinutes ?? 30;
  const todayName = dayNameFor(today());
  const roster = members.filter((m) => m.status !== 'inactive' && m.status !== 'deceased').sort(byName);
  // Registers saved from here (or by the clock-in device) carry the service's id; older ones are matched by name, on its own weekday.
  const recordsOf = (s) => att.filter((r) => !r.ministryId && (r.serviceId === s.id || (s.kind !== 'special' && !r.serviceId && r.service === s.name && dayNameFor(r.date) === s.day))).sort((a, b) => b.date.localeCompare(a.date));
  const todayIso = today();
  const fmtShort = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const dateRange = (sp) => `${fmtShort(sp.from)} – ${fmtShort(sp.to)} ${sp.to.slice(0, 4)}`;
  const daysLabel = (sp) => (sp.days?.length && sp.days.length < 7 ? [...DAY_NAMES.slice(1), DAY_NAMES[0]].filter((d) => sp.days.includes(d)).map((d) => d.slice(0, 3)).join(', ') : 'Every day'); // Monday first
  const whenLabel = (sp) => {
    if (sp.active === false) return 'Cancelled';
    if (todayIso >= sp.from && todayIso <= sp.to) return sp.from === sp.to ? 'Today' : 'On now'; // a one-day programme is "Today"
    if (todayIso < sp.from) { const n = Math.round((new Date(`${sp.from}T00:00:00`) - new Date(`${todayIso}T00:00:00`)) / 86_400_000); return n === 1 ? 'Starts tomorrow' : `Starts in ${n} days`; }
    return 'Finished';
  };
  const onNow = specials.find((sp) => isSpecialWeek(sp) && todayIso >= sp.from && todayIso <= sp.to);
  const lateBy = (s) => { // "6:30 PM": a first scan after this is Late
    if (!s.start) return null;
    const [hh, mm] = s.start.split(':').map(Number), t = hh * 60 + mm + grace;
    return fmtTime(`${two(Math.floor(t / 60) % 24)}:${two(t % 60)}`);
  };

  // ---- add / edit ----
  const editForm = (s = {}) => {
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const rec = { ...s, name: val(f, 'name'), day: val(f, 'day'), start: val(f, 'start') || undefined, end: val(f, 'end') || undefined,
        place: val(f, 'place') || undefined, leader: val(f, 'leader') || undefined, description: val(f, 'description') || undefined, active: f.elements.active.checked };
      if (badTimeRange(rec.start, rec.end)) return toast(`It ends at ${fmtTime(rec.end)}, which is not after it starts (${fmtTime(rec.start)}). Check AM / PM.`, 'err');
      try { const id = await repo.save('services', rec); dlg.close(); toast(s.id ? 'Service updated' : `${rec.name} added`); if (!s.id) openServiceId = null; else openServiceId = id; rerender(); }
      catch (ex) { toast(ex.message, 'err'); }
    } },
      h('div', { class: 'row' },
        field('Name *', h('input', { name: 'name', required: true, value: s.name ?? '', placeholder: 'e.g. Tuesday Bible studies', autocomplete: 'off' })),
        field('Held every', h('select', { name: 'day' }, opts(DAY_NAMES, s.day ?? 'Sunday'))),
        field('Starts', timePicker('start', s.start), `Clock-in: arriving more than ${grace} minutes after this is late.`),
        field('Ends', timePicker('end', s.end)),
        field('Place', h('input', { name: 'place', value: s.place ?? '', placeholder: 'e.g. Main auditorium' })),
        field('Led by', h('input', { name: 'leader', value: s.leader ?? '', placeholder: 'e.g. Pastor Kwame' }))),
      field('About this service', h('textarea', { name: 'description', rows: 2, placeholder: 'What happens, who it is for…' }, s.description ?? '')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: s.active !== false }), ' Still held every week (untick to pause it without losing its attendance)'),
      h('p', { class: 'actions' },
        s.id && h('button', { type: 'button', class: 'btn danger', onclick: async () => {
          if (!(await confirmDialog(`Delete "${s.name}"? Attendance already taken for it is kept.`, 'Delete'))) return;
          await repo.remove('services', s.id); dlg.close(); openServiceId = null; toast(`${s.name} deleted`); rerender();
        } }, icon('trash', { size: 14 }), 'Delete'),
        h('button', { class: 'btn' }, s.id ? 'Save changes' : 'Add service')));
    const dlg = modal(s.id ? `Edit ${s.name}` : 'Add a weekly service', f, { wide: true });
    f.elements.name.focus();
  };

  // ---- take / edit a register for one service ----
  const takeForm = (s, rec = {}, session = null) => {
    const regName = s.kind === 'special' ? sessionServiceName(s, session) : s.name; // "Easter Convention · Morning session"
    const checklist = attendanceChecklist(roster, rec);
    const counter = h('span', { class: 'hint' });
    const recount = () => { const c = checklist.counts(); counter.textContent = `${c.present} present · ${c.late} late · ${c.excused} excused`; };
    checklist.onChange(recount);
    const isSp = s.kind === 'special';
    const dateIn = h('input', { name: 'date', type: 'date', value: rec.date ?? (isSp ? (todayIso >= s.from && todayIso <= s.to ? todayIso : s.from) : lastOccurrence(s.day)), required: true });
    const dayWarn = h('div', { class: 'hint warn-text' });
    const checkDay = () => {
      const d = dateIn.value;
      dayWarn.textContent = !d ? '' : isSp ? (specialDates(s).includes(d) ? '' : `${s.name} has no session on that date.`)
        : dayNameFor(d) !== s.day ? `That date is a ${dayNameFor(d)} — ${s.name} is held on ${s.day}s.` : '';
    };
    dateIn.addEventListener('change', checkDay); checkDay();
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const date = val(f, 'date');
      // One register per service per day: taking it again for the same date updates that one.
      const existing = rec.id ? rec : recordsOf(s).find((r) => r.date === date && (s.kind !== 'special' || r.service === regName));
      const { presentIds, lateIds, excusedIds } = checklist.result();
      await repo.save('attendance', { ...existing, date, service: existing?.service ?? regName, serviceId: s.id, ...(session?.key && { sessionKey: session.key }), ministryId: undefined, presentIds, lateIds, excusedIds, extra: Number(val(f, 'extra')) || 0 });
      dlg.close(); toast('Attendance saved'); rerender();
    } },
      h('div', { class: 'row' }, field('Date', dateIn, dayWarn),
        field('Extra headcount', h('input', { name: 'extra', type: 'number', min: 0, value: rec.extra ?? 0 }), 'Visitors or children not on the register')),
      h('div', { class: 'filters' }, h('input', { type: 'search', placeholder: 'Find a member…', oninput: (e) => checklist.filter(e.target.value) }),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.markAllShown }, 'Mark all shown'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.clear }, 'Clear'), counter),
      roster.length ? checklist.el : empty('Add members first to tick them present — or just enter a headcount.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, rec.id ? 'Save changes' : 'Save attendance')));
    const dlg = modal(`${rec.service ?? regName} — ${rec.id ? 'edit attendance' : 'take attendance'}`, f, { wide: true }); recount();
  };

  // ---- special weeks: add / edit ----
  const specialForm = (sp = { kind: 'special' }) => {
    const dayBoxes = DAY_NAMES.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'days', value: d, checked: !sp.days?.length || sp.days.includes(d) }), ' ', d.slice(0, 3)));
    // Its times: one gathering, or a morning and an evening session (each with its own days).
    const heldDays = () => {
      const ticked = [...dayBoxes].map((l) => l.querySelector('input')).filter((x) => x.checked).map((x) => x.value);
      const from = f?.elements.from.value, to = f?.elements.to.value;
      if (!from || !to || to < from) return ticked;
      const inRange = new Set(); for (let d = new Date(`${from}T00:00:00`); dateKey(d) <= to && inRange.size < 7; d.setDate(d.getDate() + 1)) inRange.add(DAY_NAMES[d.getDay()]);
      return DAY_NAMES.filter((d) => inRange.has(d) && ticked.includes(d));
    };
    let f = null;
    const times = sessionsEditor({ start: sp.start, end: sp.end, sessions: sp.sessions, dayChoices: (sp.days?.length ? sp.days : DAY_NAMES), graceMinutes: grace });
    f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const from = val(f, 'from'), to = val(f, 'to');
      if (to < from) return toast('The last day must be on or after the first day.', 'err');
      if ((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86_400_000 > 60) return toast('A special week can run for at most two months.', 'err');
      const days = [...f.querySelectorAll('input[name=days]:checked')].map((x) => x.value);
      if (!days.length) return toast('Tick at least one day.', 'err');
      const t = times.read();
      if (t.error) return toast(t.error, 'err');
      const rec = { ...sp, kind: 'special', name: val(f, 'name'), from, to, days: days.length === 7 ? undefined : days,
        start: t.start, end: t.end, sessions: t.sessions, place: val(f, 'place') || undefined, leader: val(f, 'leader') || undefined,
        description: val(f, 'description') || undefined, active: f.elements.active.checked };
      try { const id = await repo.save('services', rec); dlg.close(); toast(sp.id ? 'Special week updated' : `${rec.name} added`); openServiceId = id; window.scrollTo(0, 0); rerender(); }
      catch (ex) { toast(ex.message, 'err'); }
    } },
      sp.programmeId && h('p', { class: 'hint prog-made' }, 'Made from a programme: its name, dates and times are set from Programmes, and saving the programme puts them back.'),
      h('p', { class: 'hint' }, 'A revival, convention or crusade that runs on set dates. While it is on, it takes the place of the usual services: clock-in scans on those days count for it, and its start time decides who is late.'),
      h('div', { class: 'row' },
        field('Name *', h('input', { name: 'name', required: true, value: sp.name ?? '', placeholder: 'e.g. Revival Week 2027', autocomplete: 'off' })),
        field('First day *', h('input', { name: 'from', type: 'date', required: true, value: sp.from ?? todayIso })),
        field('Last day *', h('input', { name: 'to', type: 'date', required: true, value: sp.to ?? '' })),
        field('Place', h('input', { name: 'place', value: sp.place ?? '', placeholder: 'e.g. Church auditorium' })),
        field('Speaker / led by', h('input', { name: 'leader', value: sp.leader ?? '', placeholder: 'e.g. Rev. Dr. Asante' }))),
      field('Held on', h('div', { class: 'day-checks' }, dayBoxes), 'Untick days with no session (e.g. a revival on weekday evenings only).'),
      field('Times', times.el),
      field('About it', h('textarea', { name: 'description', rows: 2, placeholder: 'Theme, guest speakers…' }, sp.description ?? '')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: sp.active !== false }), ' Going ahead (untick if it is cancelled: the usual services then carry on)'),
      h('p', { class: 'actions' },
        sp.id && h('button', { type: 'button', class: 'btn danger', onclick: async () => {
          if (!(await confirmDialog(`Delete "${sp.name}"? Attendance already taken for it is kept.`, 'Delete'))) return;
          await repo.remove('services', sp.id);
          // Deleting it here also stops its programme taking attendance, so opening Programmes won't bring it back.
          if (sp.programmeId) { const pr = (await repo.list('programmes')).find((x) => x.id === sp.programmeId); if (pr) await repo.save('programmes', { ...pr, takeAttendance: false, serviceId: undefined }); }
          dlg.close(); openServiceId = null; toast(`${sp.name} deleted`); rerender();
        } }, icon('trash', { size: 14 }), 'Delete'),
        h('button', { class: 'btn' }, sp.id ? 'Save changes' : 'Add special week')));
    const dlg = modal(sp.id ? `Edit ${sp.name}` : 'Add a special week', f, { wide: true });
    const redays = () => times.setDayChoices(heldDays());
    dayBoxes.forEach((l) => l.querySelector('input').addEventListener('change', redays)); f.elements.from.addEventListener('change', redays); f.elements.to.addEventListener('change', redays); redays();
    f.elements.name.focus();
  };

  // ---- upload attendance from a spreadsheet or the clock-in device's file ----
  // A clock-in file brings its own dates and times: every day in it goes under whatever was held that day
  // (this service, a special week, each session...), so a whole month's file can be uploaded here. A
  // plain list of names or clock-in IDs goes on this service (or the chosen session) for the date picked.
  const uploadForm = (s) => {
    const isSp = s.kind === 'special';
    const dateIn = h('input', { type: 'date', value: isSp ? (todayIso >= s.from && todayIso <= s.to ? todayIso : s.from) : lastOccurrence(s.day), max: todayIso });
    const sessions = isSp && s.sessions?.length ? s.sessions : [];
    const sessionSel = sessions.length ? h('select', {}, sessions.map((x, i) => h('option', { value: i }, x.name))) : null;
    const file = h('input', { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', style: 'display:none', onchange: async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      let rows;
      try { rows = await readAttendanceFile(f); }
      catch (ex) { return toast(`Could not read “${f.name}”: ${ex.message} Save it from Excel as .xlsx or CSV and try again.`, 'err'); }
      const session = sessionSel ? sessions[Number(sessionSel.value)] : null;
      const target = { service: isSp ? sessionServiceName(s, session) : s.name, serviceId: s.id, ...(session?.key && { sessionKey: session.key }) };
      const r = await importAttendanceRows(rows, { repo, members, ministries, services: servicesRaw, cs, recs: [...att], date: dateIn.value || todayIso, target });
      toast(r.message, r.ok ? 'ok' : 'err');
      if (r.ok) { dlg.close(); rerender(); }
    } });
    const dlg = modal(`Upload attendance — ${s.name}`, h('div', {},
      h('p', {}, h('b', {}, 'Clock-in device file: '), 'upload it as it is, for any number of days (a whole month is fine). Every day in it is filed under what the church held that day, this service or another one, with lateness from its start time.'),
      h('p', {}, h('b', {}, 'A list of who came: '), `one column of names or clock-in IDs. It goes on ${isSp ? 'this programme' : 'this service'} for the date below.`),
      h('div', { class: 'row' }, field('Date (for a list)', dateIn), sessionSel && field('Session (for a list)', sessionSel)),
      h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, icon('upload', { size: 15 }), 'Choose the file'), file)));
  };

  // ---- a special week's own page: one row per session day ----
  const specialPage = (sp) => {
    const recs = recordsOf(sp);
    // One row per session per day (a day with a morning and an evening session has two).
    const slots = specialDates(sp).flatMap((d) => sessionsOn(d, sp).map((x) => ({ date: d, session: x, name: sessionServiceName(sp, x) })));
    const recOf = (slot) => recs.find((r) => r.date === slot.date && (r.service === slot.name || (!sp.sessions?.length && !r.sessionKey)));
    const heldSlots = slots.filter((x) => recOf(x));
    const total = heldSlots.reduce((n, x) => n + attendanceCount(recOf(x)), 0);
    const bestSlot = heldSlots.reduce((b, x) => (!b || attendanceCount(recOf(x)) > attendanceCount(recOf(b)) ? x : b), null);
    const dates = slots, held = heldSlots, byDate = { get: (x) => recOf(x) }, best = bestSlot;
    const late = lateBy(sp);
    const hero = h('div', { class: 'profile-hero ministry-page-hero special-hero' },
      // A programme's own logo or flyer, when it has one, in place of the trophy.
      h('div', { class: `profile-photo ministry-hero-logo ${progImage(sp) ? 'has-image' : ''}` }, progImage(sp) ? h('img', { src: progImage(sp), alt: '' }) : icon('trophy', { size: 34 })),
      h('div', { class: 'profile-who' },
        h('h2', {}, sp.name),
        h('div', { class: 'profile-sub' }, [dateRange(sp), daysLabel(sp), timeRange(sp), sp.place, sp.leader && `Speaker: ${sp.leader}`].filter(Boolean).join(' · ')),
        h('div', { class: 'profile-tags' }, h('span', { class: 'profile-tag' }, whenLabel(sp)))),
      h('div', { class: 'profile-stats' }, [
        [`${held.length} of ${dates.length}`, 'Sessions held'],
        [String(total), 'Total attendance'],
        [held.length ? String(Math.round(total / held.length)) : '—', 'Average per session'],
        [best ? `${attendanceCount(byDate.get(best))}` : '—', best ? `Best: ${fmtShort(best.date)}${best.session.name ? ` ${best.session.name.replace(/ session$/i, '')}` : ''}` : 'Best session'],
      ].map(([v, l]) => h('div', { class: 'profile-stat' }, h('b', {}, v), h('span', {}, l)))),
      canManage && h('div', { class: 'profile-actions' }, h('button', { class: 'btn hero-btn', onclick: () => specialForm(sp) }, icon('edit', { size: 14 }), 'Edit')));
    const sessions = h('table', {}, h('thead', {}, h('tr', {}, ['Day', ...(sp.sessions?.length ? ['Session'] : []), 'Present', 'Late', 'Total', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, slots.map((x) => {
        const d = x.date, r = recOf(x), future = d > todayIso;
        return h('tr', { class: d === todayIso ? 'today-row' : '' },
          h('td', {}, h('b', {}, fmtShort(d)), d === todayIso && h('span', { class: 'pill' }, 'Today')),
          sp.sessions?.length > 0 && h('td', {}, x.session.name, h('span', { class: 'hint' }, ` · ${fmtTime(x.session.start)}`)),
          h('td', {}, r ? r.presentIds?.length ?? 0 : '—'), h('td', {}, r ? r.lateIds?.length ?? 0 : '—'), h('td', {}, r ? h('b', {}, attendanceCount(r)) : '—'),
          h('td', { class: 'num' }, future ? h('span', { class: 'hint' }, 'Coming') : h('button', { type: 'button', class: 'btn ghost sm', onclick: () => takeForm(sp, r ?? { date: d }, x.session) }, r ? 'Open' : 'Take attendance')));
      })));
    return h('div', { class: 'ministry-page' },
      h('div', { class: 'bar' }, h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { openServiceId = null; rerender(); } }, icon('chevronLeft', { size: 15 }), 'All services')),
      hero,
      sp.description && h('p', { class: 'ministry-desc' }, sp.description),
      h('div', { class: 'ministry-page-grid' },
        h('div', { class: 'ministry-main' }, h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h4', {}, 'Sessions'),
          canManage && h('button', { class: 'btn ghost sm', onclick: () => uploadForm(sp) }, icon('upload', { size: 13 }), 'Upload attendance')), sessions)),
        h('div', { class: 'card ministry-roster' }, h('h4', {}, 'Clock-in device'),
          sp.active === false ? h('p', { class: 'hint' }, 'Cancelled: the usual services carry on as normal.')
            : h('div', {},
              h('p', {}, `From ${fmtShort(sp.from)} to ${fmtShort(sp.to)}, scans ${sp.days?.length ? `on ${daysLabel(sp)}` : 'every day'} count for ${sp.name} instead of the usual services and meetings.`),
              sp.sessions?.length ? h('div', {}, h('p', {}, 'Each scan counts for the session it falls in:'), h('ul', { class: 'session-late' }, sp.sessions.map((x) => h('li', {}, h('b', {}, x.name), ` ${fmtTime(x.start)}${x.days?.length ? ` (${x.days.map((y) => y.slice(0, 3)).join(', ')})` : ''}: late after `, h('b', {}, lateBy(x)), '.'))))
              : late ? h('p', {}, 'First scan after ', h('b', {}, late), ` (start ${fmtTime(sp.start)} + ${grace} min grace) is `, h('b', {}, 'late'), '.')
                : h('p', { class: 'hint' }, 'No start time set, so nobody is marked late. Press Edit to add one.')))));
  };

  // ---- one service's own page ----
  const servicePage = (s) => {
    const recs = recordsOf(s);
    const year = today().slice(0, 4);
    const thisYear = recs.filter((r) => r.date.startsWith(year));
    const last4 = recs.slice(0, 4);
    const avg = last4.length ? Math.round(last4.reduce((n, r) => n + attendanceCount(r), 0) / last4.length) : null;
    const lateThisYear = thisYear.reduce((n, r) => n + (r.lateIds?.length ?? 0), 0);
    const late = lateBy(s);
    const hero = h('div', { class: 'profile-hero ministry-page-hero' },
      h('div', { class: 'profile-photo ministry-hero-logo' }, icon('clock', { size: 34 })),
      h('div', { class: 'profile-who' },
        h('h2', {}, s.name),
        h('div', { class: 'profile-sub' }, [`Every ${s.day}`, timeRange(s), s.place, s.leader && `Led by ${s.leader}`].filter(Boolean).join(' · ')),
        h('div', { class: 'profile-tags' },
          s.active === false ? h('span', { class: 'profile-tag' }, 'Paused') : s.day === todayName && h('span', { class: 'profile-tag' }, 'Today'),
          recs[0] ? h('span', { class: 'profile-tag soft' }, `Last held ${fmtDate(recs[0].date)}`) : h('span', { class: 'profile-tag soft' }, 'No attendance taken yet'))),
      h('div', { class: 'profile-stats' }, [
        [recs[0] ? String(attendanceCount(recs[0])) : '—', 'Last attendance'],
        [avg == null ? '—' : String(avg), 'Average (last 4)'],
        [String(thisYear.length), `Held in ${year}`],
        [String(lateThisYear), `Late arrivals in ${year}`],
      ].map(([v, l]) => h('div', { class: 'profile-stat' }, h('b', {}, v), h('span', {}, l)))),
      canManage && h('div', { class: 'profile-actions' }, h('button', { class: 'btn hero-btn', onclick: () => editForm(s) }, icon('edit', { size: 14 }), 'Edit')));
    const history = recs.length
      ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Present', 'Late', 'Excused', 'Total'].map((t) => h('th', {}, t)))),
        h('tbody', {}, recs.map((r) => h('tr', { class: 'click', title: 'Open this register', onclick: () => takeForm(s, r) },
          h('td', {}, fmtDate(r.date)), h('td', {}, r.presentIds?.length ?? 0), h('td', {}, r.lateIds?.length ?? 0), h('td', {}, r.excusedIds?.length ?? 0), h('td', {}, h('b', {}, attendanceCount(r)))))))
      : empty('No attendance taken for this service yet. Use “Take attendance”, or let the clock-in device fill it in.');
    return h('div', { class: 'ministry-page' },
      h('div', { class: 'bar' }, h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { openServiceId = null; rerender(); } }, icon('chevronLeft', { size: 15 }), 'All services')),
      hero,
      s.description && h('p', { class: 'ministry-desc' }, s.description),
      h('div', { class: 'ministry-page-grid' },
        h('div', { class: 'ministry-main' },
          h('div', { class: 'card' },
            h('div', { class: 'bar' }, h('h4', {}, 'Attendance'), h('div', { class: 'actions' },
              canManage && h('button', { class: 'btn ghost sm', onclick: () => uploadForm(s) }, icon('upload', { size: 13 }), 'Upload attendance'),
              h('button', { class: 'btn ghost sm', onclick: () => takeForm(s) }, icon('attendance', { size: 13 }), 'Take attendance'))),
            history)),
        h('div', { class: 'card ministry-roster' }, h('h4', {}, 'Clock-in device'),
          s.active === false
            ? h('p', { class: 'hint' }, 'Paused: scans on this day are not counted for it.')
            : h('div', {},
              h('p', {}, `Scans on ${s.day}s are counted for ${s.name}.`),
              late ? h('p', {}, 'First scan after ', h('b', {}, late), ` (start ${fmtTime(s.start)} + ${grace} min grace) is `, h('b', {}, 'late'), '.')
                : h('p', { class: 'hint' }, 'No start time set, so nobody is marked late. Press Edit to add one.'),
              services.filter((x) => isActiveService(x) && x.day === s.day).length > 1 && h('p', { class: 'hint' }, `There is more than one service on ${s.day}s; the device counts scans for the earliest one.`)))));
  };

  const current = openServiceId && servicesRaw.find((s) => s.id === openServiceId);
  if (current) return current.kind === 'special' ? specialPage(current) : servicePage(current);
  openServiceId = null;

  // ---- special weeks list: on now and coming first; finished ones folded away ----
  function specialsSection() {
    const coming = specials.filter((sp) => sp.to >= todayIso).sort((a, b) => a.from.localeCompare(b.from));
    const past = specials.filter((sp) => sp.to < todayIso);
    const spCard = (sp) => h('button', { type: 'button', class: `card sp-card ${['On now', 'Today'].includes(whenLabel(sp)) ? 'on' : ''} ${sp.active === false ? 'paused' : ''}`, onclick: () => { openServiceId = sp.id; window.scrollTo(0, 0); rerender(); } },
      h('span', { class: 'sp-when' }, whenLabel(sp)),
      h('b', {}, sp.name),
      h('span', { class: 'svc-time' }, dateRange(sp)),
      h('span', { class: 'hint' }, [daysLabel(sp), timeRange(sp), sp.place].filter(Boolean).join(' · ')));
    if (!specials.length && !canManage) return null;
    return h('div', { class: 'card sp-section' },
      h('div', { class: 'bar' }, h('h4', {}, 'Special weeks'), h('span', { class: 'hint' }, 'Revivals, conventions, crusades'),
        canManage && h('button', { type: 'button', class: 'btn ghost sm', onclick: () => specialForm() }, icon('plus', { size: 13 }), 'Add special week')),
      coming.length ? h('div', { class: 'sp-list' }, coming.map(spCard)) : h('p', { class: 'hint' }, 'None coming up. Add one and, on its dates, it takes the place of the usual services.'),
      past.length > 0 && h('details', { class: 'sp-past' }, h('summary', {}, `Past special weeks (${past.length})`), h('div', { class: 'sp-list' }, past.map(spCard))));
  }

  // ---- the week ----
  const card = (s) => {
    const recs = recordsOf(s);
    return h('button', { type: 'button', class: `card svc-card ${s.active === false ? 'paused' : ''}`, onclick: () => { openServiceId = s.id; window.scrollTo(0, 0); rerender(); } },
      h('b', {}, s.name),
      h('span', { class: 'svc-time' }, timeRange(s) || 'No time set'),
      (s.place || s.leader) && h('span', { class: 'hint' }, [s.place, s.leader].filter(Boolean).join(' · ')),
      h('span', { class: 'hint' }, s.active === false ? 'Paused' : recs[0] ? `Last: ${attendanceCount(recs[0])} on ${fmtDate(recs[0].date)}` : 'No attendance yet'));
  };
  const week = h('div', { class: 'svc-week' }, DAY_NAMES.map((day) => {
    const list = services.filter((s) => s.day === day);
    // This week's date for that day, to show when a special week takes it over.
    const d = new Date(`${todayIso}T00:00:00`); d.setDate(d.getDate() + (DAY_NAMES.indexOf(day) - DAY_NAMES.indexOf(todayName)));
    const over = specialOn(isoOf(d), servicesRaw);
    return h('div', { class: `svc-day ${day === todayName ? 'today' : ''} ${list.length || over ? '' : 'empty'}` },
      h('div', { class: 'svc-day-name' }, h('b', {}, day), day === todayName && h('span', { class: 'pill' }, 'Today')),
      over && h('button', { type: 'button', class: 'svc-over', onclick: () => { openServiceId = over.id; window.scrollTo(0, 0); rerender(); } },
        icon('trophy', { size: 13 }), `This week: ${over.name}${over.start ? ` · ${fmtTime(over.start)}` : ''} takes over`),
      h('div', { class: 'svc-day-list' }, list.map(card),
        canManage && h('button', { type: 'button', class: 'svc-add', title: `Add a ${day} service`, onclick: () => editForm({ day }) }, icon('plus', { size: 14 }), list.length ? '' : `Add a ${day} service`)));
  }));
  const suggestLeft = SUGGESTED.filter(([name, day]) => !services.some((x) => x.day === day && x.name.toLowerCase() === name.toLowerCase()));
  return h('div', {},
    h('div', { class: 'bar' }, h('h2', {}, 'Weekly services'), canManage && h('button', { class: 'btn', onclick: () => editForm() }, icon('plus', { size: 15 }), 'Add service')),
    h('p', { class: 'hint page-intro' }, 'What the church holds every week. Each service\'s start time decides who is late on the clock-in device, and scans on that day are counted for it.'),
    specialsSection(),
    // The usual services stay on offer (minus the ones already added) until the church has a few of its own,
    // so Sunday, Tuesday and Friday can be added one after another.
    canManage && services.length < 4 && suggestLeft.length > 0 && h('div', { class: 'card svc-suggest' }, h('b', {}, services.length ? 'Add more of the usual ones' : 'Start with the usual ones'),
      h('p', { class: 'hint' }, 'Add any of these with one click, then open it to change the time or name.'),
      h('div', { class: 'actions' }, suggestLeft.map(([name, day, start]) => h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => {
        await repo.save('services', { name, day, start, active: true }); toast(`${name} added`); rerender();
      } }, icon('plus', { size: 13 }), `${name} · ${fmtTime(start)}`)))),
    week);
}
