// Reports, in sections (also listed under Reports in the side menu):
//   At a glance   -- membership, men/women/children, members per ministry, attendance by month
//   Finance       -- income, expenses and net for today / a week / a month / a year / any dates, by type,
//                    method and day; By member: everyone's giving for the period, click a name for theirs
//   Attendance    -- registers for a day / month / year, by service; By member: present, late, excused,
//                    absent and rate for everyone, click a name for their full attendance
//   Printables    -- birthday list, sign-in sheet, member ID cards
// Every report prints (or saves as PDF) with the church's letterhead; the controls are left off paper.
import { h, field, opts, byName, sum, money, today, fmtDate, download, toCsv, empty, attendanceCount, monthKey, signedAmount, pdfHeader, segmentDonut, genderSplit, printPage, avatar, nice, ministryChoices, namer } from '../ui.js';
import { icon } from '../icons.js';
import { typesFor } from './finance.js';
import { STATUSES } from './members.js';
import { DAY_NAMES } from '../importers.js';
import { printablesCard } from './printables.js';

// Which section is open, and each report's choices -- kept while the app redraws.
let section = null, lastUserId = null;
const fin = { period: 'month', anchor: null, from: null, to: null, view: 'summary', memberId: null, q: '' };
const att = { period: 'month', anchor: null, from: null, to: null, view: 'summary', memberId: null, q: '', scope: '', sort: 'name' };

