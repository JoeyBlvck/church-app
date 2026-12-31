import { h, ministryChoices, field, val, opts, byName, sum, money, today, fmtDate, monthKey, modal, confirmDialog, toast, download, toCsv, empty, barChart, signedAmount, pdfHeader, dateKey, printPage, nice, niceOpts, memberChoices, amountLooksRight } from '../ui.js';
import { icon } from '../icons.js';
import { givingRegister } from './giving.js';
import { offertoryPage, appealPage } from './offertory.js';

export const TYPES = ['tithe', 'offering', 'appeal', 'welfare', 'pledge payment', 'donation', 'expense'];
export const METHODS = ['cash', 'mobile money', 'bank', 'cheque', 'card'];
export const ACCOUNT_TYPES = ['bank', 'mobile money', 'cash', 'other'];

const INCOME = (t) => t.type !== 'expense';
// The church's own giving types (Finance -> + Add tab: Welfare, Building levy, Harvest…), kept in the
// church settings as givingTabs: [{ name, type }]. typesFor() is every type a form should offer.
export const givingTabsOf = (cs) => (cs?.givingTabs ?? []).filter((g) => g && g.type && g.name);
export const typesFor = (cs) => [...new Set([...TYPES.filter((t) => t !== 'expense'), ...givingTabsOf(cs).map((g) => g.type), 'expense'])];

// Module-level (not local to financeView) for the same reason members.js keeps
// selectedMemberId/activeDetailTab this way: every save here (a transaction, a pledge, an
// account, a fund) calls the app's outer rerender(), which throws away and rebuilds this whole
// view from scratch — without this surviving that remount, saving a new account while on the
// Accounts & Funds tab would silently bounce you back to Income & expenses every time.
let financeTab = 'transactions';
// The side menu's Finance list opens a tab directly, and marks the one showing.
export const setFinanceTab = (k) => { financeTab = k; };
export const currentFinanceTab = () => financeTab;
// Which Finance tabs a login has, in order, with their names (shared by this page and the side menu).
export function financeTabsFor(user, cs) {
  const isLeader = user.role === 'leader', canManage = ['owner', 'admin', 'treasurer'].includes(user.role);
  return [
    { key: 'transactions', label: isLeader ? 'Ministry finance' : 'Income & expenses' },
    ...(canManage ? [{ key: 'tithes', label: 'Tithes' }, { key: 'offertory', label: 'Offertory' }, { key: 'appeal', label: 'Appeal' }, ...givingTabsOf(cs).map((g) => ({ key: `giving:${g.type}`, label: g.name }))] : []),
    ...(isLeader ? [] : [{ key: 'pledges', label: 'Pledges' }]),
    ...(canManage ? [{ key: 'accounts', label: 'Accounts & Funds' }] : []),
  ];
}

// The ledger is append-only (server-enforced: see server/src/permissions.js) — a posted entry
// is never edited or deleted. "Correcting" one posts a reversal (equal, opposite effect) plus
// a fresh entry with the new values; "reversing" one just posts the reversal. Both keep the
// original on record, linked, for an audit trail. Exported so ministries.js's own inline finance
// panel (record/correct/reverse a transaction without leaving the ministry) can post a reversal
// with the exact same semantics, rather than re-deriving them.
// A reversal keeps the account, fund and service of the entry it cancels, so the Cash box, the Building
// Fund and the Offertory page all net back to what they were, not just the church-wide totals.
export const post = (repo, user, t, extra) => repo.save('transactions', { type: t.type, amount: t.amount, method: t.method, memberId: t.memberId,
  ministryId: t.ministryId, pledgeId: t.pledgeId, accountId: t.accountId, fundId: t.fundId, service: t.service,
  date: today(), at: Date.now(), recordedBy: user.name, ...extra });

