// A giving register: one page per giving type (Tithes, and any the church adds: Welfare, Building levy,
// Harvest…), shown as a Finance tab. Two views of the same entries:
//   Sunday entry -- pick the date, every member listed with an amount box, Save all.
//   Year grid    -- members down the side, January to December across, click a month to see or add.
// Every amount saved is an ordinary transaction ({ type, amount, memberId, date, method, accountId }),
// so it shows in Income & expenses, statements and reports like any other giving.
import { h, ministryChoices, opts, byName, sum, money, today, fmtDate, modal, toast, empty, signedAmount, avatar, field, val, nice, niceOpts, amountLooksRight, BIG_AMOUNT, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import { METHODS, post } from './finance.js';

// Kept across redraws (every save redraws the Finance page).
const view = { mode: 'entry', date: null, method: 'cash', accountId: '', q: '', ministry: '', year: null, onlyGivers: false };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

export function givingRegister({ repo, user, members, ministries, tx, accounts, funds = [], type, label, rerender, onRemove, openProfile }) {
  view.fundFor ??= {}; // the fund picked on each tab (an appeal for the Building Fund), kept per tab
  // A member's name opens their profile (with a button back here), when the app can do that.
  const tabName = label === 'Tithe' ? 'Tithes' : label;
  const nameOf = (m) => (openProfile ? h('button', { type: 'button', class: 'name-link', title: `Open ${m.name}'s profile`, onclick: (e) => { e.stopPropagation(); openProfile(m.id, tabName); } }, m.name) : h('b', {}, m.name));
  view.date ??= today();
  view.year ??= today().slice(0, 4);
  const people = members.filter((m) => m.status !== 'inactive' && m.status !== 'deceased').sort(byName);
  const ofType = tx.filter((t) => t.type === type);
  const given = (rows) => sum(rows, signedAmount); // reversals net out
  const monthOf = view.date.slice(0, 7), yearOf = view.date.slice(0, 4);
  const byMember = new Map();
  for (const t of ofType) { if (!t.memberId) continue; if (!byMember.has(t.memberId)) byMember.set(t.memberId, []); byMember.get(t.memberId).push(t); }
  const rowsOf = (id) => byMember.get(id) ?? [];
  const matches = (m) => (!view.q || `${m.name} ${m.phone ?? ''}`.toLowerCase().includes(view.q)) && (!view.ministry || m.ministryIds?.includes(view.ministry));
  const root = h('div', { class: 'giving-register' });

  // ---- the totals strip ----
  const stats = () => {
    const onDate = ofType.filter((t) => t.date === view.date), inMonth = ofType.filter((t) => t.date.startsWith(monthOf)), inYear = ofType.filter((t) => t.date.startsWith(yearOf));
    const giversThisMonth = new Set(inMonth.filter((t) => t.memberId && signedAmount(t) > 0).map((t) => t.memberId)).size;
    return h('div', { class: 'grid giving-stats' }, [
      [money(given(onDate)), `On ${fmtDate(view.date)}`],
      [money(given(inMonth)), `In ${new Date(`${view.date}T00:00:00`).toLocaleDateString(undefined, { month: 'long' })}`],
      [money(given(inYear)), `In ${yearOf}`],
      [`${giversThisMonth} of ${people.length}`, 'Members who gave this month'],
    ].map(([v, l]) => h('div', { class: 'card stat' }, h('b', {}, v), h('span', {}, l))));
  };

  // ---- Sunday entry ----
  const amounts = new Map(); // memberId (or '_unnamed') -> typed amount, kept while searching
  const entry = () => {
    const tbody = h('tbody');
    const footCount = h('span'), saveBtn = h('button', { type: 'button', class: 'btn', onclick: () => saveAll() }, 'Save all');
    const updateFoot = () => {
      const vals = [...amounts.values()].map(Number).filter((n) => n > 0);
      footCount.textContent = vals.length ? `${vals.length} ${vals.length === 1 ? 'entry' : 'entries'} · ${money(vals.reduce((a, b) => a + b, 0))}` : 'Type amounts, then Save all';
      saveBtn.disabled = !vals.length;
    };
    const amountBox = (key) => {
      const inp = h('input', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', class: 'amount-in', placeholder: '0.00', value: amounts.get(key) ?? '',
        'aria-label': 'Amount', oninput: () => { if (inp.value) amounts.set(key, inp.value); else amounts.delete(key); updateFoot(); },
        // Enter jumps to the next person's box, so a whole stack of envelopes can be typed without the mouse.
        onkeydown: (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const all = [...root.querySelectorAll('.amount-in')]; const next = all[all.indexOf(inp) + 1];
          if (next && !next.closest('.unnamed-row')) return next.focus();
          const more = root.querySelector('.show-more button'); // reached the end of those shown: show the next people
          if (more) { const i = all.indexOf(inp); more.click(); root.querySelectorAll('.amount-in')[i + 1]?.focus(); } else next?.focus(); } });
      return inp;
    };
    // PAGE people at a time (see members.js): amounts typed stay in `amounts` when more are shown.
    const PAGE = 100;
    let shown = PAGE;
    const drawRows = (keepShown) => {
      if (keepShown !== true) shown = PAGE;
      const list = people.filter(matches);
      tbody.replaceChildren(...[...list.slice(0, shown).map((m) => {
        const mine = rowsOf(m.id), today_ = mine.filter((t) => t.date === view.date);
        return h('tr', {},
          h('td', {}, h('div', { class: 'giver' }, avatar(m.name, m.photo, 30), h('div', {}, nameOf(m), m.phone && h('small', {}, m.phone)))),
          h('td', { class: 'num' }, money(given(mine.filter((t) => t.date.startsWith(monthOf))))),
          h('td', { class: 'num' }, money(given(mine.filter((t) => t.date.startsWith(yearOf))))),
          h('td', { class: 'num' }, today_.length ? h('span', { class: 'pill good' }, money(given(today_))) : h('span', { class: 'hint' }, '—')),
          h('td', { class: 'num' }, amountBox(m.id)));
      }),
      list.length > shown && h('tr', { class: 'show-more noprint' }, h('td', { colspan: 5 },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => { shown += PAGE; drawRows(true); } }, `Show ${Math.min(PAGE, list.length - shown)} more`),
        h('span', { class: 'hint' }, ` Showing ${shown} of ${list.length}. Or find a member above.`))),
      // Envelopes with no name on them still count towards the total.
      !view.q && !view.ministry && h('tr', { class: 'unnamed-row' },
        h('td', {}, h('div', { class: 'giver' }, h('span', { class: 'avatar', style: 'width:30px;height:30px;line-height:30px;font-size:11px' }, '?'), h('div', {}, h('b', {}, 'No name'), h('small', {}, 'Given without a name on it')))),
        h('td', {}), h('td', {}), h('td', { class: 'num' }, (() => { const t = ofType.filter((x) => !x.memberId && x.date === view.date); return t.length ? h('span', { class: 'pill good' }, money(given(t))) : h('span', { class: 'hint' }, '—'); })()),
        h('td', { class: 'num' }, amountBox('_unnamed')))].filter(Boolean));
      if (!list.length) tbody.append(h('tr', {}, h('td', { colspan: 5 }, empty('Nobody matches that search.'))));
    };
    const saveAll = async () => {
      const entries = [...amounts.entries()].map(([k, v]) => [k, Number(v)]).filter(([, n]) => n > 0);
      if (!entries.length) return;
      const big = entries.filter(([, n]) => n >= BIG_AMOUNT);
      if (big.length && !(await confirmDialog(`${big.length === 1 ? 'One amount is' : `${big.length} amounts are`} ${big.map(([, n]) => money(n)).join(', ')}. ${big.length === 1 ? 'Is that' : 'Are those'} right?`, 'Yes, save all'))) return;
      saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      try {
        for (const [key, amount] of entries) {
          await post(repo, user, { type, amount, method: view.method, memberId: key === '_unnamed' ? undefined : key },
            { date: view.date, accountId: view.accountId || undefined, fundId: (funds.length && view.fundFor[type]) || undefined, ...(key === '_unnamed' && { note: 'No name' }) });
        }
        toast(`${entries.length} ${label.toLowerCase()} ${entries.length === 1 ? 'entry' : 'entries'} saved · ${money(entries.reduce((a, [, n]) => a + n, 0))}`);
        amounts.clear(); rerender();
      } catch (ex) { toast(ex.message, 'err'); saveBtn.disabled = false; saveBtn.textContent = 'Save all'; }
    };
    drawRows(); updateFoot();
    const search = h('input', { type: 'search', placeholder: 'Find a member…', value: view.q, oninput: (e) => { view.q = e.target.value.toLowerCase(); drawRows(); } });
    return h('div', {},
      h('div', { class: 'card' },
        h('div', { class: 'filters giving-entry-bar' },
          field('Date', h('input', { type: 'date', value: view.date, max: today(), onchange: (e) => { if (e.target.value) { view.date = e.target.value; rerender(); } } })),
          field('Paid by', h('select', { onchange: (e) => { view.method = e.target.value; } }, opts(niceOpts(METHODS), view.method))),
          accounts.length > 0 && field('Into account', h('select', { onchange: (e) => { view.accountId = e.target.value; } }, h('option', { value: '' }, '— unassigned —'), opts(accounts.slice().sort(byName).map((a) => [a.id, a.name]), view.accountId))),
          funds.length > 0 && field('For fund', h('select', { onchange: (e) => { view.fundFor[type] = e.target.value; } }, h('option', { value: '' }, '— none —'), opts(funds.slice().sort(byName).map((f) => [f.id, f.name]), view.fundFor[type] ?? ''))),
          field('Find', search),
          ministries.length > 1 && field('Ministry', h('select', { onchange: (e) => { view.ministry = e.target.value; drawRows(); } }, h('option', { value: '' }, 'All members'), opts(ministryChoices(ministries), view.ministry)))),
        h('div', { class: 'table-scroll' }, h('table', { class: 'giving-table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Member'), h('th', { class: 'num' }, 'This month'), h('th', { class: 'num' }, 'This year'), h('th', { class: 'num' }, `On ${fmtDate(view.date)}`), h('th', { class: 'num' }, 'Amount (GHS)'))),
          tbody))),
      h('div', { class: 'giving-foot' }, footCount, saveBtn));
  };

  // ---- year grid ----
  const grid = () => {
    const y = view.year;
    const inYear = ofType.filter((t) => t.date.startsWith(y));
    const cell = (rows) => given(rows);
    const monthRows = (id, i) => inYear.filter((t) => t.memberId === id && t.date.slice(5, 7) === two(i + 1));
    const curMonth = y === today().slice(0, 4) ? Number(today().slice(5, 7)) : 12; // months so far
    const list = people.filter(matches).filter((m) => !view.onlyGivers || inYear.some((t) => t.memberId === m.id));
    const everyMonth = people.filter((m) => [...Array(curMonth)].every((_, i) => cell(monthRows(m.id, i)) > 0)).length;
    const openCell = (m, i) => {
      const rows = monthRows(m.id, i).sort((a, b) => a.date.localeCompare(b.date));
      const monthKey = `${y}-${two(i + 1)}`;
      const defDate = today().startsWith(monthKey) ? today() : `${monthKey}-${two(new Date(Number(y), i + 1, 0).getDate())}`;
      const f = h('form', { onsubmit: async (e) => {
        e.preventDefault();
        const amount = Number(val(f, 'amount'));
        if (!(amount > 0)) return toast('Enter an amount above zero.', 'err'); if (!(await amountLooksRight(amount))) return;
        try { await post(repo, user, { type, amount, method: val(f, 'method'), memberId: m.id }, { date: val(f, 'date') }); dlg.close(); toast(`${label} saved`); rerender(); }
        catch (ex) { toast(ex.message, 'err'); }
      } },
        rows.length ? h('table', {}, h('tbody', {}, rows.map((t) => h('tr', {}, h('td', {}, fmtDate(t.date)), h('td', {}, nice(t.method)), h('td', { class: 'num' }, t.reverses ? h('span', { class: 'hint' }, 'reversal') : ''), h('td', { class: 'num' }, money(signedAmount(t)))))))
          : h('p', { class: 'hint' }, `No ${label.toLowerCase()} recorded for ${m.name} in ${MONTHS[i]} ${y}.`),
        h('h4', {}, 'Add one'),
        h('div', { class: 'row' }, field('Date', h('input', { name: 'date', type: 'date', value: defDate, min: `${monthKey}-01`, max: today() < `${monthKey}-31` ? today() : undefined, required: true })),
          field('Amount (GHS)', h('input', { name: 'amount', type: 'number', min: '0', step: '0.01', required: true })),
          field('Paid by', h('select', { name: 'method' }, opts(niceOpts(METHODS), 'cash')))),
        h('p', { class: 'hint' }, 'To correct an entry, open it in Income & expenses and use Correct or Reverse.'),
        h('p', { class: 'actions' }, h('button', { class: 'btn' }, `Save ${label.toLowerCase()}`)));
      const dlg = modal(`${m.name} · ${MONTHS[i]} ${y}`, f);
      f.elements.amount.focus();
    };
    const years = [...new Set([today().slice(0, 4), ...ofType.map((t) => t.date.slice(0, 4))])].sort().reverse();
    const monthTotals = MONTHS.map((_, i) => given(inYear.filter((t) => t.date.slice(5, 7) === two(i + 1))));
    return h('div', { class: 'card' },
      h('div', { class: 'filters giving-entry-bar' },
        field('Year', h('select', { onchange: (e) => { view.year = e.target.value; rerender(); } }, opts(years, y))),
        field('Find', h('input', { type: 'search', placeholder: 'Find a member…', value: view.q, onchange: (e) => { view.q = e.target.value.toLowerCase(); rerender(); } })),
        ministries.length > 1 && field('Ministry', h('select', { onchange: (e) => { view.ministry = e.target.value; rerender(); } }, h('option', { value: '' }, 'All members'), opts(ministryChoices(ministries), view.ministry))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: view.onlyGivers, onchange: (e) => { view.onlyGivers = e.target.checked; rerender(); } }), ` Only members who gave in ${y}`)),
      h('p', { class: 'hint' }, `${everyMonth} ${everyMonth === 1 ? 'member has' : 'members have'} given every month${y === today().slice(0, 4) ? ' so far this year' : ` of ${y}`}. Click a month to see or add.`),
      h('div', { class: 'table-scroll' }, h('table', { class: 'giving-grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Member'), MONTHS.map((mo) => h('th', { class: 'num' }, mo)), h('th', { class: 'num' }, 'Total')),
          h('tr', { class: 'grid-totals' }, h('th', {}, 'All members'), monthTotals.map((v) => h('th', { class: 'num' }, v ? money(v).replace(/\.00$/, '') : '·')), h('th', { class: 'num' }, money(given(inYear)).replace(/\.00$/, '')))),
        h('tbody', {}, list.length ? list.map((m) => {
          const vals = MONTHS.map((_, i) => cell(monthRows(m.id, i)));
          return h('tr', {}, h('td', {}, nameOf(m)),
            vals.map((v, i) => h('td', { class: `num grid-cell ${v > 0 ? 'paid' : i < curMonth ? 'missed' : ''}`, title: `${m.name} · ${MONTHS[i]} ${y}`, onclick: () => openCell(m, i) }, v > 0 ? money(v).replace(/^GHS\s?/, '').replace(/\.00$/, '') : '·')),
            h('td', { class: 'num' }, h('b', {}, money(vals.reduce((a, b) => a + b, 0)).replace(/\.00$/, ''))));
        }) : h('tr', {}, h('td', { colspan: 14 }, empty('Nobody to show.')))))));
  };

  root.append(
    h('div', { class: 'bar giving-head' },
      h('div', { class: 'seg' },
        h('button', { type: 'button', class: view.mode === 'entry' ? 'on' : '', onclick: () => { view.mode = 'entry'; rerender(); } }, icon('edit', { size: 14 }), 'Sunday entry'),
        h('button', { type: 'button', class: view.mode === 'grid' ? 'on' : '', onclick: () => { view.mode = 'grid'; rerender(); } }, icon('calendar', { size: 14 }), 'Year grid')),
      onRemove && h('button', { type: 'button', class: 'btn ghost sm', onclick: onRemove }, icon('trash', { size: 13 }), 'Remove this tab')),
    stats(),
    view.mode === 'grid' ? grid() : entry());
  return root;
}
