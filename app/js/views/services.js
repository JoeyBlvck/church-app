// Services: the church's weekly services -- Sunday service, Monday meeting, Tuesday Bible studies,
// Friday prayer meeting... Each is { id, name, day, start, end?, place?, leader?, description?, active }
// in the 'services' collection. Besides being the weekly timetable, they drive the clock-in device
// (importers.js attendanceTargetForDay / serviceStartFor): a day's scans are counted for that day's
// service, and its start time plus the grace period decides who is late.
import { h, field, val, opts, today, fmtDate, fmtTime, modal, confirmDialog, toast, empty, attendanceCount, attendanceChecklist, byName } from '../ui.js';
import { icon } from '../icons.js';
import { DAY_NAMES, dayNameFor, isActiveService } from '../importers.js';

// The service open as its own page (null = the week's list). Home's "Today" strip opens one.
let openServiceId = null;
export const openServicePage = (id) => { openServiceId = id; };
export const closeServicePage = () => { openServiceId = null; };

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
const timeRange = (s) => [s.start && fmtTime(s.start), s.end && fmtTime(s.end)].filter(Boolean).join(' – ');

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

export async function servicesView({ repo, user, members, rerender }) {
  const [servicesRaw, att, settingsList] = await Promise.all([repo.list('services'), repo.list('attendance'), repo.list('settings')]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const canManage = ['owner', 'admin', 'secretary'].includes(user.role);
  if (['owner', 'admin'].includes(user.role) && await carryOverServiceTimes(repo, cs, servicesRaw)) { rerender(); return h('div'); }
  const services = servicesRaw.slice().sort((a, b) => DAY_NAMES.indexOf(a.day) - DAY_NAMES.indexOf(b.day) || (a.start ?? '99').localeCompare(b.start ?? '99') || (a.name ?? '').localeCompare(b.name ?? ''));
  const grace = cs.lateGraceMinutes ?? 30;
  const todayName = dayNameFor(today());
  const roster = members.filter((m) => m.status !== 'inactive' && m.status !== 'deceased').sort(byName);
  // Registers saved from here (or by the clock-in device) carry the service's id; older ones are matched by name, on its own weekday.
  const recordsOf = (s) => att.filter((r) => !r.ministryId && (r.serviceId === s.id || (!r.serviceId && r.service === s.name && dayNameFor(r.date) === s.day))).sort((a, b) => b.date.localeCompare(a.date));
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
      if (rec.start && rec.end && rec.end <= rec.start) return toast('The end time must be after the start time.', 'err');
      try { const id = await repo.save('services', rec); dlg.close(); toast(s.id ? 'Service updated' : `${rec.name} added`); if (!s.id) openServiceId = null; else openServiceId = id; rerender(); }
      catch (ex) { toast(ex.message, 'err'); }
    } },
      h('div', { class: 'row' },
        field('Name *', h('input', { name: 'name', required: true, value: s.name ?? '', placeholder: 'e.g. Tuesday Bible studies', autocomplete: 'off' })),
        field('Held every', h('select', { name: 'day' }, opts(DAY_NAMES, s.day ?? 'Sunday'))),
        field('Starts', h('input', { name: 'start', type: 'time', value: s.start ?? '' }), `Clock-in: arriving more than ${grace} minutes after this is late.`),
        field('Ends', h('input', { name: 'end', type: 'time', value: s.end ?? '' })),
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
  const takeForm = (s, rec = {}) => {
    const checklist = attendanceChecklist(roster, rec);
    const counter = h('span', { class: 'hint' });
    const recount = () => { const c = checklist.counts(); counter.textContent = `${c.present} present · ${c.late} late · ${c.excused} excused`; };
    checklist.onChange(recount);
    const dateIn = h('input', { name: 'date', type: 'date', value: rec.date ?? lastOccurrence(s.day), required: true });
    const dayWarn = h('div', { class: 'hint warn-text' });
    const checkDay = () => { dayWarn.textContent = dateIn.value && dayNameFor(dateIn.value) !== s.day ? `That date is a ${dayNameFor(dateIn.value)} — ${s.name} is held on ${s.day}s.` : ''; };
    dateIn.addEventListener('change', checkDay); checkDay();
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const date = val(f, 'date');
      // One register per service per day: taking it again for the same date updates that one.
      const existing = rec.id ? rec : recordsOf(s).find((r) => r.date === date);
      const { presentIds, lateIds, excusedIds } = checklist.result();
      await repo.save('attendance', { ...existing, date, service: s.name, serviceId: s.id, ministryId: undefined, presentIds, lateIds, excusedIds, extra: Number(val(f, 'extra')) || 0 });
      dlg.close(); toast('Attendance saved'); rerender();
    } },
      h('div', { class: 'row' }, field('Date', dateIn, dayWarn),
        field('Extra headcount', h('input', { name: 'extra', type: 'number', min: 0, value: rec.extra ?? 0 }), 'Visitors or children not on the register')),
      h('div', { class: 'filters' }, h('input', { type: 'search', placeholder: 'Find a member…', oninput: (e) => checklist.filter(e.target.value) }),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.markAllShown }, 'Mark all shown'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.clear }, 'Clear'), counter),
      roster.length ? checklist.el : empty('Add members first to tick them present — or just enter a headcount.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, rec.id ? 'Save changes' : 'Save attendance')));
    const dlg = modal(`${s.name} — ${rec.id ? 'edit attendance' : 'take attendance'}`, f, { wide: true }); recount();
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
            h('div', { class: 'bar' }, h('h4', {}, 'Attendance'), h('button', { class: 'btn ghost sm', onclick: () => takeForm(s) }, icon('attendance', { size: 13 }), 'Take attendance')),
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

  const current = openServiceId && services.find((s) => s.id === openServiceId);
  if (current) return servicePage(current);
  openServiceId = null;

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
    return h('div', { class: `svc-day ${day === todayName ? 'today' : ''} ${list.length ? '' : 'empty'}` },
      h('div', { class: 'svc-day-name' }, h('b', {}, day), day === todayName && h('span', { class: 'pill' }, 'Today')),
      h('div', { class: 'svc-day-list' }, list.map(card),
        canManage && h('button', { type: 'button', class: 'svc-add', title: `Add a ${day} service`, onclick: () => editForm({ day }) }, icon('plus', { size: 14 }), list.length ? '' : `Add a ${day} service`)));
  }));
  return h('div', {},
    h('div', { class: 'bar' }, h('h2', {}, 'Weekly services'), canManage && h('button', { class: 'btn', onclick: () => editForm() }, icon('plus', { size: 15 }), 'Add service')),
    h('p', { class: 'hint page-intro' }, 'What the church holds every week. Each service\'s start time decides who is late on the clock-in device, and scans on that day are counted for it.'),
    !services.length && canManage && h('div', { class: 'card svc-suggest' }, h('b', {}, 'Start with the usual ones'),
      h('p', { class: 'hint' }, 'Add any of these with one click, then open it to change the time or name.'),
      h('div', { class: 'actions' }, SUGGESTED.map(([name, day, start]) => h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => {
        await repo.save('services', { name, day, start, active: true }); toast(`${name} added`); rerender();
      } }, icon('plus', { size: 13 }), `${name} · ${fmtTime(start)}`)))),
    week);
}