export function reportSectionsFor(user) {
  const canFinance = ['owner', 'admin', 'treasurer'].includes(user.role), people = user.role !== 'treasurer';
  return [
    people && { key: 'overview', label: 'At a glance' },
    canFinance && { key: 'finance', label: 'Finance reports' },
    people && { key: 'attendance', label: 'Attendance reports' },
    people && { key: 'printables', label: 'Printables & ID cards' },
  ].filter(Boolean);
}
let sectionPicked = false; // set by the side menu just before the page opens: a fresh sign-in must not undo it
export const setReportsSection = (k) => { section = k; sectionPicked = true; };
export const currentReportsSection = () => section;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const dt = (iso) => new Date(`${iso}T00:00:00`);
const shortDate = (iso) => dt(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const longDate = (iso) => dt(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

// The dates a period covers, from a day inside it. Weeks run Sunday to Saturday.
function rangeOf(s) {
  const a = dt(s.anchor);
  if (s.period === 'day') return { from: s.anchor, to: s.anchor, label: longDate(s.anchor) };
  if (s.period === 'week') {
    const start = new Date(a); start.setDate(a.getDate() - a.getDay());
    const end = new Date(start); end.setDate(start.getDate() + 6);
    return { from: isoOf(start), to: isoOf(end), label: `Week of ${shortDate(isoOf(start))} – ${shortDate(isoOf(end))} ${end.getFullYear()}` };
  }
  if (s.period === 'month') {
    const end = new Date(a.getFullYear(), a.getMonth() + 1, 0);
    return { from: `${s.anchor.slice(0, 7)}-01`, to: isoOf(end), label: `${MONTHS[a.getMonth()]} ${a.getFullYear()}` };
  }
  if (s.period === 'year') return { from: `${s.anchor.slice(0, 4)}-01-01`, to: `${s.anchor.slice(0, 4)}-12-31`, label: `The year ${s.anchor.slice(0, 4)}` };
  const from = s.from ?? today(), to = s.to && s.to >= from ? s.to : from;
  return { from, to, label: from === to ? longDate(from) : `${fmtDate(from)} – ${fmtDate(to)}` };
}
// One step back or forward (the arrows beside the period).
function shift(s, dir) {
  const a = dt(s.anchor);
  if (s.period === 'day') a.setDate(a.getDate() + dir);
  else if (s.period === 'week') a.setDate(a.getDate() + 7 * dir);
  else if (s.period === 'month') { a.setDate(1); a.setMonth(a.getMonth() + dir); }
  else if (s.period === 'year') a.setFullYear(a.getFullYear() + dir);
  s.anchor = isoOf(a);
}

export async function reportsView({ repo, user, ministries, members, go, tabs = [] }) {
  const canFinance = ['owner', 'admin', 'treasurer'].includes(user.role);
  const [tx, recs, churchName, settingsList] = await Promise.all([canFinance ? repo.list('transactions') : [], user.role === 'treasurer' ? [] : repo.list('attendance'),
    repo.churchName(), repo.list('settings')]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  // A different login starts from the beginning (the choices above belong to whoever set them).
  if (lastUserId !== user.id) { lastUserId = user.id; if (!sectionPicked) section = null; Object.assign(fin, { period: 'month', anchor: null, view: 'summary', memberId: null, q: '' }); Object.assign(att, { period: 'month', anchor: null, view: 'summary', memberId: null, q: '', scope: '', sort: 'name' }); }
  sectionPicked = false;
  const sections = reportSectionsFor(user);
  if (!sections.some((s) => s.key === section)) section = sections[0]?.key ?? 'overview';
  fin.anchor ??= today(); att.anchor ??= today();
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const nameOf = namer(members); // two people with one name are told apart
  const memById = Object.fromEntries(members.map((m) => [m.id, m]));
  const people = members.filter((m) => m.status !== 'inactive' && m.status !== 'deceased').sort(byName);
  const root = h('div', { class: 'reports' });
  const redraw = () => root.replaceChildren(...page());

  // ---- shared: period picker ----
  const periodBar = (s, { custom = true } = {}) => {
    const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year'], ...(custom ? [['custom', 'Pick dates']] : [])];
    const a = dt(s.anchor);
    const yearSel = () => h('select', { 'aria-label': 'Year', onchange: (e) => { s.anchor = `${e.target.value}${s.anchor.slice(4)}`; redraw(); } },
      opts([...Array(8)].map((_, i) => String(Number(today().slice(0, 4)) - i)), s.anchor.slice(0, 4)));
    const control = s.period === 'day' || s.period === 'week'
      ? h('input', { type: 'date', value: s.anchor, 'aria-label': 'Date', onchange: (e) => { if (e.target.value) { s.anchor = e.target.value; redraw(); } } })
      : s.period === 'month'
        ? h('div', { class: 'period-pair' }, h('select', { 'aria-label': 'Month', onchange: (e) => { s.anchor = `${s.anchor.slice(0, 4)}-${two(Number(e.target.value) + 1)}-01`; redraw(); } },
          MONTHS.map((n, i) => h('option', { value: String(i), selected: i === a.getMonth() }, n))), yearSel())
        : s.period === 'year' ? yearSel()
          : h('div', { class: 'period-pair' },
            h('input', { type: 'date', value: s.from ?? today(), 'aria-label': 'From', onchange: (e) => { s.from = e.target.value; redraw(); } }),
            h('input', { type: 'date', value: s.to ?? today(), 'aria-label': 'To', onchange: (e) => { s.to = e.target.value; redraw(); } }));
    return h('div', { class: 'period-bar noprint' },
      h('div', { class: 'seg' }, PERIODS.map(([k, l]) => h('button', { type: 'button', class: s.period === k ? 'on' : '', onclick: () => { s.period = k; if (k === 'custom') { s.from ??= rangeOf({ ...s, period: 'month' }).from; s.to ??= today(); } redraw(); } }, l))),
      h('div', { class: 'period-control' },
        s.period !== 'custom' && h('button', { type: 'button', class: 'icon-btn', title: 'Earlier', 'aria-label': 'Earlier', onclick: () => { shift(s, -1); redraw(); } }, icon('chevronLeft', { size: 16 })),
        control,
        s.period !== 'custom' && h('button', { type: 'button', class: 'icon-btn', title: 'Later', 'aria-label': 'Later', onclick: () => { shift(s, 1); redraw(); } }, h('span', { style: 'display:flex;transform:rotate(180deg)' }, icon('chevronLeft', { size: 16 }))),
        s.period !== 'custom' && h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { s.anchor = today(); redraw(); } }, s.period === 'day' ? 'Today' : `This ${s.period}`)));
  };
  const viewTabs = (s, items) => h('div', { class: 'tabs noprint' }, items.map(([k, l]) => h('button', { class: s.view === k ? 'on' : '', onclick: () => { s.view = k; s.memberId = null; redraw(); } }, l)));
  const printBar = (csv) => h('p', { class: 'actions noprint' },
    h('button', { class: 'btn', onclick: () => printPage() }, icon('print', { size: 15 }), 'Print / save as PDF'),
    csv && h('button', { class: 'btn ghost', onclick: csv }, icon('download', { size: 15 }), 'Export CSV'));
  const statGrid = (items) => h('div', { class: 'grid rep-stats' }, items.map(([v, l]) => h('div', { class: 'card stat' }, h('b', {}, v), h('span', {}, l))));
  const searchBox = (s, onInput) => h('input', { type: 'search', class: 'noprint', placeholder: 'Find a member…', value: s.q, oninput: (e) => { s.q = e.target.value.toLowerCase(); onInput(); } });
  const backBtn = (s) => h('button', { type: 'button', class: 'btn ghost sm noprint', onclick: () => { s.memberId = null; redraw(); } }, icon('chevronLeft', { size: 15 }), 'All members');
  // From a member's report to their profile (and back to this report).
  const profileBtn = (id) => tabs.includes('members') && typeof go === 'function' && h('button', { type: 'button', class: 'btn ghost sm noprint', onclick: async () => {
    (await import('./members.js')).showMemberProfile(id, { label: 'Reports', tab: 'reports' }); go('members');
  } }, icon('members', { size: 14 }), 'Open profile');

  // ================= Finance =================
  const financeReport = () => {
    const r = rangeOf(fin);
    const rows = tx.filter((t) => t.date >= r.from && t.date <= r.to).sort((a, b) => a.date.localeCompare(b.date) || (a.at ?? 0) - (b.at ?? 0));
    const income = rows.filter((t) => t.type !== 'expense'), expenses = rows.filter((t) => t.type === 'expense');
    const inc = sum(income, signedAmount), exp = sum(expenses, signedAmount);
    const types = typesFor(cs).filter((t) => t !== 'expense');
    const csv = () => download(`finance-${r.from}_${r.to}.csv`, toCsv([['date', 'type', 'amount', 'method', 'member', 'ministry', 'note'],
      ...rows.map((t) => [t.date, t.type, signedAmount(t), t.method ?? '', memById[t.memberId]?.name ?? '', mName[t.ministryId] ?? '', t.note ?? ''])]), 'text/csv');
    const head = (title, meta) => pdfHeader(churchName, cs, title, meta, user.name);

    if (fin.view === 'members' && fin.memberId) { // one member's giving
      const m = memById[fin.memberId];
      const mine = income.filter((t) => t.memberId === fin.memberId);
      const total = sum(mine, signedAmount);
      const byType = types.map((ty) => [ty, sum(mine.filter((t) => t.type === ty), signedAmount)]).filter(([, v]) => v);
      const byMonth = [...new Set(mine.map((t) => monthKey(t.date)))].sort().map((mo) => [mo, sum(mine.filter((t) => monthKey(t.date) === mo), signedAmount)]);
      return [
        h('div', { class: 'bar noprint' }, backBtn(fin), profileBtn(fin.memberId)),
        head(`Giving report — ${m?.name ?? ''}`, h('div', {}, r.label)),
        h('div', { class: 'rep-person noprint' }, avatar(m?.name ?? '?', m?.photo, 52), h('div', {}, h('h3', {}, m?.name ?? 'Member'), h('span', { class: 'hint' }, [m?.phone, r.label].filter(Boolean).join(' · ')))),
        statGrid([[money(total), 'Given in this period'], [String(mine.length), mine.length === 1 ? 'Entry' : 'Entries'], ...byType.slice(0, 2).map(([ty, v]) => [money(v), ty[0].toUpperCase() + ty.slice(1)])]),
        h('div', { class: 'grid wide' },
          h('div', { class: 'card' }, h('h4', {}, 'By type'), byType.length ? h('table', {}, h('tbody', {}, byType.map(([ty, v]) => h('tr', {}, h('td', {}, nice(ty)), h('td', { class: 'num' }, money(v)))),
            h('tr', {}, h('td', {}, h('b', {}, 'Total')), h('td', { class: 'num' }, h('b', {}, money(total)))))) : empty('Nothing given in this period.')),
          byMonth.length > 1 && h('div', { class: 'card' }, h('h4', {}, 'By month'), h('table', {}, h('tbody', {}, byMonth.map(([mo, v]) => h('tr', {}, h('td', {}, `${MONTHS[Number(mo.slice(5)) - 1]} ${mo.slice(0, 4)}`), h('td', { class: 'num' }, money(v)))))))),
        h('div', { class: 'card' }, h('h4', {}, 'Every entry'), mine.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Type', 'Paid by', 'Amount'].map((x) => h('th', { class: x === 'Amount' ? 'num' : '' }, x)))),
          h('tbody', {}, mine.map((t) => h('tr', {}, h('td', {}, fmtDate(t.date)), h('td', {}, nice(t.type), t.reverses ? ' (reversal)' : ''), h('td', {}, nice(t.method)), h('td', { class: 'num' }, money(signedAmount(t))))))) : empty('Nothing given in this period.')),
        printBar(() => download(`giving-${(m?.name ?? 'member').replace(/\W+/g, '-').toLowerCase()}-${r.from}_${r.to}.csv`, toCsv([['date', 'type', 'method', 'amount'], ...mine.map((t) => [t.date, t.type, t.method ?? '', signedAmount(t)])]), 'text/csv')),
      ];
    }

    if (fin.view === 'members') { // everyone's giving for the period
      const tbody = h('tbody');
      const shownTypes = types.filter((ty) => income.some((t) => t.type === ty && t.memberId));
      const rowsFor = () => people.filter((m) => !fin.q || m.name.toLowerCase().includes(fin.q)).map((m) => {
        const mine = income.filter((t) => t.memberId === m.id);
        return { m, total: sum(mine, signedAmount), n: mine.length, by: Object.fromEntries(shownTypes.map((ty) => [ty, sum(mine.filter((t) => t.type === ty), signedAmount)])) };
      }).sort((a, b) => b.total - a.total || byName(a.m, b.m));
      const draw = () => tbody.replaceChildren(...rowsFor().map(({ m, total, n, by }) => h('tr', { class: 'click', title: `Open ${m.name}'s giving`, onclick: () => { fin.memberId = m.id; redraw(); } },
        h('td', {}, h('b', {}, nameOf(m))), ...shownTypes.map((ty) => h('td', { class: 'num' }, by[ty] ? money(by[ty]) : '—')), h('td', { class: 'num' }, n || '—'), h('td', { class: 'num' }, h('b', {}, total ? money(total) : '—')))));
      draw();
      const givers = new Set(income.filter((t) => t.memberId && signedAmount(t) > 0).map((t) => t.memberId)).size;
      return [
        head('Giving by member', h('div', {}, r.label)),
        statGrid([[money(sum(income.filter((t) => t.memberId), signedAmount)), 'Given by members'], [`${givers} of ${people.length}`, 'Members who gave'], [money(sum(income.filter((t) => !t.memberId), signedAmount)), 'Not linked to a member (offerings…)']]),
        h('div', { class: 'card' }, h('div', { class: 'bar' }, h('h4', {}, 'Members, highest giving first'), searchBox(fin, draw)),
          h('p', { class: 'hint noprint' }, 'Click a name for that member’s full giving report for this period.'),
          h('div', { class: 'table-scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Member'), ...shownTypes.map((ty) => h('th', { class: 'num' }, nice(ty))), h('th', { class: 'num' }, 'Entries'), h('th', { class: 'num' }, 'Total'))), tbody))),
        printBar(() => download(`giving-by-member-${r.from}_${r.to}.csv`, toCsv([['member', 'phone', ...shownTypes, 'entries', 'total'], ...rowsFor().filter((x) => x.total).map(({ m, total, n, by }) => [m.name, m.phone ?? '', ...shownTypes.map((ty) => by[ty]), n, total])]), 'text/csv')),
      ];
    }

    // summary
    const byType = types.map((ty) => { const rr = income.filter((t) => t.type === ty); return [ty, rr.length, sum(rr, signedAmount)]; }).filter(([, n]) => n);
    const methodOf = (t) => String(t.method || 'not given').trim().toLowerCase(); // "Cash" and "cash" are the same
    const methods = [...new Set(income.map(methodOf))].map((mt) => [mt[0].toUpperCase() + mt.slice(1), sum(income.filter((t) => methodOf(t) === mt), signedAmount)]).sort((a, b) => b[1] - a[1]);
    const days = (dt(r.to) - dt(r.from)) / 86_400_000 + 1;
    const step = days > 62 ? 'month' : 'day';
    const keyOf = (t) => (step === 'month' ? monthKey(t.date) : t.date);
    const buckets = [...new Set(rows.map(keyOf))].sort().map((k) => { const rr = rows.filter((t) => keyOf(t) === k); return [k, sum(rr.filter((t) => t.type !== 'expense'), signedAmount), sum(rr.filter((t) => t.type === 'expense'), signedAmount)]; });
    return [
      head(`Finance report — ${r.label}`, h('div', {}, `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`)),
      h('h3', { class: 'rep-title' }, r.label),
      statGrid([[money(inc), 'Income'], [money(exp), 'Expenses'], [money(inc - exp), 'Net'], [String(new Set(income.filter((t) => t.memberId).map((t) => t.memberId)).size), 'Members who gave']]),
      h('div', { class: 'grid wide' },
        h('div', { class: 'card' }, h('h4', {}, 'Income by type'), byType.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Type', 'Entries', 'Amount', '% of income'].map((x) => h('th', { class: x === 'Type' ? '' : 'num' }, x)))),
          h('tbody', {}, byType.map(([ty, n, v]) => h('tr', {}, h('td', {}, nice(ty)), h('td', { class: 'num' }, n), h('td', { class: 'num' }, money(v)), h('td', { class: 'num' }, inc ? `${Math.round((v / inc) * 100)}%` : '—'))),
            h('tr', {}, h('td', {}, h('b', {}, 'Total income')), h('td', {}), h('td', { class: 'num' }, h('b', {}, money(inc))), h('td', {})))) : empty('No income in this period.')),
        h('div', { class: 'card' }, h('h4', {}, 'How it was paid'), methods.length ? h('table', {}, h('tbody', {}, methods.map(([mt, v]) => h('tr', {}, h('td', {}, nice(mt)), h('td', { class: 'num' }, money(v)))))) : empty('No income in this period.'))),
      buckets.length > 1 && h('div', { class: 'card' }, h('h4', {}, step === 'month' ? 'Month by month' : 'Day by day'),
        h('table', {}, h('thead', {}, h('tr', {}, [step === 'month' ? 'Month' : 'Date', 'Income', 'Expenses', 'Net'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
          h('tbody', {}, buckets.map(([k, i, e]) => h('tr', {}, h('td', {}, step === 'month' ? `${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}` : fmtDate(k)), h('td', { class: 'num' }, money(i)), h('td', { class: 'num' }, money(e)), h('td', { class: 'num' }, money(i - e))))))),
      h('div', { class: 'card' }, h('h4', {}, 'Expenses'), expenses.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'What for', 'Ministry', 'Amount'].map((x) => h('th', { class: x === 'Amount' ? 'num' : '' }, x)))),
        h('tbody', {}, expenses.map((t) => h('tr', {}, h('td', {}, fmtDate(t.date)), h('td', {}, t.note || '—'), h('td', {}, mName[t.ministryId] ?? 'Church-wide'), h('td', { class: 'num' }, money(signedAmount(t))))),
          h('tr', {}, h('td', { colspan: 3 }, h('b', {}, 'Total expenses')), h('td', { class: 'num' }, h('b', {}, money(exp)))))) : empty('No expenses in this period.')),
      printBar(csv),
    ];
  };

  // ================= Attendance =================
  const attendanceReport = () => {
    const r = rangeOf(att);
    const inScope = (x) => (att.scope === '' ? !x.ministryId : att.scope === 'all' ? true : x.ministryId === att.scope);
    const regs = recs.filter((x) => x.date >= r.from && x.date <= r.to && inScope(x)).sort((a, b) => a.date.localeCompare(b.date));
    const scopeLabel = att.scope === '' ? 'Whole church' : att.scope === 'all' ? 'Whole church and ministries' : mName[att.scope] ?? 'Ministry';
    const roster = att.scope && att.scope !== 'all' ? people.filter((m) => m.ministryIds?.includes(att.scope)) : people;
    const statusIn = (x, id) => (x.presentIds?.includes(id) ? 'present' : x.lateIds?.includes(id) ? 'late' : x.excusedIds?.includes(id) ? 'excused' : 'absent');
    const scopeSel = h('select', { class: 'noprint', 'aria-label': 'Whose attendance', onchange: (e) => { att.scope = e.target.value; att.memberId = null; redraw(); } },
      h('option', { value: '' }, 'Whole church services'), h('option', { value: 'all' }, 'Everything (church and ministries)'),
      opts(ministryChoices(ministries).map(([id, label]) => [id, `${label} meetings`]), att.scope));
    const head = (title, meta) => pdfHeader(churchName, cs, title, meta, user.name);
    const totalOf = (list) => sum(list, attendanceCount);

    if (att.view === 'members' && att.memberId) { // one member's attendance
      const m = memById[att.memberId];
      const rowsM = regs.map((x) => ({ x, st: statusIn(x, att.memberId) }));
      const count = (st) => rowsM.filter((y) => y.st === st).length;
      const came = count('present') + count('late');
      const rate = regs.length ? Math.round((came / regs.length) * 100) : null;
      const PILL = { present: 'good', late: 'warn', excused: '', absent: 'bad' };
      return [
        h('div', { class: 'bar noprint' }, backBtn(att), profileBtn(att.memberId)),
        head(`Attendance report — ${m?.name ?? ''}`, h('div', {}, `${scopeLabel} · ${r.label}`)),
        h('div', { class: 'rep-person noprint' }, avatar(m?.name ?? '?', m?.photo, 52), h('div', {}, h('h3', {}, m?.name ?? 'Member'), h('span', { class: 'hint' }, [scopeLabel, r.label].join(' · ')))),
        statGrid([[rate == null ? '—' : `${rate}%`, 'Came'], [String(count('present')), 'On time'], [String(count('late')), 'Late'], [String(count('excused')), 'Excused'], [String(count('absent')), 'Absent']]),
        h('div', { class: 'card' }, h('h4', {}, `Every register (${regs.length})`), regs.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Day', 'Service / meeting', ''].map((x) => h('th', {}, x)))),
          h('tbody', {}, rowsM.map(({ x, st }) => h('tr', {}, h('td', {}, fmtDate(x.date)), h('td', {}, DAY_NAMES[dt(x.date).getDay()]), h('td', {}, x.service ?? '', x.ministryId && att.scope === 'all' ? h('span', { class: 'hint' }, ` · ${mName[x.ministryId] ?? ''}`) : ''),
            h('td', {}, h('span', { class: `pill ${PILL[st]}` }, st[0].toUpperCase() + st.slice(1))))))) : empty('No attendance was taken in this period.')),
        printBar(() => download(`attendance-${(m?.name ?? 'member').replace(/\W+/g, '-').toLowerCase()}-${r.from}_${r.to}.csv`, toCsv([['date', 'service', 'status'], ...rowsM.map(({ x, st }) => [x.date, x.service ?? '', st])]), 'text/csv')),
      ];
    }

    if (att.view === 'members') { // everyone's attendance
      const tbody = h('tbody');
      const rowsFor = () => {
        const list = roster.filter((m) => !att.q || m.name.toLowerCase().includes(att.q)).map((m) => {
          const st = regs.map((x) => statusIn(x, m.id));
          const c = (k) => st.filter((y) => y === k).length;
          const came = c('present') + c('late');
          return { m, present: c('present'), late: c('late'), excused: c('excused'), absent: c('absent'), rate: regs.length ? Math.round((came / regs.length) * 100) : 0 };
        });
        return att.sort === 'rate' ? list.sort((a, b) => b.rate - a.rate || byName(a.m, b.m)) : att.sort === 'low' ? list.sort((a, b) => a.rate - b.rate || byName(a.m, b.m)) : list;
      };
      const draw = () => tbody.replaceChildren(...rowsFor().map((y) => h('tr', { class: 'click', title: `Open ${y.m.name}'s attendance`, onclick: () => { att.memberId = y.m.id; redraw(); } },
        h('td', {}, h('b', {}, nameOf(y.m))), h('td', { class: 'num' }, y.present), h('td', { class: 'num' }, y.late), h('td', { class: 'num' }, y.excused), h('td', { class: 'num' }, y.absent),
        h('td', { class: 'num' }, h('span', { class: `rate ${y.rate >= 75 ? 'good' : y.rate >= 40 ? 'mid' : 'low'}` }, `${y.rate}%`)))));
      draw();
      return [
        head('Attendance by member', h('div', {}, `${scopeLabel} · ${r.label}`)),
        h('div', { class: 'card' },
          h('div', { class: 'bar' }, h('h4', {}, `${roster.length} members · ${regs.length} register${regs.length === 1 ? '' : 's'} in this period`), scopeSel,
            h('select', { class: 'noprint', 'aria-label': 'Sort', onchange: (e) => { att.sort = e.target.value; draw(); } }, opts([['name', 'Name (A–Z)'], ['rate', 'Best attendance first'], ['low', 'Lowest attendance first']], att.sort)),
            searchBox(att, draw)),
          h('p', { class: 'hint noprint' }, 'Click a name for that member’s full attendance: every register in this period, with on time, late, excused or absent.'),
          regs.length ? h('div', { class: 'table-scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ['Member', 'On time', 'Late', 'Excused', 'Absent', 'Came'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))), tbody))
            : empty('No attendance was taken in this period.')),
        printBar(() => download(`attendance-by-member-${r.from}_${r.to}.csv`, toCsv([['member', 'on time', 'late', 'excused', 'absent', 'came %'], ...rowsFor().map((y) => [y.m.name, y.present, y.late, y.excused, y.absent, y.rate])]), 'text/csv')),
      ];
    }

    // summary
    const total = totalOf(regs), late = sum(regs, (x) => x.lateIds?.length ?? 0);
    const services = [...new Set(regs.map((x) => x.service || 'Service'))].map((sv) => { const rr = regs.filter((x) => (x.service || 'Service') === sv); return [sv, rr.length, Math.round(totalOf(rr) / rr.length), Math.max(...rr.map(attendanceCount))]; }).sort((a, b) => b[1] - a[1]);
    const byMonth = att.period === 'year' ? MONTHS.map((n, i) => { const rr = regs.filter((x) => Number(x.date.slice(5, 7)) === i + 1); return [n, rr.length, totalOf(rr), rr.length ? Math.round(totalOf(rr) / rr.length) : 0]; }).filter(([, n]) => n) : [];
    const csv = () => download(`attendance-${r.from}_${r.to}.csv`, toCsv([['date', 'service', 'ministry', 'present', 'late', 'excused', 'extra', 'total'],
      ...regs.map((x) => [x.date, x.service ?? '', mName[x.ministryId] ?? 'Whole church', x.presentIds?.length ?? 0, x.lateIds?.length ?? 0, x.excusedIds?.length ?? 0, x.extra ?? 0, attendanceCount(x)])]), 'text/csv');
    return [
      head(`Attendance report — ${r.label}`, h('div', {}, scopeLabel)),
      h('div', { class: 'bar' }, h('h3', { class: 'rep-title' }, r.label), scopeSel),
      statGrid([[String(regs.length), regs.length === 1 ? 'Register taken' : 'Registers taken'], [String(total), 'Total attendance'], [regs.length ? String(Math.round(total / regs.length)) : '—', 'Average per service'], [String(late), 'Late arrivals']]),
      att.period === 'day'
        ? h('div', { class: 'card' }, h('h4', {}, 'That day'), regs.length ? regs.map((x) => h('div', { class: 'rep-register' },
          h('div', { class: 'bar' }, h('b', {}, x.service ?? 'Service'), x.ministryId && h('span', { class: 'pill' }, mName[x.ministryId] ?? ''), h('span', { class: 'hint' }, `${x.presentIds?.length ?? 0} on time · ${x.lateIds?.length ?? 0} late · ${x.excusedIds?.length ?? 0} excused${x.extra ? ` · ${x.extra} extra` : ''} · ${attendanceCount(x)} in all`)),
          h('p', { class: 'rep-names' }, [...(x.presentIds ?? []).map((id) => [id, 'good']), ...(x.lateIds ?? []).map((id) => [id, 'warn'])].map(([id, c]) => memById[id] && h('span', { class: `pill ${c}` }, memById[id].name)).filter(Boolean))))
          : empty('No attendance was taken that day.'))
        : h('div', { class: 'grid wide' },
          h('div', { class: 'card' }, h('h4', {}, 'By service'), services.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Service / meeting', 'Times held', 'Average', 'Highest'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
            h('tbody', {}, services.map(([sv, n, avg, hi]) => h('tr', {}, h('td', {}, sv), h('td', { class: 'num' }, n), h('td', { class: 'num' }, avg), h('td', { class: 'num' }, hi))))) : empty('No attendance in this period.')),
          byMonth.length > 0 && h('div', { class: 'card' }, h('h4', {}, 'Month by month'), h('table', {}, h('thead', {}, h('tr', {}, ['Month', 'Registers', 'Total', 'Average'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
            h('tbody', {}, byMonth.map(([n, c, t, a]) => h('tr', {}, h('td', {}, n), h('td', { class: 'num' }, c), h('td', { class: 'num' }, t), h('td', { class: 'num' }, a))))))),
      att.period !== 'day' && regs.length > 0 && att.period !== 'year' && h('div', { class: 'card' }, h('h4', {}, 'Every register'),
        h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Day', 'Service / meeting', 'On time', 'Late', 'Total'].map((x, i) => h('th', { class: i > 2 ? 'num' : '' }, x)))),
          h('tbody', {}, regs.map((x) => h('tr', {}, h('td', {}, fmtDate(x.date)), h('td', {}, DAY_NAMES[dt(x.date).getDay()]), h('td', {}, x.service ?? '', x.ministryId && att.scope === 'all' ? h('span', { class: 'hint' }, ` · ${mName[x.ministryId] ?? ''}`) : ''),
            h('td', { class: 'num' }, x.presentIds?.length ?? 0), h('td', { class: 'num' }, x.lateIds?.length ?? 0), h('td', { class: 'num' }, h('b', {}, attendanceCount(x)))))))),
      printBar(csv),
    ];
  };

  // ================= At a glance =================
  const overview = () => {
    const byStatus = STATUSES.map((s) => [s, members.filter((m) => m.status === s).length]);
    const byMinistry = ministryChoices(ministries).map(([id, label]) => [label, members.filter((x) => x.ministryIds?.includes(id)).length]);
    const church = recs.filter((a) => !a.ministryId);
    const monthsAtt = [...new Set(church.map((a) => monthKey(a.date)))].sort().reverse().slice(0, 12).map((mo) => { const rr = church.filter((a) => monthKey(a.date) === mo); return [mo, rr.length, Math.round(sum(rr, attendanceCount) / rr.length)]; });
    return [h('div', { class: 'grid wide' },
      h('div', { class: 'card' }, h('b', {}, 'Membership'), h('table', {}, h('tbody', {}, byStatus.map(([k, v]) => h('tr', {}, h('td', {}, nice(k)), h('td', {}, v))), h('tr', {}, h('td', {}, h('b', {}, 'Total')), h('td', {}, h('b', {}, members.length)))))),
      members.length > 0 && h('div', { class: 'card' }, h('b', {}, 'Men, women & children'), segmentDonut(genderSplit(members, today()), { centerLabel: 'members' })),
      h('div', { class: 'card' }, h('b', {}, 'Members per ministry'), byMinistry.length ? h('table', {}, h('tbody', {}, byMinistry.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v))))) : empty('No ministries.')),
      h('div', { class: 'card' }, h('b', {}, 'Average attendance by month'), monthsAtt.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Month', 'Services', 'Average'].map((t) => h('th', {}, t)))), h('tbody', {}, monthsAtt.map((rw) => h('tr', {}, rw.map((c, i) => h('td', {}, i === 0 && /^\d{4}-\d{2}$/.test(c) ? new Date(`${c}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : c)))))) : empty('No church-wide attendance yet.')))];
  };

  const page = () => [
    h('div', { class: 'bar' }, h('h2', {}, 'Reports')),
    sections.length > 1 && h('div', { class: 'tabs noprint' }, sections.map((s) => h('button', { class: section === s.key ? 'on' : '', onclick: () => { section = s.key; redraw(); } }, s.label))),
    ...(section === 'finance' ? [periodBar(fin), viewTabs(fin, [['summary', 'Summary'], ['members', 'By member']]), ...financeReport()]
      : section === 'attendance' ? [periodBar(att), viewTabs(att, [['summary', 'Summary'], ['members', 'By member']]), ...attendanceReport()]
        : section === 'printables' ? [printablesCard({ members, ministries, churchName, cs, user })]
          : overview()),
  ].filter(Boolean);
  redraw();
  return root;
}
