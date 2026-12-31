// Finance -> Offertory and Finance -> Appeal: what was collected at a service (or an occasion, for an
// appeal), entered once as Cash, Mobile money and Bank amounts, each into its own account; an appeal can
// also go towards a fund. No member list: a member's own appeal is recorded with the Record form.
// (Offertory) The offering taken at each service. Every amount is an ordinary 'offering' entry in
// Income & expenses (with the service on it), so an offering recorded there shows here too, and the
// two always add up to the same total. Corrections are made in Income & expenses, as for tithes.
import { h, field, val, opts, byName, sum, money, today, fmtDate, modal, toast, empty, signedAmount, nice, amountLooksRight, BIG_AMOUNT, confirmDialog, dateKey } from '../ui.js';
import { icon } from '../icons.js';
import { specialOn, servicesOnDay, isActiveService, dayNameFor } from '../importers.js';
import { post } from './finance.js';

const views = {}; // per page (offertory / appeal): the date being entered and the month shown
const ROWS = [['cash', 'Cash'], ['mobile money', 'Mobile money'], ['bank', 'Bank / cheque']];
const NO_SERVICE = 'Service not given';
const monthName = (key) => new Date(`${key}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shiftMonth = (key, n) => { const d = new Date(`${key}-01T00:00:00`); d.setMonth(d.getMonth() + n); return dateKey(d).slice(0, 7); };

export const offertoryPage = (o) => collectionPage({ ...o, type: 'offering', label: 'Offertory' });
export const appealPage = (o) => collectionPage({ ...o, type: 'appeal', label: 'Appeal' });

function collectionPage({ repo, user, tx, accounts, funds = [], members = [], services, rerender, type, label, recordForMember }) {
  const view = (views[type] ??= { date: today(), month: today().slice(0, 7), fundId: '' });
  const word = label.toLowerCase(), isAppeal = type === 'appeal';
  const weekly = services.filter(isActiveService);
  // What the church held on a date: a special week, the weekly service, else Sunday service.
  const serviceOn = (date) => specialOn(date, services)?.name ?? servicesOnDay(date, weekly)[0]?.name ?? (dayNameFor(date) === 'Sunday' ? 'Sunday service' : '');
  // A reversal is dated the day it was made; here it counts on the date (and service) of the entry it
  // cancels, so a corrected Sunday offertory shows the right amount on that Sunday.
  const byId = Object.fromEntries(tx.map((t) => [t.id, t]));
  const offerings = tx.filter((t) => t.type === type).map((t) => (t.reverses && byId[t.reverses]
    ? { ...t, date: byId[t.reverses].date, service: byId[t.reverses].service ?? t.service } : t));
  // A member's own appeal recorded without a service is listed as "Given by members".
  const serviceOf = (t) => (t.service || '').trim() || (t.memberId ? 'Given by members' : NO_SERVICE);
  const memName = Object.fromEntries(members.map((m) => [m.id, m.name]));
  const methodKey = (t) => { const m = String(t.method ?? '').toLowerCase(); return m === 'cash' ? 'cash' : m === 'mobile money' ? 'mobile money' : 'bank'; };
  const total = (rows) => sum(rows, signedAmount); // reversals net out
  const accName = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  const root = h('div', { class: `offertory ${type}` });

  // ---- totals ----
  const thisYear = today().slice(0, 4);
  const yearRows = offerings.filter((t) => t.date.startsWith(thisYear));
  const sundaysHeld = new Set(yearRows.filter((t) => dayNameFor(t.date) === 'Sunday' && signedAmount(t) > 0).map((t) => t.date)).size;
  const sundayTotal = total(yearRows.filter((t) => dayNameFor(t.date) === 'Sunday'));
  const stats = h('div', { class: 'grid giving-stats' }, [
    [money(total(offerings.filter((t) => t.date === view.date))), `On ${fmtDate(view.date)}`],
    [money(total(offerings.filter((t) => t.date.startsWith(today().slice(0, 7))))), `In ${new Date().toLocaleDateString(undefined, { month: 'long' })}`],
    [money(total(yearRows)), `In ${thisYear}`],
    isAppeal ? [String(new Set(yearRows.filter((t) => !t.reverses).map((t) => `${t.date}|${serviceOf(t)}`)).size), `Appeals in ${thisYear}`]
      : [sundaysHeld ? money(sundayTotal / sundaysHeld) : '—', 'Average Sunday offertory'],
  ].map(([v, l]) => h('div', { class: 'card stat' }, h('b', {}, v), h('span', {}, l))));

  // ---- record one service's offertory ----
  const names = [...new Set([...services.filter((s) => s.kind === 'special').map((s) => s.name), ...weekly.map((s) => s.name), 'Sunday service'])];
  let suggested = serviceOn(view.date), typedOwn = false;
  const svc = h('input', { name: 'service', value: suggested, list: `${type}-services`, placeholder: isAppeal ? 'e.g. Sunday service, Harvest' : 'e.g. Sunday service', autocomplete: 'off',
    oninput: () => { typedOwn = svc.value.trim() !== '' && svc.value !== suggested; } });
  const dateIn = h('input', { name: 'date', type: 'date', value: view.date, max: today(), required: true,
    onchange: () => { view.date = dateIn.value || today(); suggested = serviceOn(view.date); if (!typedOwn) svc.value = suggested; drawDone(); } });
  const sumOut = h('b', {}, money(0));
  const accountFor = (method) => accounts.find((a) => (method === 'cash' ? a.type === 'cash' : method === 'mobile money' ? a.type === 'mobile money' : a.type === 'bank'))?.id ?? '';
  const lines = ROWS.map(([method, label]) => {
    const amount = h('input', { name: `amt-${method}`, type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00', class: 'amount-in',
      oninput: () => { sumOut.textContent = money(lines.reduce((a, l) => a + (Number(l.amount.value) || 0), 0)); } });
    const account = accounts.length ? h('select', { name: `acc-${method}`, 'aria-label': `${label} goes into` }, h('option', { value: '' }, '— unassigned —'),
      opts(accounts.slice().sort(byName).map((a) => [a.id, a.name]), accountFor(method))) : null;
    return { method, label, amount, account, el: h('div', { class: 'off-line' }, h('span', { class: 'off-label' }, label), amount, account && h('span', { class: 'hint off-into' }, 'into'), account) };
  });
  // Enter moves from Cash to Mobile money to Bank, then to Save.
  lines.forEach((l, i) => l.amount.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; e.preventDefault(); (lines[i + 1]?.amount ?? saveBtn).focus(); }));
  const note = h('input', { name: 'note', placeholder: 'e.g. counted by the ushers', autocomplete: 'off' });
  const saveBtn = h('button', { class: 'btn' }, `Save ${word}`);
  // An appeal can be for a fund (the Building Fund): every amount below goes towards it.
  const fundSel = isAppeal && funds.length ? h('select', { onchange: (e) => { view.fundId = e.target.value; } }, h('option', { value: '' }, '— none —'), opts(funds.slice().sort(byName).map((f) => [f.id, f.name]), view.fundId)) : null;
  const form = h('form', { class: 'card off-entry', onsubmit: async (e) => {
    e.preventDefault();
    const date = dateIn.value, service = svc.value.replace(/\s+/g, ' ').trim();
    if (!date) return toast('Pick the date.', 'err');
    if (!service) return toast(`Write which ${isAppeal ? 'service or occasion' : 'service'} it was for (e.g. Sunday service).`, 'err');
    const parts = lines.map((l) => ({ ...l, n: Number(l.amount.value) || 0 })).filter((l) => l.n > 0);
    if (!parts.length) return toast('Type the amount counted (cash, mobile money or bank).', 'err');
    const all = parts.reduce((a, p) => a + p.n, 0);
    if (all >= BIG_AMOUNT && !(await amountLooksRight(all))) return;
    // The same service on the same day already has some recorded: ask before adding to it.
    const before = total(offerings.filter((t) => t.date === date && serviceOf(t).toLowerCase() === service.toLowerCase()));
    if (before > 0 && !(await confirmDialog(`${service} on ${fmtDate(date)} already has ${money(before)} recorded. Add ${money(all)} more to it?`, 'Add it'))) return;
    saveBtn.disabled = true;
    try {
      for (const p of parts) {
        await post(repo, user, { type, amount: p.n, method: p.method }, { date, service, note: note.value.trim() || `${label} · ${service}`, accountId: p.account?.value || undefined, fundId: (fundSel && fundSel.value) || undefined });
      }
      toast(`${service}, ${fmtDate(date)}: ${word} of ${money(all)} saved`);
      view.month = date.slice(0, 7); rerender();
    } catch (ex) { toast(ex.message, 'err'); saveBtn.disabled = false; }
  } },
    h('div', { class: 'bar' }, h('b', {}, `Record ${word}`),
      recordForMember && h('button', { type: 'button', class: 'btn ghost sm', onclick: recordForMember }, icon('plus', { size: 13 }), `Record a member's ${word}`)),
    h('p', { class: 'hint' }, isAppeal ? 'What was raised at a service or occasion: type what was counted. A member who gives towards it on their own: use “Record a member’s appeal”. Both go into Income & expenses.'
      : 'One service at a time: type what was counted. It goes into Income & expenses as an offering, so the totals there include it.'),
    h('datalist', { id: `${type}-services` }, names.map((n) => h('option', { value: n }))),
    h('div', { class: 'row' }, field('Date', dateIn), field(isAppeal ? 'Service / occasion' : 'Service', svc), fundSel && field('For fund', fundSel)),
    h('div', { class: 'off-lines' }, lines.map((l) => l.el)),
    h('div', { class: 'row' }, field('Note (optional)', note)),
    h('div', { class: 'off-foot' }, h('span', {}, 'Total ', sumOut), saveBtn));
  // What is already recorded on the chosen date, under the form.
  const done = h('div', { class: 'hint off-done' });
  const drawDone = () => {
    const rows = offerings.filter((t) => t.date === view.date);
    const by = new Map(); for (const t of rows) by.set(serviceOf(t), (by.get(serviceOf(t)) ?? 0) + signedAmount(t));
    done.textContent = by.size ? `Already recorded on ${fmtDate(view.date)}: ${[...by].map(([s, v]) => `${s} ${money(v)}`).join(' · ')}` : '';
  };
  drawDone(); form.append(done);

  // ---- one month, service by service ----
  const monthCard = () => {
    const rows = offerings.filter((t) => t.date.startsWith(view.month));
    const groups = new Map();
    for (const t of rows) {
      const k = `${t.date}|${serviceOf(t)}`;
      if (!groups.has(k)) groups.set(k, { date: t.date, service: serviceOf(t), cash: 0, 'mobile money': 0, bank: 0, rows: [] });
      const g = groups.get(k); g[methodKey(t)] += signedAmount(t); g.rows.push(t);
    }
    const list = [...groups.values()].filter((g) => g.rows.some((t) => !t.reverses) || g.cash || g['mobile money'] || g.bank).sort((a, b) => b.date.localeCompare(a.date) || a.service.localeCompare(b.service));
    const col = (k) => sum(list, (g) => g[k]);
    const cell = (v) => h('td', { class: 'num' }, v ? money(v) : '—');
    const open = (g) => modal(`${g.service} · ${fmtDate(g.date)}`, h('div', {},
      h('table', {}, h('tbody', {}, g.rows.map((t) => h('tr', {}, h('td', {}, memName[t.memberId] ?? ''), h('td', {}, nice(t.method)), h('td', {}, accName[t.accountId] ?? ''), h('td', {}, t.reverses ? 'Reversal' : t.recordedBy ?? ''),
        h('td', { class: 'num' }, (t.reverses ? '−' : '') + money(t.amount)))))),
      h('p', { class: 'hint' }, 'To correct an amount, open it in Income & expenses and use Correct or Reverse.')));
    return h('div', { class: 'card' },
      h('div', { class: 'bar' }, h('b', {}, `${label} in ${monthName(view.month)}`),
        h('div', { class: 'giving-chart-tools' },
          h('button', { type: 'button', class: 'icon-btn', title: 'Earlier month', 'aria-label': 'Earlier month', onclick: () => { view.month = shiftMonth(view.month, -1); draw(); } }, icon('chevronLeft', { size: 16 })),
          h('span', { class: 'giving-chart-month' }, monthName(view.month)),
          h('button', { type: 'button', class: 'icon-btn', title: 'Later month', 'aria-label': 'Later month', disabled: view.month >= today().slice(0, 7), onclick: () => { view.month = shiftMonth(view.month, 1); draw(); } },
            h('span', { style: 'display:flex;transform:rotate(180deg)' }, icon('chevronLeft', { size: 16 }))))),
      list.length ? h('div', { class: 'table-scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Date', isAppeal ? 'Service / occasion' : 'Service', 'Cash', 'Mobile money', 'Bank / cheque', 'Total'].map((x, i) => h('th', { class: i > 1 ? 'num' : '' }, x)))),
        h('tbody', {}, list.map((g) => h('tr', { class: 'click', title: 'See the entries', onclick: () => open(g) },
          h('td', {}, fmtDate(g.date)), h('td', {}, h('b', {}, g.service)), cell(g.cash), cell(g['mobile money']), cell(g.bank), h('td', { class: 'num' }, h('b', {}, money(g.cash + g['mobile money'] + g.bank))))),
          h('tr', {}, h('td', { colspan: 2 }, h('b', {}, 'Total')), cell(col('cash')), cell(col('mobile money')), cell(col('bank')), h('td', { class: 'num' }, h('b', {}, money(col('cash') + col('mobile money') + col('bank'))))))))
        : empty(`No ${word} recorded in ${monthName(view.month)}.`));
  };

  // ---- the year, month by month ----
  const yearCard = () => {
    const y = view.month.slice(0, 4);
    // From the first month with an offertory in it (no rows of empty months before the church started using it).
    const first = offerings.filter((t) => t.date.startsWith(y)).map((t) => t.date.slice(0, 7)).sort()[0] ?? view.month;
    const months = [...Array(12)].map((_, i) => `${y}-${String(i + 1).padStart(2, '0')}`).filter((k) => k <= today().slice(0, 7) && k >= first);
    const rows = months.map((k) => { const r = offerings.filter((t) => t.date.startsWith(k)); const held = new Set(r.filter((t) => !t.reverses).map((t) => `${t.date}|${serviceOf(t)}`)).size; return [k, held, total(r)]; });
    const yearSum = rows.reduce((a, [, , v]) => a + v, 0);
    return h('div', { class: 'card' }, h('b', {}, `${label} in ${y}, month by month`),
      h('table', {}, h('thead', {}, h('tr', {}, ['Month', isAppeal ? 'Appeals' : 'Services', 'Total'].map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
        h('tbody', {}, rows.map(([k, held, v]) => h('tr', { class: 'click', onclick: () => { view.month = k; draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); } },
          h('td', {}, monthName(k).replace(` ${y}`, '')), h('td', { class: 'num' }, held || '—'), h('td', { class: 'num' }, v ? money(v) : '—'))),
          h('tr', {}, h('td', {}, h('b', {}, 'Total')), h('td', {}), h('td', { class: 'num' }, h('b', {}, money(yearSum)))))));
  };

  const draw = () => root.replaceChildren(stats, form, monthCard(), yearCard());
  draw();
  return root;
}