export async function financeView({ repo, user, ministries, members, rerender, go, initialMinistryId = '' }) {
  const isLeader = user.role === 'leader';
  // Accounts & funds are the church's overall financial position — gated the same as reports.js's
  // own canFinance (owner/admin/treasurer only), not just "not a leader": a leader can still post
  // their own ministry's transactions below, but never sees the accounts/funds list itself, same
  // as leaders never see pledges (see permissions.js).
  const canManageFinance = ['owner', 'admin', 'treasurer'].includes(user.role);
  const [tx, pledges, accounts, funds, churchName, settingsList, services] = await Promise.all([repo.list('transactions'), isLeader ? [] : repo.list('pledges'),
    canManageFinance ? repo.list('accounts') : [], canManageFinance ? repo.list('funds') : [], repo.churchName(), repo.list('settings'), repo.list('services').catch(() => [])]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const allTypes = typesFor(cs), givingTabs = givingTabsOf(cs);
  const canAddTabs = ['owner', 'admin'].includes(user.role); // tabs live in the church settings
  tx.sort((a, b) => b.date.localeCompare(a.date) || (b.at ?? 0) - (a.at ?? 0));
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const memName = Object.fromEntries(members.map((m) => [m.id, m.name]));
  const accName = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  const fundName = Object.fromEntries(funds.map((f) => [f.id, f.name]));
  const reversalOf = Object.fromEntries(tx.filter((t) => t.reverses).map((t) => [t.reverses, t]));
  // Net effect of one transaction on whichever account/fund it's tagged to: income adds, expense
  // subtracts, and a reversal (via signedAmount) nets back out against the entry it cancels —
  // the same arithmetic the Income/Expenses summary tiles above already use, just per-tag instead
  // of church-wide.
  const netAmt = (t) => incomeAmt(t) - expenseAmt(t);
  const balanceOf = (taggedRows, opening = 0) => opening + sum(taggedRows, netAmt);
  // Arriving via a ministry's own "View finance" button (ministries.js) pre-filters straight to
  // that ministry's transactions, rather than landing on the unfiltered church-wide ledger.
  const state = { from: today().slice(0, 4) + '-01-01', to: today(), type: '', ministry: initialMinistryId || '', q: '', qText: '', limit: 50 };

  // ---------- add / correct / reverse a transaction ----------
  const txForm = (t = {}) => {
    const voided = t.id && (t.reverses || reversalOf[t.id]);   // this entry, or the one it reverses, is settled
    const memberSel = h('select', { name: 'memberId', disabled: voided }, h('option', { value: '' }, '— none —'), opts(memberChoices(members), t.memberId));
    const pledgeSel = h('select', { name: 'pledgeId', disabled: voided });
    const pledgeBox = field('Towards pledge', pledgeSel);
    // An offering can say which service it was taken at (it then shows under that service on the Offertory page).
    const svcNames = [...new Set([...services.filter((x) => x.kind === 'special').map((x) => x.name), ...services.filter((x) => x.kind !== 'special' && x.active !== false).map((x) => x.name), 'Sunday service'])];
    const serviceBox = field('Service (optional)', h('input', { name: 'service', value: t.service ?? '', list: 'tx-services', placeholder: 'e.g. Sunday service', autocomplete: 'off', disabled: voided }),
      h('datalist', { id: 'tx-services' }, svcNames.map((n) => h('option', { value: n }))));
    const typeSel = h('select', { name: 'type', disabled: voided }, opts(niceOpts([...new Set([...allTypes, t.type ?? 'tithe'])]), t.type ?? 'tithe'));
    // Which account it landed in / which fund it's designated for — both optional, and only
    // offered to whoever can actually see the Accounts & Funds tab (see canManageFinance above);
    // a leader still posts their own ministry's transactions exactly as before, just without
    // these two fields, so undefined stays undefined for them rather than showing a meaningless
    // "choose one" with nothing in it.
    const accountBox = canManageFinance && field('Account', h('select', { name: 'accountId', disabled: voided }, h('option', { value: '' }, '— unassigned —'), opts(accounts.slice().sort(byName).map((a) => [a.id, a.name]), t.accountId)));
    const fundBox = canManageFinance && field('Fund', h('select', { name: 'fundId', disabled: voided }, h('option', { value: '' }, '— none —'), opts(funds.slice().sort(byName).map((fd) => [fd.id, fd.name]), t.fundId)));
    const syncPledges = () => {
      const mine = pledges.filter((p) => p.memberId === memberSel.value);
      pledgeSel.replaceChildren(h('option', { value: '' }, '— none —'), ...opts(mine.map((p) => [p.id, `${p.title} (${money(p.amount)})`]), t.pledgeId));
      pledgeBox.hidden = !(typeSel.value === 'pledge payment' && mine.length);
    };
    const showService = () => { serviceBox.hidden = !['offering', 'appeal'].includes(typeSel.value); };
    memberSel.onchange = syncPledges; typeSel.onchange = () => { syncPledges(); showService(); }; showService();
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const amount = Number(val(f, 'amount'));
      if (!(amount > 0)) return toast('Enter an amount above zero.', 'err'); if (!(await amountLooksRight(amount))) return;
      const payload = { date: val(f, 'date'), type: val(f, 'type'), amount, method: val(f, 'method'), memberId: val(f, 'memberId') || undefined,
        ministryId: val(f, 'ministryId') || undefined, pledgeId: (!pledgeBox.hidden && val(f, 'pledgeId')) || undefined, note: val(f, 'note'),
        accountId: (canManageFinance && val(f, 'accountId')) || undefined, fundId: (canManageFinance && val(f, 'fundId')) || undefined , service: (['offering', 'appeal'].includes(val(f, 'type')) && val(f, 'service').replace(/\s+/g, ' ').trim()) || undefined };
      if (t.id) {
        // Ledger is append-only: reverse the original, then post the edited values as a new entry.
        await post(repo, user, t, { reverses: t.id, note: `Correction — reverses entry from ${fmtDate(t.date)}` });
        await repo.save('transactions', { ...payload, correctsId: t.id, at: Date.now(), recordedBy: user.name });
        dlg.close(); toast('Correction posted — the original stays on record'); rerender();
      } else {
        await repo.save('transactions', { ...payload, at: Date.now(), recordedBy: user.name });
        dlg.close(); toast('Entry recorded'); rerender();
      }
    } },
      voided && h('p', { class: 'hint' }, t.reverses ? 'This is a reversal entry.' : 'This entry has been reversed — it is settled and can no longer be changed.'),
      h('div', { class: 'row' },
        field('Date', h('input', { name: 'date', type: 'date', value: t.date ?? today(), required: true, disabled: voided })), field('Type', typeSel),
        field('Amount', h('input', { name: 'amount', type: 'number', step: '0.01', min: '0.01', required: true, value: t.amount ?? '', inputmode: 'decimal', disabled: voided })),
        field('Method', h('select', { name: 'method', disabled: voided }, opts(niceOpts([...new Set([...METHODS, ...(t.method ? [t.method] : [])])]), t.method))), field('Member (optional)', memberSel),
        field('Ministry', h('select', { name: 'ministryId', disabled: voided }, !isLeader && h('option', { value: '' }, 'Church-wide'), opts(ministryChoices(ministries), t.ministryId))),
        pledgeBox, accountBox, fundBox, serviceBox, field('Note / reference', h('input', { name: 'note', value: t.note ?? '', placeholder: 'e.g. MoMo ref', disabled: voided }))),
      h('p', { class: 'actions' },
        !voided && h('button', { class: 'btn' }, t.id ? 'Post correction' : 'Record'),
        t.id && !voided && INCOME(t) && h('button', { type: 'button', class: 'btn ghost', onclick: () => { dlg.close(); receipt(t); } }, icon('print', { size: 15 }), 'Receipt'),
        t.id && !voided && h('button', { type: 'button', class: 'btn del', onclick: async () => { if (await confirmDialog('Post a reversing entry to cancel this out? The original stays on record for the audit trail.', 'Reverse entry')) { await post(repo, user, t, { reverses: t.id, note: `Reversal of entry from ${fmtDate(t.date)}` }); dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Reverse')));
    const dlg = modal(t.id ? (voided ? 'Entry (settled)' : 'Correct or reverse entry') : 'Record income / expense', f, { wide: true }); syncPledges();
  };

  const receipt = (t) => {
    const m = modal('Receipt', h('div', { class: 'receipt' }, pdfHeader(churchName, cs, 'Receipt', null, user.name), h('h3', { class: 'noprint' }, 'Receipt'), h('p', {}, `Date: ${fmtDate(t.date)}`), h('p', {}, `Received from: ${memName[t.memberId] ?? 'Anonymous'}`),
      h('p', {}, `For: ${nice(t.type)}${t.ministryId ? ' · ' + mName[t.ministryId] : ''}`), h('p', {}, `Method: ${nice(t.method)}${t.note ? ' · ' + t.note : ''}`), h('p', { class: 'big' }, money(t.amount)),
      h('p', { class: 'hint' }, `Recorded by ${t.recordedBy ?? ''}`), h('p', { class: 'actions noprint' }, h('button', { class: 'btn', onclick: () => printPage({ classes: ['printing-modal'] }) }, icon('print', { size: 15 }), 'Print'))));
  };

  // ---------- pledges ----------
  const pledgeForm = (p = {}) => {
    const f = h('form', { onsubmit: async (e) => { e.preventDefault();
      await repo.save('pledges', { ...p, memberId: val(f, 'memberId'), title: val(f, 'title'), amount: Number(val(f, 'amount')), startDate: val(f, 'startDate'), endDate: val(f, 'endDate') });
      dlg.close(); toast('Pledge saved'); rerender(); } },
      h('div', { class: 'row' }, field('Member', h('select', { name: 'memberId', required: true }, h('option', { value: '' }, 'Choose…'), opts(memberChoices(members), p.memberId))),
        field('Pledge for', h('input', { name: 'title', required: true, value: p.title ?? '', placeholder: 'Building fund 2026' })),
        field('Amount pledged', h('input', { name: 'amount', type: 'number', min: '1', step: '0.01', required: true, value: p.amount ?? '' })),
        field('Start', h('input', { name: 'startDate', type: 'date', value: p.startDate ?? today() })), field('Due by', h('input', { name: 'endDate', type: 'date', value: p.endDate ?? '' }))),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save'), p.id && h('button', { type: 'button', class: 'btn del', onclick: async () => { if (await confirmDialog('Delete this pledge?')) { await repo.remove('pledges', p.id); dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete')));
    const dlg = modal(p.id ? 'Edit pledge' : 'New pledge', f);
  };

  // ---------- accounts & funds ----------
  // Two church-wide entities, both purely additive on top of the existing ledger: an account is
  // where money physically sits (a bank account, mobile money wallet, the cash box); a fund is
  // what it's designated for (Building Fund, Missions…), often with a giving goal. Neither has
  // its own balance field to edit directly — a transaction optionally tags an accountId and/or
  // fundId (see txForm below), and the balance shown here is just that tag's transactions summed
  // (see balanceOf/netAmt above), the same append-only ledger everything else already trusts.
  const accountForm = (a = {}) => {
    const f = h('form', { onsubmit: async (e) => { e.preventDefault();
      await repo.save('accounts', { ...a, name: val(f, 'name'), type: val(f, 'type'), openingBalance: Number(val(f, 'openingBalance')) || 0, notes: val(f, 'notes') });
      dlg.close(); toast('Account saved'); rerender(); } },
      h('div', { class: 'row' }, field('Account name', h('input', { name: 'name', required: true, value: a.name ?? '', placeholder: 'Main church account' })),
        field('Type', h('select', { name: 'type' }, opts(niceOpts(ACCOUNT_TYPES), a.type ?? 'bank'))),
        field('Opening balance', h('input', { name: 'openingBalance', type: 'number', step: '0.01', value: a.openingBalance ?? 0 }), "Whatever it held before you started tracking it here — today's transactions add or subtract from this.")),
      field('Notes', h('textarea', { name: 'notes', rows: 2 }, a.notes ?? '')),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save'),
        a.id && h('button', { type: 'button', class: 'btn del', onclick: async () => {
          if (await confirmDialog(`Delete "${a.name}"? Any transactions already tagged to it keep that tag, they just won't show under an account anymore.`, 'Delete')) { await repo.remove('accounts', a.id); dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete')));
    const dlg = modal(a.id ? 'Edit account' : 'New account', f);
  };

  const fundForm = (fd = {}) => {
    const f = h('form', { onsubmit: async (e) => { e.preventDefault();
      await repo.save('funds', { ...fd, name: val(f, 'name'), goal: Number(val(f, 'goal')) || undefined, notes: val(f, 'notes') });
      dlg.close(); toast('Fund saved'); rerender(); } },
      h('div', { class: 'row' }, field('Fund name', h('input', { name: 'name', required: true, value: fd.name ?? '', placeholder: 'Building Fund' })),
        field('Goal (optional)', h('input', { name: 'goal', type: 'number', min: '0', step: '0.01', value: fd.goal ?? '' }), 'Leave blank for a fund with no fixed target.')),
      field('Notes', h('textarea', { name: 'notes', rows: 2 }, fd.notes ?? '')),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save'),
        fd.id && h('button', { type: 'button', class: 'btn del', onclick: async () => {
          if (await confirmDialog(`Delete "${fd.name}"? Any transactions already tagged to it keep that tag, they just won't show under a fund anymore.`, 'Delete')) { await repo.remove('funds', fd.id); dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete')));
    const dlg = modal(fd.id ? 'Edit fund' : 'New fund', f);
  };

  const drawAccounts = () => {
    const accRows = accounts.slice().sort(byName).map((a) => ({ a, balance: balanceOf(tx.filter((t) => t.accountId === a.id), a.openingBalance ?? 0) }));
    const fundRows = funds.slice().sort(byName).map((fd) => ({ fd, balance: balanceOf(tx.filter((t) => t.fundId === fd.id)) }));
    const total = sum(accRows, (r) => r.balance);
    // Three summary boxes, then accounts as a list with balances on the right and each fund with
    // a progress bar (towards its goal, or its share of the money when it has no goal).
    const inFunds = sum(fundRows, (r) => r.balance);
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const chev = h('span', { class: 'acct-chev', 'aria-hidden': 'true' }, '›');
    body.replaceChildren(
      h('div', { class: 'grid acct-summary' },
        h('div', { class: 'card stat' }, h('span', { class: 'acct-cap' }, 'Total in accounts'), h('b', { class: total < 0 ? 'neg' : '' }, money(total)), h('span', {}, plural(accRows.length, 'account'))),
        h('div', { class: 'card stat' }, h('span', { class: 'acct-cap' }, 'Held in funds'), h('b', {}, money(inFunds)), h('span', {}, plural(fundRows.length, 'fund'))),
        h('div', { class: 'card stat' }, h('span', { class: 'acct-cap' }, 'General money'), h('b', { class: total - inFunds < 0 ? 'neg' : '' }, money(total - inFunds)), h('span', {}, 'Not set aside in a fund'))),
      h('div', { class: 'acct-cols' },
        h('div', { class: 'card acct-card' }, h('b', { class: 'acct-title' }, 'Accounts'),
          accRows.length ? h('div', { class: 'acct-list' },
            ...accRows.map(({ a, balance }) => h('button', { type: 'button', class: 'acct-row', onclick: () => accountForm(a) },
              h('div', { class: 'acct-who' }, h('b', {}, a.name), h('span', {}, [a.type && a.type[0].toUpperCase() + a.type.slice(1), a.notes].filter(Boolean).join(' · '))),
              h('span', { class: `acct-amt ${balance < 0 ? 'neg' : ''}` }, money(balance)), chev.cloneNode(true))),
            h('div', { class: 'acct-row total' }, h('div', { class: 'acct-who' }, h('b', {}, 'Total')), h('span', { class: `acct-amt ${total < 0 ? 'neg' : ''}` }, money(total))))
            : empty('No accounts yet — add your main bank account, mobile money wallet, or cash box to start tracking real balances.'),
          h('div', { class: 'acct-foot' }, h('button', { class: 'btn ghost sm', onclick: () => accountForm() }, icon('plus', { size: 14 }), 'Add account'))),
        h('div', { class: 'card acct-card' }, h('b', { class: 'acct-title' }, 'Funds'),
          fundRows.length ? h('div', { class: 'acct-list' },
            ...fundRows.map(({ fd, balance }) => {
              const pct = fd.goal ? Math.min(100, Math.max(0, Math.round((balance / fd.goal) * 100))) : (inFunds > 0 ? Math.max(0, Math.round((balance / inFunds) * 100)) : 0);
              return h('button', { type: 'button', class: 'acct-row fund', onclick: () => fundForm(fd) },
                h('div', { class: 'acct-who' }, h('b', {}, fd.name),
                  h('div', { class: 'meter' }, h('i', { style: `width:${pct}%` })),
                  h('span', {}, fd.goal ? `${pct}% of ${money(fd.goal)} goal` : `${pct}% of money in funds`)),
                h('span', { class: `acct-amt ${balance < 0 ? 'neg' : ''}` }, money(balance)));
            }),
            h('div', { class: 'acct-row total' }, h('div', { class: 'acct-who' }, h('b', {}, 'Total')), h('span', { class: 'acct-amt' }, money(inFunds))))
            : empty('No funds yet — add a Building Fund, Missions Fund, or any other designated giving you want a progress bar for.'),
          h('div', { class: 'acct-foot' }, h('button', { class: 'btn ghost sm', onclick: () => fundForm() }, icon('plus', { size: 14 }), 'Add fund')))));
  };

  // ---------- body ----------
  const body = h('div');
  const filtered = () => tx.filter((t) => t.date >= state.from && t.date <= state.to && (!state.type || t.type === state.type) && (!state.ministry || t.ministryId === state.ministry)
    && (!state.q || `${memName[t.memberId] ?? ''} ${t.note ?? ''} ${t.service ?? ''}`.toLowerCase().includes(state.q)));

  // A reversal carries the same `type` as what it reverses, so it nets out of the same
  // income/expense bucket instead of showing up as a mismatched entry in the other one.
  const incomeAmt = (t) => (INCOME(t) ? signedAmount(t) : 0);
  const expenseAmt = (t) => (!INCOME(t) ? signedAmount(t) : 0);

  // The list shows 50 entries at a time ("Show more" adds the next 50); changing a filter starts again at 50.
  let lastFilters = '';
  const drawTx = () => {
    const rows = filtered(), inc = sum(rows, incomeAmt), exp = sum(rows, expenseAmt);
    const filterKey = [state.from, state.to, state.type, state.ministry, state.q].join('|');
    if (filterKey !== lastFilters) { state.limit = 50; lastFilters = filterKey; }
    const shown = rows.slice(0, state.limit);
    const months = [...Array(6)].map((_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (5 - i)); return dateKey(d).slice(0, 7); }); // local month, not UTC (toISOString would shift near a month boundary)
    const chart = months.map((mo) => ({ label: new Date(`${mo}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' }), value: sum(tx.filter((t) => monthKey(t.date) === mo), incomeAmt) }));
    const exportCsv = () => download(`finance-${state.from}_${state.to}.csv`, toCsv([['date', 'type', 'amount', 'method', 'member', 'ministry', 'note', 'recorded by', 'reverses', 'corrects'],
      ...rows.map((t) => [t.date, t.type, t.amount, t.method, memName[t.memberId], mName[t.ministryId], t.note, t.recordedBy, t.reverses ?? '', t.correctsId ?? ''])]), 'text/csv');
    // Export PDF — same window.print() masthead+table trick as Members' own "Export PDF"
    // (see pdfHeader/print-table in ui.js/style.css): scoped to whatever's currently filtered,
    // so picking one ministry above and printing gives that ministry's own finance report,
    // and leaving every filter at its default gives the whole church's.
    const scope = state.ministry ? mName[state.ministry] : 'Church-wide';
    const printHead = pdfHeader(churchName, cs, `Finance report — ${scope}`,
      h('div', {}, h('div', {}, `${fmtDate(state.from)} – ${fmtDate(state.to)}`), h('div', {}, `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`)), user.name);
    const printTable = h('table', { class: 'print-table' },
      h('thead', {}, h('tr', {}, ['Date', 'Type', 'Amount', 'Method', 'Member', 'Ministry'].map((t) => h('th', {}, t)))),
      h('tbody', {}, rows.map((t) => h('tr', {},
        h('td', {}, fmtDate(t.date)), h('td', {}, nice(t.type)), h('td', {}, (t.type === 'expense' ? '−' : '') + money(t.amount)),
        h('td', {}, nice(t.method)), h('td', {}, memName[t.memberId] ?? ''), h('td', {}, mName[t.ministryId] ?? 'Church-wide'))),
        h('tr', {}, h('td', { colspan: 2 }, h('b', {}, 'Totals')), h('td', {}, h('b', {}, money(inc - exp))),
          h('td', { colspan: 3 }, `Income ${money(inc)} · Expenses ${money(exp)}`))));
    body.replaceChildren(printHead, printTable, h('div', { class: 'noprint' },
      h('div', { class: 'grid' }, [['Income', inc], ['Expenses', exp], ['Net', inc - exp]].map(([l, n]) => h('div', { class: 'card stat' }, h('b', { class: n < 0 ? 'neg' : '' }, money(n)), h('span', {}, `${l} · selected period`)))),
      h('div', { class: 'card' }, h('b', {}, 'Income, last 6 months'), barChart(chart, { format: (v) => (v >= 1000 ? Math.round(v / 1000) + 'k' : Math.round(v)) })),
      h('div', { class: 'card' }, h('div', { class: 'filters' },
        h('input', { type: 'date', value: state.from, onchange: (e) => { state.from = e.target.value || state.from; drawTx(); }, 'aria-label': 'From' }), h('input', { type: 'date', value: state.to, onchange: (e) => { state.to = e.target.value || state.to; drawTx(); }, 'aria-label': 'To' }),
        h('select', { onchange: (e) => { state.type = e.target.value; drawTx(); } }, h('option', { value: '' }, 'All types'), opts(niceOpts(allTypes), state.type)),
        !isLeader && ministries.length > 0 && h('select', { onchange: (e) => { state.ministry = e.target.value; drawTx(); } }, h('option', { value: '' }, 'All ministries'), opts(ministryChoices(ministries), state.ministry)),
        // Redrawing replaces this box too, so the cursor is put back where it was -- otherwise only the first letter typed would stick.
        h('input', { type: 'search', placeholder: 'Search member / note', value: state.qText, oninput: (e) => {
          state.qText = e.target.value; state.q = e.target.value.toLowerCase(); const pos = e.target.selectionStart;
          drawTx();
          const box = body.querySelector('input[type=search]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); }
        } }),
        h('button', { class: 'btn ghost sm', onclick: () => printPage() }, icon('print', { size: 14 }), 'Export PDF'),
        h('button', { class: 'btn ghost sm', onclick: exportCsv }, icon('download', { size: 14 }), 'Export CSV')),
        rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Type', 'Amount', 'Method', 'Member', 'Ministry'].map((t) => h('th', {}, t)))),
          h('tbody', {}, shown.map((t) => { const settled = t.reverses || reversalOf[t.id];
            return h('tr', { class: 'click', onclick: () => txForm(t) },
              h('td', {}, fmtDate(t.date)), h('td', {}, h('span', { class: `pill ${t.type === 'expense' ? 'bad' : ''}` }, nice(t.type)), t.reverses ? h('span', { class: 'pill', title: 'Reversal' }, 'reversal') : reversalOf[t.id] ? h('span', { class: 'pill bad', title: 'A reversal was posted for this entry' }, 'voided') : null),
              h('td', { class: (t.type === 'expense' ? 'neg' : '') + (settled ? ' voided' : '') }, (t.type === 'expense' ? '−' : '') + money(t.amount)),
              h('td', {}, nice(t.method), (accName[t.accountId] || fundName[t.fundId] || t.service) && h('div', { class: 'hint' }, [t.service, accName[t.accountId], fundName[t.fundId]].filter(Boolean).join(' · '))),
              h('td', {}, memName[t.memberId] ?? ''), h('td', {}, mName[t.ministryId] ?? 'Church-wide')); }))) : empty('Nothing recorded for these filters.'),
        rows.length > shown.length && h('p', { class: 'list-more' }, h('span', { class: 'hint' }, `Showing ${shown.length} of ${rows.length}`),
          h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { state.limit += 50; drawTx(); } }, `Show ${Math.min(50, rows.length - shown.length)} more`)))));
  };

  const drawPledges = () => {
    body.replaceChildren(h('div', { class: 'card' }, pledges.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Member', 'Pledge', 'Pledged', 'Paid', 'Progress'].map((t) => h('th', {}, t)))),
      h('tbody', {}, pledges.map((p) => { const paid = sum(tx.filter((t) => t.pledgeId === p.id), (t) => t.amount), pct = Math.min(100, Math.round((paid / p.amount) * 100));
        return h('tr', { class: 'click', onclick: () => pledgeForm(p) }, h('td', {}, memName[p.memberId] ?? '?'), h('td', {}, p.title, p.endDate && h('div', { class: 'hint' }, `due ${fmtDate(p.endDate)}`)), h('td', {}, money(p.amount)), h('td', {}, money(paid)),
          h('td', {}, h('div', { class: 'meter' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'hint' }, `${pct}%`))); }))) : empty('No pledges yet. Record what members promise to give, then tag payments against them.')));
  };

  // Tithes, and each giving type the church added, get a member-by-member register (views/giving.js).
  const openProfile = typeof go === 'function' ? async (id, label) => { (await import('./members.js')).showMemberProfile(id, { label, tab: 'finance' }); go('members'); } : null;
  // An appeal (and any tab the church adds) can be given towards a fund, e.g. an appeal for the Building Fund.
  const registerTab = (type, label, removable) => () => body.replaceChildren(givingRegister({ repo, user, members, ministries, tx, accounts, funds: type === 'tithe' ? [] : funds, type, label, rerender, openProfile,
    onRemove: removable && canAddTabs ? async () => {
      if (!(await confirmDialog(`Remove the ${label} tab? Everything already recorded as ${label} stays in Income & expenses, statements and reports.`, 'Remove tab'))) return;
      await repo.save('settings', { ...cs, id: 'church', givingTabs: givingTabs.filter((g) => g.type !== type) }); financeTab = 'transactions'; toast(`${label} tab removed`); rerender();
    } : null }));
  const addTab = () => {
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const name = val(f, 'name').replace(/\s+/g, ' ').trim(), type = name.toLowerCase();
      if (!name) return;
      if (['tithe', 'tithes', 'expense', 'expenses', 'offering', 'offerings', 'offertory', 'appeal', 'appeals'].includes(type) || givingTabs.some((g) => g.type === type)) return toast(`There is already a ${name} tab.`, 'err');
      try { await repo.save('settings', { ...cs, id: 'church', givingTabs: [...givingTabs, { name, type }] }); dlg.close(); financeTab = `giving:${type}`; toast(`${name} tab added`); rerender(); }
      catch (ex) { toast(ex.message, 'err'); }
    } },
      h('p', { class: 'hint' }, 'A giving type with its own page, like Tithes: every member with an amount box for Sunday entry, and a year grid. It also shows in the type lists, statements and reports.'),
      field('Name', h('input', { name: 'name', required: true, maxlength: 40, placeholder: 'e.g. Welfare, Building levy, Harvest', autocomplete: 'off' })),
      h('div', { class: 'actions suggestion-chips' }, ['Welfare', 'Building levy', 'Harvest', 'Missions', 'Children\'s church'].filter((n) => !givingTabs.some((g) => g.type === n.toLowerCase()))
        .map((n) => h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { f.elements.name.value = n; } }, n))),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Add tab')));
    const dlg = modal('Add a giving tab', f);
    f.elements.name.focus();
  };
  const TAB_LABEL = Object.fromEntries(financeTabsFor(user, cs).map((t) => [t.key, t.label]));
  const TAB_DRAW = { transactions: drawTx, pledges: drawPledges, accounts: drawAccounts, tithes: registerTab('tithe', 'Tithe', false),
    appeal: () => body.replaceChildren(appealPage({ repo, user, tx, accounts, funds, members, services, rerender, recordForMember: () => txForm({ type: 'appeal' }) })),
    offertory: () => body.replaceChildren(offertoryPage({ repo, user, tx, accounts, services, rerender })),
    ...Object.fromEntries(givingTabs.map((g) => [`giving:${g.type}`, registerTab(g.type, g.name, true)])) };
  const tabKeys = financeTabsFor(user, cs).map((t) => t.key);
  if (!tabKeys.includes(financeTab)) financeTab = 'transactions'; // e.g. role changed since the tab was last set
  const tabs = h('div', { class: 'tabs' });
  // (replaceChildren prints a false as text, so the Add tab button is only passed when it exists)
  const drawTabs = () => tabs.replaceChildren(...tabKeys.map((k) => h('button', { class: financeTab === k ? 'on' : '', onclick: () => { financeTab = k; drawTabs(); TAB_DRAW[k](); } }, TAB_LABEL[k] ?? (isLeader ? 'Ministry finance' : 'Income & expenses'))),
    ...(canAddTabs ? [h('button', { type: 'button', class: 'tab-add', title: 'Add a giving tab (Welfare, Building levy…)', onclick: addTab }, icon('plus', { size: 13 }), 'Add tab')] : []));
  drawTabs(); TAB_DRAW[financeTab]();
  return h('div', {}, h('div', { class: 'bar' }, h('h2', {}, 'Finance'), h('div', { class: 'actions' }, !isLeader && h('button', { class: 'btn ghost', onclick: () => pledgeForm() }, icon('plus', { size: 15 }), 'Pledge'), h('button', { class: 'btn', 'data-quick': 'record-giving', onclick: () => txForm() }, icon('plus', { size: 15 }), 'Record'))), tabs, body);
}
