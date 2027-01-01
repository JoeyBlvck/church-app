import { idbStore } from './store.js';
import { createRepo } from './sync.js';
import { API_URL, isTauri, isLocalEdition, APP_VERSION } from './config.js';
import { checkForUpdate, signOutIfInstalledOutsideUpdater } from './updater.js';
import { h, toast, avatar, fitLogoToBackground, fmtDate, today, nextOccurrence, daysUntil, countdownLabel, sum, money, passwordField, modal, isNetworkError, brandLogo, progress, revealInSettings, roleLabel, printPage, inIds } from './ui.js';
import { icon } from './icons.js';
import { openRestore } from './restore.js';
import { getTheme, setTheme, withColourFade } from './theme.js';
import { applyBrand } from './brand.js';
import { countUpIn } from './motion.js';

console.log(`The ChurchFlow build: v${APP_VERSION}`); // sanity check: confirms which build the browser actually loaded

const repo = createRepo(idbStore(), { baseUrl: API_URL });
const root = document.getElementById('app');
// Which screen was open persists across a browser refresh (F5 / pull-to-refresh) instead of
// always landing back on Home — reload is meant to just refresh the current page, not navigate
// away from it. setTab() is the one place `tab` changes so every navigation keeps this in sync;
// render()'s own role-based fallback (a tab the signed-in role can't see, or none saved yet)
// still applies on top of whatever was restored here.
let tab = localStorage.getItem('tab') || null, online = isLocalEdition || navigator.onLine, syncing = false, lastError = '', renderId = 0, pendingMemberQuery = '', pendingMinistryId = '';
// Re-highlights the side menu's open sub-item (set by render(), run after every click).
let subNavSync = () => {};
document.addEventListener('click', () => setTimeout(() => subNavSync(), 0));
// Switching to a genuinely different screen scrolls back to the top, the way a fresh page load
// would — without this, leaving a screen you'd scrolled down (e.g. Settings) carries that same
// scroll position into whatever you open next. A rerender of the SAME tab (saving a form, a
// background sync, …) must not do this, so it's gated on the tab actually changing.
let navPending = false; // set when the screen is changing, so render() shows the top progress bar for that one
function setTab(t) { if (t !== tab) { window.scrollTo(0, 0); if (t) navPending = true; } tab = t; try { if (t) localStorage.setItem('tab', t); else localStorage.removeItem('tab'); } catch {} }

if (isLocalEdition && 'serviceWorker' in navigator) {
  // The desktop app ships its pages inside the installer, so a cached copy from an older version
  // could only ever get in the way: make sure none is kept.
  navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
} else if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // clients.claim() (in sw.js) makes a brand-new install fire 'controllerchange' too, on this
  // very first load — reloading then would wipe in-progress UI (e.g. a half-filled form) for
  // no reason. Only reload when a service worker was ALREADY controlling this page, i.e. a
  // new version just took over from an old one — that's the actual "stale build" case.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  if (hadController) {
    let refreshed = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!refreshed) { refreshed = true; location.reload(); } });
  }
}

// Screens per role. The server enforces the same rules on sync; hiding screens is only convenience.
// Order matters here: it's the sidebar's display order, grouped to match GROUP below (each
// role's list keeps same-group tabs contiguous so the nav-title section headers don't repeat).
const ALL = ['dashboard', 'services', 'members', 'ministries', 'attendance', 'announcements', 'programmes', 'staff', 'finance', 'reports', 'settings'];
const TABS = {
  owner: ALL, admin: ALL,
  secretary: ['dashboard', 'services', 'members', 'ministries', 'attendance', 'announcements', 'programmes', 'reports', 'settings'],
  treasurer: ['dashboard', 'finance', 'reports', 'settings'],
  leader: ['services', 'ministries', 'members', 'attendance', 'finance', 'settings'],
};
// 'staff' stays a real, reachable tab (Settings has its own "Manage staff" button that
// navigates to it via go('staff')) but is left out of SIDEBAR below — moved off the main nav
// bar and into Settings, since day-to-day churches open it far less often than Members/Finance.
const SIDEBAR_HIDDEN = ['staff'];
// Phone's bottom tab bar (see render()'s mobileTabbar, further down) tries to fill its four
// primary slots with these, in this order, before topping up from whatever else the signed-in
// role has — "Home, Members, Finance, Settings" for a role that has all four (owner/admin),
// fewer of them (plus filler tabs) for a role missing one, such as leader having no dashboard.
const MOBILE_PRIMARY_PRIORITY = ['dashboard', 'members', 'finance', 'settings'];
// The strip under the top bar about the licence: the trial days left and the reminder (super admin /
// admin only), and for everyone once it has ended. Nothing when all is well.
function licenceBar(l, user, openSettings) {
  if (!l || l.state === 'none' || l.state === 'setup') return null;
  const admin = ['owner', 'admin'].includes(user.role);
  const when = l.until ? fmtDate(l.until) : '';
  const contact = 'Joey Studios: call or WhatsApp 0547580808';
  let tone = '', text = '';
  if (!l.canWrite) { tone = 'bad'; text = l.state === 'trial-over' ? `The free trial ended on ${when}. Records can still be opened, printed and exported, but nothing new is saved until a licence key is entered. ${contact}.` : `The licence ended on ${when}. Records can still be opened, printed and exported, but nothing new is saved until a new key is entered. ${contact}.`; }
  else if (!admin) return null;
  else if (l.state === 'trial') { tone = l.remind && l.daysLeft <= 7 ? 'warn' : 'info'; text = `Free trial: ${l.daysLeft} day${l.daysLeft === 1 ? '' : 's'} left (until ${when}). Enter the church's licence key in Settings to keep using The ChurchFlow. ${contact}.`; }
  else if (l.remind) { tone = 'warn'; text = `The licence ${l.plan === 'pilot' ? '(pilot year) ' : ''}ends on ${when}: ${l.daysLeft} day${l.daysLeft === 1 ? '' : 's'} left. ${contact} to renew.`; }
  else return null;
  return h('div', { class: `licence-bar ${tone}`, role: 'status' }, icon('shield', { size: 16 }), h('span', {}, text),
    admin && h('button', { type: 'button', class: 'btn sm', onclick: openSettings }, l.canWrite ? 'Enter key' : 'Enter a new key'));
}
// A save refused while the licence has ended (or any other unexpected refusal) shows as a message
// instead of failing silently.
addEventListener('unhandledrejection', (e) => { const m = e.reason?.message; if (m) toast(m, 'err'); });
const POPUP_TITLE = { 'post-notice': 'Post a notice' };
const LABEL = { dashboard: 'Home', services: 'Services', members: 'Members', ministries: 'Ministries', attendance: 'Attendance', finance: 'Finance', announcements: 'Notices', programmes: 'Programmes', reports: 'Reports', staff: 'Staff', settings: 'Settings' };
const ICON = { dashboard: 'home', services: 'clock', members: 'members', ministries: 'church', attendance: 'attendance', finance: 'finance', announcements: 'notices', programmes: 'calendar', reports: 'reports', staff: 'staff', settings: 'settings' };
// Each tab's view module is fetched only the first time that tab is actually opened, not all
// at once on startup — with no bundler, every statically-imported module here used to be its
// own blocking network request before the app could even show the login screen or Dashboard.
// A browser/webview's module loader already caches a given import() by URL on its own, so
// switching back to a tab already visited this session resolves instantly with no re-fetch.
const VIEW_MODULES = {
  dashboard: ['./views/dashboard.js', 'dashboardView'],
  services: ['./views/services.js', 'servicesView'],
  members: ['./views/members.js', 'membersView'],
  ministries: ['./views/ministries.js', 'ministriesView'],
  attendance: ['./views/attendance.js', 'attendanceView'],
  finance: ['./views/finance.js', 'financeView'],
  announcements: ['./views/people.js', 'announcementsView'],
  programmes: ['./views/programmes.js', 'programmesView'],
  reports: ['./views/reports.js', 'reportsView'],
  staff: ['./views/people.js', 'staffView'],
  settings: ['./views/settings.js', 'settingsView'],
};
async function loadView(t) {
  const [path, exportName] = VIEW_MODULES[t];
  const mod = await import(path);
  return mod[exportName];
}
// Sidebar section labels (HotspotHub-style uppercase "nav-title" group headers).
// "Money", not "Finance": a group header reading "Finance" right above a tab labelled
// "Finance" broke a `nav >> text=Finance` lookup in e2e/walkthrough.py (two matches) — and
// looked redundant to a person reading the sidebar, too.
const GROUP = { dashboard: 'Main', services: 'Main', members: 'People', ministries: 'People', attendance: 'People', announcements: 'People', programmes: 'People', staff: 'People', finance: 'Money', reports: 'Money', settings: 'System' };

// A background sync's render() rebuilds the current tab's content from scratch — fine for most
// views, but one that keeps a live form directly in the page rather than tucked inside a
// separate modal (Members' own inline giving-entry form, notes, etc. — see members.js's detail
// pane) would have any not-yet-submitted typing wiped out from under the person mid-keystroke,
// since a modal lives outside #app and was never touched by this, but an inline pane is part of
// #app and gets rebuilt like everything else. sync() below checks this at each of its own two
// render() calls (not just once when it's first triggered), since the person can easily start
// typing in the gap between them — sync() itself still runs and still reaches the server either
// way, it just skips the *visible* re-render while they're mid-edit.
// Deliberately not limited to INPUT/TEXTAREA/SELECT: clicking "Record giving" itself moves focus
// to that <button> for a moment before its submit handler reads the form (mousedown focuses the
// button before the click/submit events fire), so a render landing in that narrow gap would wipe
// the not-yet-read amount out from under the click. Any focused element inside #app means the
// person is mid-interaction with something there, not necessarily mid-typing.
//
// That activeElement check alone still misses the same race on a phone: real iOS Safari doesn't
// move focus to a tapped <button>/<a> the way a mouse click does on desktop, so a render landing
// between touchstart and the click that follows isn't caught by it there. pointerDownInApp is a
// second, browser-agnostic signal for the same "mid-gesture" window — set the instant a finger
// (or a mouse button) goes down anywhere in #app, cleared once the resulting click has had its
// chance to run (or, if a click never comes — a drag, a cancelled tap — after a short timeout so
// it can't get stuck true forever).
let pointerDownInApp = false;
const markGestureStart = (e) => {
  if (!e.target.closest?.('#app')) return;
  pointerDownInApp = true;
  setTimeout(() => { pointerDownInApp = false; }, 400);
};
addEventListener('pointerdown', markGestureStart, true);
addEventListener('touchstart', markGestureStart, true);
addEventListener('click', () => { pointerDownInApp = false; }, true);

const isEditingPage = () => {
  const el = document.activeElement;
  return pointerDownInApp || (!!el && el !== document.body && !!el.closest('#app'));
};

// While signing in, the button shows how many records have come down so far: on a new PC (or after
// restoring a backup) the church's whole record is copied into the app once, which for a large
// church with years of records takes a while, and a button that just says "Signing in…" looks stuck.
let onPulled = null;
const showPulled = (btn) => { onPulled = (n) => { if (n < 2000) return; btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ` Getting the church's records ready… ${n.toLocaleString()} so far`); }; };
async function sync({ quiet = true } = {}) {
  // The desktop edition's server is on this same PC, so "no internet" never means it can't sync.
  if (syncing || (!isLocalEdition && !navigator.onLine) || !(await repo.user())) return;
  const errorBefore = lastError;
  syncing = true; lastError = '';
  if (!quiet) progress.start(); // only an explicit "Sync now" -- the automatic once-a-minute sync stays invisible
  // Skip re-rendering (but let the sync itself still run and still reach the server) while the
  // person has a form field focused in the page — see isEditingPage() above for why. Only for
  // the *quiet*, automatic path: an explicit "Sync now" click always shows its own result.
  // The automatic once-a-minute sync used to redraw the whole screen twice (before and after),
  // replaying the fade-in each time, which showed as the screen "flashing". Now a quiet sync redraws
  // only when something actually changed (new records arrived, or the error state changed), and
  // without the fade. An explicit "Sync now" still redraws before and after, so its spinner shows.
  let changed = !quiet;
  const maybeRender = () => { if (!quiet) render(); else if (changed && !isEditingPage()) render({ background: true }); };
  if (!quiet) render();
  try {
    const r = await repo.sync({ onProgress: (n) => onPulled?.(n) });
    if (r.pulled || r.pushed || r.rejected || r.conflicted) changed = true;
    if (r.rejected) toast(`${r.rejected} change${r.rejected > 1 ? 's were' : ' was'} not accepted — you may not have permission. Use Settings → Re-download data to refresh.`, 'err');
    if (r.conflicted) toast(`${r.conflicted} change${r.conflicted > 1 ? 's were' : ' was'} overtaken by an edit from another device — the newer version was kept.`, 'err');
  } catch (e) {
    if (e.status === 401) { toast('Session expired — please sign in again.', 'err'); await repo.logout(); setTab(null); changed = true; }
    else if (!quiet) toast('Could not reach the server. Your changes are safe on this device.', 'err');
    lastError = e.status === 401 ? '' : 'Server unreachable';
  }
  syncing = false;
  if (lastError !== errorBefore) changed = true;
  maybeRender();
  if (!quiet) progress.done();
}

// The top-bar search: searches across every named thing the signed-in role can actually open
// (members, ministries, programmes, notices — not raw finance/attendance records, which
// aren't really "named" and are better found from inside Finance/Attendance's own filters),
// and shows a live dropdown of matches as soon as there's text, instead of only ever jumping
// to Members. It manages its own dropdown state via direct DOM updates rather than calling the
// app's render() on every keystroke — a full render() would rebuild the input and drop focus/
// the cursor position after every character typed.
function globalSearchBar(tabs, members, ministries, programmes, notices) {
  const canSearch = { members: tabs.includes('members'), ministries: tabs.includes('ministries'),
    programmes: tabs.includes('programmes'), announcements: tabs.includes('announcements') };
  if (!Object.values(canSearch).some(Boolean)) return null; // this role has nothing here to search (e.g. treasurer)

  const results = h('div', { class: 'topsearch-results' });
  results.style.display = 'none';
  const setOpen = (open) => { results.style.display = open ? '' : 'none'; };

  const runSearch = (raw) => {
    const q = raw.trim().toLowerCase();
    if (!q) return setOpen(false);
    const groups = [];
    if (canSearch.members) {
      const hits = members.filter((m) => `${m.name} ${m.phone ?? ''} ${m.phone2 ?? ''} ${m.email ?? ''}`.toLowerCase().includes(q)).slice(0, 4)
        .map((m) => ({ primary: m.name, secondary: m.phone || m.email || m.status,
          onSelect: () => { pendingMemberQuery = m.name; setTab('members'); render(); } }));
      if (hits.length) groups.push({ type: 'members', label: 'Members', items: hits });
    }
    if (canSearch.ministries) {
      const hits = ministries.filter((m) => (m.name ?? '').toLowerCase().includes(q)).slice(0, 3)
        .map((m) => ({ primary: m.name, secondary: `${members.filter((x) => x.ministryIds?.includes(m.id)).length} members`,
          onSelect: () => { setTab('ministries'); render(); } }));
      if (hits.length) groups.push({ type: 'ministries', label: 'Ministries', items: hits });
    }
    if (canSearch.programmes) {
      const hits = programmes.filter((p) => `${p.name} ${p.location ?? ''}`.toLowerCase().includes(q)).slice(0, 3)
        .map((p) => ({ primary: p.name, secondary: p.location ? `${fmtDate(p.date)} · ${p.location}` : fmtDate(p.date),
          onSelect: () => { setTab('programmes'); render(); } }));
      if (hits.length) groups.push({ type: 'programmes', label: 'Programmes', items: hits });
    }
    if (canSearch.announcements) {
      const hits = notices.filter((n) => `${n.text ?? ''} ${n.author ?? ''}`.toLowerCase().includes(q)).slice(0, 3)
        .map((n) => ({ primary: n.text.length > 64 ? `${n.text.slice(0, 64)}…` : n.text, secondary: `${n.author} · ${fmtDate(n.date)}`,
          onSelect: () => { setTab('announcements'); render(); } }));
      if (hits.length) groups.push({ type: 'announcements', label: 'Notices', items: hits });
    }
    if (!groups.length) { results.replaceChildren(h('div', { class: 'topsearch-empty' }, `No matches for "${raw.trim()}"`)); return setOpen(true); }
    results.replaceChildren(...groups.flatMap((g) => [
      h('div', { class: 'topsearch-group' }, g.label),
      ...g.items.map((it) => h('div', { class: 'topsearch-result', tabindex: 0,
        onmousedown: (e) => e.preventDefault(), // fires before the input's blur, so the click below still lands
        onclick: () => { setOpen(false); input.value = ''; it.onSelect(); } },
        h('span', { class: 'ico' }, icon(ICON[g.type], { size: 14 })),
        h('div', {}, h('b', {}, it.primary), it.secondary && h('div', { class: 'hint' }, it.secondary)))),
    ]));
    setOpen(true);
  };

  let debounceT;
  const input = h('input', { name: 'q', type: 'search', placeholder: matchMedia('(max-width: 760px)').matches ? 'Search everything' : isLocalEdition ? 'Search everything  (Ctrl+K)' : 'Search members, ministries, programmes, notices…', 'aria-label': 'Search everything',
    oninput: (e) => { clearTimeout(debounceT); const v = e.target.value; debounceT = setTimeout(() => runSearch(v), 150); },
    onfocus: (e) => { if (e.target.value.trim()) runSearch(e.target.value); },
    onkeydown: (e) => { if (e.key === 'Escape') { setOpen(false); e.target.blur(); } },
    onblur: () => setTimeout(() => setOpen(false), 120) }); // small delay so a result's onmousedown still gets to run first
  const form = h('form', { class: 'topsearch', onsubmit: (e) => {
    e.preventDefault(); const q = input.value.trim(); if (!q) return;
    // Enter with nothing picked from the dropdown falls back to the old "search members" jump —
    // the one category with its own in-page search/filter to land the query on.
    if (canSearch.members) { pendingMemberQuery = q; setTab('members'); render(); }
  } }, icon('search', { size: 15 }), input);
  return h('div', { class: 'topsearch-wrap' }, form, results);
}

// ---- notification bell: a short, deliberately narrow list of things that actually need a
// look — never a duplicate of the dashboard's own "recent activity" feed, which is a log of
// what already happened. Computed fresh on every render from data fetched for this alone
// (attendance/pledges/transactions, gated by role the same way dashboard.js gates its own
// widgets) plus members/programmes the top bar was already loading.
//
// Read/dismissed state: each item gets a stable `key` built from what it's actually about
// (which member(s), which programme, how many days out — see below), not just its category.
// Reading one (clicking it, or its own × ) stores that key in localStorage so it stays gone —
// but only until the key itself changes: a birthday's key carries the date, so it comes back
// next year; a programme/pledge's key carries the days-remaining, so a dismissed "3 days to
// go" doesn't also swallow "tomorrow"; a visitor/absent-member group's key is the exact set of
// member ids, so dismissing "2 visitors to follow up" doesn't hide a THIRD visitor who shows up
// later. Keys no longer produced (resolved, expired, or changed) are pruned from storage below
// so it never grows without bound.
const NOTIF_DISMISSED_KEY = 'dismissedNotifications';
function loadDismissedNotifications() {
  try { return new Set(JSON.parse(localStorage.getItem(NOTIF_DISMISSED_KEY) || '[]')); } catch { return new Set(); }
}
function markNotificationRead(key) {
  const set = loadDismissedNotifications(); set.add(key);
  try { localStorage.setItem(NOTIF_DISMISSED_KEY, JSON.stringify([...set])); } catch {}
}

function buildNotifications({ user, members, attendance, programmes, pledges, tx }) {
  const raw = [];
  if (user.role !== 'treasurer') { // treasurer's tabs have no Members/Attendance/Programmes to point at anyway
    const todayMD = today().slice(5); // 'MM-DD', for a birthday match regardless of year
    const birthdays = members.filter((m) => m.birthday && m.birthday.slice(5) === todayMD);
    if (birthdays.length) raw.push({ key: `birthday:${todayMD}`, ic: 'cake', text: `Birthday today: ${birthdays.map((m) => m.name).join(', ')}`, tab: 'members', members: { ids: birthdays.map((m) => m.id), label: 'Birthdays today', kind: 'birthday' } });
    // Birthdays coming in the next 7 days, a week ahead (today's stay as their own item above).
    const t0 = new Date(`${today()}T00:00:00`);
    const soon = members.filter((m) => /^\d{4}-\d{2}-\d{2}$/.test(m.birthday ?? '')).map((m) => {
      let next = new Date(t0.getFullYear(), Number(m.birthday.slice(5, 7)) - 1, Number(m.birthday.slice(8, 10)));
      if (next < t0) next = new Date(t0.getFullYear() + 1, next.getMonth(), next.getDate());
      return { m, next, days: Math.round((next - t0) / 86_400_000) };
    }).filter((x) => x.days >= 1 && x.days <= 7).sort((a, b) => a.days - b.days);
    if (soon.length) {
      const when = (x) => (x.days === 1 ? 'tomorrow' : `${x.next.toLocaleDateString(undefined, { weekday: 'short' })} ${x.next.getDate()} ${x.next.toLocaleDateString(undefined, { month: 'short' })}`);
      raw.push({ key: `birthday-soon:${soon.map((x) => `${x.m.id}@${x.next.getMonth()}-${x.next.getDate()}`).join(',')}`, ic: 'cake',
        text: `Birthday${soon.length === 1 ? '' : 's'} this week: ${soon.slice(0, 3).map((x) => `${x.m.name} (${when(x)})`).join(', ')}${soon.length > 3 ? ` and ${soon.length - 3} more` : ''}`,
        tab: 'members', members: { ids: soon.map((x) => x.m.id), label: 'Birthdays this week', kind: 'birthday-soon' } });
    }
    const visitors = members.filter((m) => m.status === 'visitor');
    if (visitors.length) raw.push({ key: `visitors:${visitors.map((m) => m.id).sort().join(',')}`, ic: 'members', text: `${visitors.length} visitor${visitors.length === 1 ? '' : 's'} to follow up`, tab: 'members', members: { status: 'visitor' } });
    // Same "missed the last 3 services" rule as the dashboard's own list (dashboard.js) — only
    // once there are at least 3 whole-church records to judge attendance against.
    const church = attendance.filter((a) => !a.ministryId).sort((a, b) => b.date.localeCompare(a.date));
    const recentThree = church.slice(0, 3);
    if (recentThree.length === 3) {
      const absent = members.filter((m) => m.status === 'member' && attendance.some((a) => inIds(a.presentIds, m.id)) && !recentThree.some((a) => inIds(a.presentIds, m.id)));
      if (absent.length) raw.push({ key: `absent:${absent.map((m) => m.id).sort().join(',')}`, ic: 'attendance', text: `${absent.length} member${absent.length === 1 ? '' : 's'} missed the last 3 services`, tab: 'attendance' });
    }
    for (const p of programmes) {
      const days = daysUntil(nextOccurrence(p.date, p.recurring));
      if (days >= 0 && days <= 3) raw.push({ key: `programme:${p.id}:${days}`, ic: 'calendar', text: `${p.name} — ${countdownLabel(days)}`, tab: 'programmes' });
    }
  }
  for (const p of pledges) {
    if (!p.endDate) continue;
    const days = daysUntil(new Date(p.endDate + 'T00:00:00'));
    if (days < 0 || days > 14) continue;
    const paid = sum(tx.filter((t) => t.pledgeId === p.id), (t) => t.amount);
    if (paid < p.amount) raw.push({ key: `pledge:${p.id}:${days}`, ic: 'finance', text: `${p.title} pledge due ${fmtDate(p.endDate)} — ${money(p.amount - paid)} left`, tab: 'finance' });
  }
  const dismissed = loadDismissedNotifications();
  const stillCurrent = new Set(raw.map((it) => it.key));
  const stillNeeded = new Set([...dismissed].filter((k) => stillCurrent.has(k)));
  if (stillNeeded.size !== dismissed.size) { try { localStorage.setItem(NOTIF_DISMISSED_KEY, JSON.stringify([...stillNeeded])); } catch {} }
  return raw.filter((it) => !stillNeeded.has(it.key));
}

// A native <details>/<summary> disclosure rather than hand-rolled open/close state — it needs
// no outside-click handling of its own, and every navigation already triggers a full render()
// that rebuilds this element from scratch (closed, since a fresh element has no `open`
// attribute), so it never has to be closed explicitly after a click. Reading an item (its row,
// or its own ×) marks it read and calls rerender — the badge and list both update from that
// same rebuild, since buildNotifications() re-filters against the just-updated dismissed set.
function notificationBell(items, go, rerender) {
  // A bell item about particular people opens Members showing just them (see showMembersFiltered).
  const readAndGo = async (it) => { markNotificationRead(it.key); if (it.members) (await import('./views/members.js')).showMembersFiltered(it.members); go(it.tab); };
  const readOnly = (it) => { markNotificationRead(it.key); rerender(); };
  const rows = items.length
    ? items.map((it) => h('div', { class: 'notif-item click', onclick: () => readAndGo(it) },
        h('span', { class: 'ico' }, icon(it.ic, { size: 15 })), h('span', { class: 'notif-text' }, it.text),
        h('button', { type: 'button', class: 'notif-dismiss', title: 'Mark as read', 'aria-label': 'Mark as read',
          onclick: (e) => { e.stopPropagation(); readOnly(it); } }, icon('close', { size: 12 }))))
    : [h('p', { class: 'hint notif-empty' }, 'Nothing needs your attention right now.')];
  return h('details', { class: 'notif-bell' },
    h('summary', { 'aria-label': items.length ? `${items.length} notifications` : 'Notifications' },
      icon('bell', { size: 18 }), items.length > 0 && h('span', { class: 'notif-badge' }, items.length > 9 ? '9+' : String(items.length))),
    h('div', { class: 'notif-dropdown' },
      h('div', { class: 'notif-dropdown-head' }, h('span', { class: 'notif-dropdown-title' }, 'Needs a look'),
        items.length > 0 && h('button', { type: 'button', class: 'notif-clear', onclick: () => { items.forEach((it) => markNotificationRead(it.key)); rerender(); } }, 'Mark all read')),
      ...rows));
}

// background: a redraw nobody asked for (the automatic sync bringing in new records) -- drawn in place
// with no fade-in, so the screen doesn't visibly blink.
let quietRedraw = false;
// arriving: this draw is the first of a screen (the app just opened, someone signed in, or a different
// tab was picked). Only then do the Home numbers count up and the bars and rings fill in -- not on a
// save or a background sync redrawing the same screen, where it would just be distracting.
let arriving = true;
async function render({ background = false } = {}) {
  quietRedraw = background;
  const nav = navPending; navPending = false;
  if (nav) arriving = true;
  if (nav) progress.start();
  try { return await renderScreen(); } finally { if (nav) progress.done(); }
}

async function renderScreen() {
  const id = ++renderId;
  // Read these now: a background sync can start its own render while this one is still fetching,
  // and must not change how THIS draw looks (fade or no fade, arrival effects or not).
  const quiet = quietRedraw, arrive = arriving && !quiet;
  const user = await repo.user();
  if (!user) {
    arriving = true; // whoever signs in next gets their Home drawn as a fresh arrival
    // Signed out (by the person, or by the app): no pop-up from the session that ended stays on top of
    // the sign-in screen. Pop-ups live outside #app (see modal() in ui.js), so they are closed here.
    document.querySelectorAll('.backdrop').forEach((b) => b.remove());
    document.body.classList.remove('printing-modal');
    // A password-reset email links back here as /?resetToken=... — caught before the normal
    // login screen so following that link works the same whether or not this device happens to
    // already have a stale/expired session lying around.
    const resetToken = new URLSearchParams(location.search).get('resetToken');
    return resetToken ? renderResetPassword(resetToken) : renderLogin();
  }
  const tabs = TABS[user.role];
  // A role's first screen: Home, or a ministry leader's own ministry (their menu starts with Services).
  if (!tabs.includes(tab)) setTab(tabs.includes('dashboard') ? 'dashboard' : tabs.includes('ministries') ? 'ministries' : tabs[0]);
  // programmes/notices are only pulled for the top-bar search when the signed-in role can
  // actually open those tabs — same gating the search dropdown itself uses below, so a role
  // like treasurer (no Programmes/Notices tab) never even fetches records it can't navigate to.
  // The notification bell's own extra reads (attendance/pledges/transactions) are gated the
  // same way dashboard.js gates its own widgets — a treasurer has no Members/Attendance tab
  // to point at, and pledges/transactions are only ever relevant to a finance role.
  const wantsPeopleNotif = user.role !== 'treasurer';
  const wantsFinanceNotif = ['owner', 'admin', 'treasurer'].includes(user.role);
  const [ministries, members, households, pending, settingsList, programmes, notices, attendanceForNotif, pledgesForNotif, txForNotif] = await Promise.all([
    repo.list('ministries'), repo.list('members'), repo.list('households'), repo.pending(), repo.list('settings'),
    tabs.includes('programmes') ? repo.list('programmes') : [],
    tabs.includes('announcements') ? repo.list('messages') : [],
    wantsPeopleNotif ? repo.list('attendance') : [],
    wantsFinanceNotif ? repo.list('pledges') : [],
    wantsFinanceNotif ? repo.list('transactions') : [],
  ]);
  const churchSettings = settingsList.find((s) => s.id === 'church') ?? {};
  applyBrand(churchSettings.brandColor); // the church's chosen colours (Settings -> Church -> Colour theme)
  const notifItems = buildNotifications({ user, members, attendance: attendanceForNotif, programmes, pledges: pledgesForNotif, tx: txForNotif });
  // go(tab, ministryId) both switches screens and — for the 'attendance'/'finance' sub-buttons
  // on a ministry's card/detail view — carries which ministry that screen should open already
  // filtered to, the same way a dashboard tile just switches tabs with go(tab) alone.
  const ctx = { repo, user, ministries, members, households, rerender: render, sync: () => sync({ quiet: false }),
    go: (t, ministryId) => { if (ministryId !== undefined) pendingMinistryId = ministryId; setTab(t); render(); },
    // Home's quick actions: open a screen and start its main job straight away (the element marked
    // data-quick="<key>" on that screen: a button is pressed, a text box gets the cursor).
    quick: (t, key) => { setTab(t); render().then(() => {
      if (key.startsWith('reveal:')) return revealInSettings(key.slice(7)); // e.g. Home's "Open backups" card
      const el = document.querySelector(`[data-quick="${key}"]`); if (!el) return; if (el.matches('textarea, input')) el.focus(); else el.click(); }); },
    // Home's shortcuts (Take attendance, Record giving, Add member, Post notice): the job's pop-up opens
    // right over Home, blurred behind it, and saving it brings you back to Home. The screen the job
    // belongs to is only built out of sight to open its form; go there yourself to see the list.
    popup: async (t, key) => {
      if (!tabs.includes(t)) return;
      let wrap = null;
      const back = async () => { wrap?.close(); await render(); };
      try {
        const viewFn = await loadView(t);
        const view = await viewFn({ ...ctx, rerender: back, go: (x, y) => { wrap?.close(); ctx.go(x, y); }, initialQuery: '', initialMinistryId: '' });
        const el = view.querySelector?.(`[data-quick="${key}"]`);
        if (!el) return ctx.quick(t, key);
        if (el.matches('textarea, input')) { // a form that sits on its page (Post notice): shown in a pop-up of its own
          const form = el.closest('form') ?? el;
          wrap = modal(POPUP_TITLE[key] ?? 'New', form, { wide: true });
          setTimeout(() => el.focus(), 60);
        } else el.click();
      } catch (e) { console.error(e); ctx.quick(t, key); }
    },
    tabs,
    initialQuery: tab === 'members' ? pendingMemberQuery : '', initialMinistryId: (tab === 'attendance' || tab === 'finance') ? pendingMinistryId : '' };
  pendingMemberQuery = ''; pendingMinistryId = '';
  // Offline edition: the licence (or 30-day trial). Once it has ended nothing new can be saved, and
  // everyone sees why; admins also see the trial days left and a reminder 30 days before the end.
  const licence = isLocalEdition ? await repo.licence().catch(() => null) : null;
  repo.setReadOnly(licence && !licence.canWrite
    ? 'The ChurchFlow licence for this church has ended, so nothing new can be saved. Records can still be opened, printed and exported. Ask Joey Studios (0547580808) for a new key.' : null);
  let view;
  try { const viewFn = await loadView(tab); view = await viewFn(ctx); } catch (e) { console.error(e); view = h('div', { class: 'card' }, h('p', { class: 'err' }, 'Something went wrong showing this screen.'), h('pre', { class: 'hint' }, String(e.message))); }
  if (id !== renderId) return; // a newer render started while this one was loading
  const status = isLocalEdition ? h('div', { class: 'status' }) // desktop: the status lives in the bottom status bar instead
    : h('div', { class: 'status', role: 'status' }, h('span', { class: online ? 'dot' : 'dot off' }),
    !online ? 'Offline — changes are saved on this device' : syncing ? 'Syncing…' : lastError || 'Online',
    pending ? ` · ${pending} waiting to sync` : ' · all saved');
  // Shared by the sidebar's Sign out and the account menu's.
  const signOut = async () => {
    if (isLocalEdition) await sync(); // make sure everything is saved to this PC's records first
    else if (pending && !confirm(`${pending} changes haven't synced yet. They'll be kept if you sign back into this church on this device, but lost if a different church signs in here first. Sign out anyway?`)) return;
    await repo.logout(); setTab(null); render();
  };
  const topBar = [status];
  const searchBar = globalSearchBar(tabs, members, ministries, programmes, notices);
  if (searchBar) topBar.push(searchBar);
  topBar.push(notificationBell(notifItems, (t) => ctx.go(t), ctx.rerender));
  // Your name/avatar opens a small account menu (profile, password, light/dark, Settings, sign out)
  // instead of jumping straight to Settings. Every role can reach Settings (see TABS above), so each
  // item is safe whoever is signed in. Same <details> menu as elsewhere: the outside-click handler at
  // the bottom of this file closes it.
  const openSettingsAt = (id) => { setTab('settings'); render().then(() => { if (id) revealInSettings(id); }); };
  const dark = getTheme() === 'dark';
  const acct = h('details', { class: 'menu account-menu' });
  const acctItem = (label, ico, onclick, danger = false) => h('button', { type: 'button', class: `menu-item ${danger ? 'danger' : ''}`,
    onclick: () => { acct.removeAttribute('open'); onclick(); } }, icon(ico, { size: 15 }), label);
  acct.append(
    h('summary', { class: 'account click', title: 'Your account' },
      avatar(user.name, user.photo, 34), h('div', { class: 'who' }, h('b', {}, user.name), h('small', {}, roleLabel(user.role))),
      icon('chevronDown', { size: 14, cls: 'account-caret' })),
    h('div', { class: 'menu-dropdown account-dropdown' },
      h('div', { class: 'account-card' }, avatar(user.name, user.photo, 42),
        h('div', { class: 'account-card-who' }, h('b', {}, user.name), h('small', {}, user.email), h('span', { class: 'pill' }, roleLabel(user.role)))),
      acctItem('My profile', 'members', () => openSettingsAt('my-profile')),
      acctItem('Change password', 'lock', () => openSettingsAt('my-password')),
      acctItem(dark ? 'Light mode' : 'Dark mode', dark ? 'sun' : 'moon', () => withColourFade(async () => { setTheme(dark ? 'light' : 'dark'); await render(); })),
      acctItem('Settings', 'settings', () => openSettingsAt(null)),
      h('div', { class: 'menu-sep' }),
      acctItem('Sign out', 'signout', () => signOut(), true)));
  topBar.push(acct);
  // While a sync is running the button shows a spinner and is disabled (it also can't stack a
  // second sync -- sync() itself bails if one is already in progress).
  if (!isLocalEdition) topBar.push(h('button', { class: `btn ghost sm${syncing ? ' busy' : ''}`, disabled: syncing, onclick: () => sync({ quiet: false }) },
    syncing ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : icon('sync', { size: 16 }), syncing ? 'Syncing…' : 'Sync now'));
  // one uppercase "nav-title" header per group, only where the group actually changes —
  // this keeps role-specific tab lists (which may skip a group entirely) from showing an
  // empty or duplicate section header.
  // Finance, Ministries and Services open a list underneath (an arrow beside them): Finance's tabs, each
  // ministry, each weekly service and any special week still to come. Clicking one goes straight there.
  // Open/closed is remembered per computer; a section opens by itself the first time you are on it.
  let navState = {};
  try { navState = JSON.parse(localStorage.getItem('navOpen') || '{}') || {}; } catch { navState = {}; }
  const saveNavState = () => { try { localStorage.setItem('navOpen', JSON.stringify(navState)); } catch { /* fine */ } };
  const SUBS = {};
  if (tabs.includes('finance')) {
    const fin = await import('./views/finance.js');
    const list = fin.financeTabsFor(user, churchSettings);
    if (list.length > 1) SUBS.finance = { items: list.map((x) => ({ key: x.key, label: x.label })), current: tab === 'finance' ? fin.currentFinanceTab() : null, now: () => fin.currentFinanceTab(), open: (k) => fin.setFinanceTab(k) };
  }
  if (tabs.includes('ministries') && ministries.length) {
    const mod = await import('./views/ministries.js');
    // Main ministries in name order, each followed by its sub-ministries (indented).
    const byName2 = (a, b) => (a.name ?? '').localeCompare(b.name ?? '');
    const ids = new Set(ministries.map((m) => m.id));
    const isSub = (m) => m.parentId && ids.has(m.parentId);
    const ordered = ministries.filter((m) => !isSub(m)).sort(byName2).flatMap((m) => [m, ...ministries.filter((x) => x.parentId === m.id).sort(byName2)]);
    SUBS.ministries = { items: ordered.map((m) => ({ key: m.id, label: m.name, child: isSub(m) })),
      current: tab === 'ministries' ? mod.currentMinistryId() : null, now: () => mod.currentMinistryId(), open: (id) => mod.openMinistryPage(id) };
  }
  if (tabs.includes('reports')) {
    const rep = await import('./views/reports.js');
    const list = rep.reportSectionsFor(user);
    if (list.length > 1) SUBS.reports = { items: list, current: tab === 'reports' ? rep.currentReportsSection() : null, now: () => rep.currentReportsSection(), open: (k) => rep.setReportsSection(k) };
  }
  if (tabs.includes('services')) {
    const all = await repo.list('services').catch(() => []);
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayIso = today();
    const items = [
      ...all.filter((x) => x.kind === 'special' && x.active !== false && x.to >= todayIso).sort((a, b) => a.from.localeCompare(b.from))
        .map((x) => ({ key: x.id, label: x.name, note: x.from <= todayIso ? (x.from === x.to ? 'Today' : 'On now') : 'Special' })),
      ...all.filter((x) => x.kind !== 'special' && DAYS.includes(x.day)).sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || (a.start ?? '99').localeCompare(b.start ?? '99'))
        .map((x) => ({ key: x.id, label: x.name, note: x.day.slice(0, 3), paused: x.active === false })),
    ];
    if (items.length) {
      const mod = await import('./views/services.js');
      SUBS.services = { items, current: tab === 'services' ? mod.currentServiceId() : null, now: () => mod.currentServiceId(), open: (id) => mod.openServicePage(id) };
    }
  }

  // A tab or page opened from inside the screen (the Printables tab on Reports, a service's page) moves
  // the side menu's highlight too: after any click the open sub-item is looked up again.
  subNavSync = () => {
    const sub = SUBS[tab]; if (!sub?.now) return;
    const cur = sub.now();
    document.querySelectorAll(`nav .nav-group[data-tab="${tab}"] .nav-sub button[data-key]`).forEach((b) => b.classList.toggle('on', b.dataset.key === String(cur)));
  };
  let lastGroup = null;
  const navItems = [];
  for (const t of tabs) {
    if (SIDEBAR_HIDDEN.includes(t)) continue; // still a real, reachable tab — just not a top-level nav link (see SIDEBAR_HIDDEN)
    if (GROUP[t] !== lastGroup) { navItems.push(h('div', { class: 'nav-title' }, GROUP[t])); lastGroup = GROUP[t]; }
    const sub = SUBS[t];
    const goTop = async () => { if (t === 'ministries') (await import('./views/ministries.js')).closeMinistryPage(); if (t === 'services') (await import('./views/services.js')).closeServicePage();
      if (t === 'finance' && t !== tab) (await import('./views/finance.js')).setFinanceTab('transactions');
      setTab(t); render(); }; // the name only opens the screen; its arrow alone opens or closes the list
    if (!sub) {
      navItems.push(h('button', { class: t === tab ? 'on' : '', onclick: goTop }, h('span', { class: 'ico' }, icon(ICON[t])), h('span', {}, LABEL[t])));
      continue;
    }
    const expanded = navState[t] ?? false; // closed until its arrow is clicked
    const list = h('div', { class: 'nav-sub', hidden: !expanded }, sub.items.map((it) => h('button', { type: 'button', 'data-key': it.key, class: `${t === tab && sub.current === it.key ? 'on' : ''} ${it.paused ? 'paused' : ''} ${it.child ? 'child' : ''}`.trim(), title: it.label,
      onclick: () => { sub.open(it.key); window.scrollTo(0, 0); setTab(t); render(); } },
      h('span', { class: 'nav-sub-label' }, it.label), it.note && h('small', {}, it.note))));
    // The arrow only opens or closes the list (in place, without redrawing the page); the name itself goes to the screen.
    const caret = h('span', { class: `nav-caret ${expanded ? 'open' : ''}`, role: 'button', tabindex: '0', 'aria-label': `${expanded ? 'Hide' : 'Show'} ${LABEL[t]} list`, 'aria-expanded': String(expanded),
      onclick: (e) => { e.stopPropagation(); const open = list.hidden; list.hidden = !open; caret.classList.toggle('open', open); caret.setAttribute('aria-expanded', String(open)); navState[t] = open; saveNavState(); },
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); caret.click(); } } }, icon('chevronDown', { size: 15 }));
    navItems.push(h('div', { class: 'nav-group', 'data-tab': t },
      h('button', { class: t === tab ? 'on' : '', onclick: goTop }, h('span', { class: 'ico' }, icon(ICON[t])), h('span', { class: 'nav-label' }, LABEL[t]), caret),
      list));
  }
  // Phone's own bottom tab bar (see .mobile-tabbar in style.css) — capped at four primary tabs
  // plus a "More" panel for whatever's left, rather than the sidebar's full button list laid
  // sideways: that scrolled horizontally, and reset back to the start on every navigation, so
  // reaching (or re-tapping) anything past the first few meant swiping across again each time.
  // Which four count as "primary" is role-aware: MOBILE_PRIMARY_PRIORITY is filled in first,
  // skipping any a role doesn't have (a leader has no Home/dashboard tab, say), then topped up
  // from that role's own remaining tabs, in their usual order, until there are four (or the
  // role simply doesn't have four tabs to begin with) — everything left over goes into "More".
  const tabsVisible = tabs.filter((t) => !SIDEBAR_HIDDEN.includes(t));
  const primarySet = new Set(tabsVisible.filter((t) => MOBILE_PRIMARY_PRIORITY.includes(t)));
  for (const t of tabsVisible) { if (primarySet.size >= 4) break; primarySet.add(t); }
  const mobilePrimary = tabsVisible.filter((t) => primarySet.has(t));
  const mobileOverflow = tabsVisible.filter((t) => !primarySet.has(t));
  const mobileNavBtn = (t, extraOnclick) => h('button', { type: 'button', class: t === tab ? 'on' : '',
    onclick: (e) => { extraOnclick?.(e); setTab(t); render(); } }, h('span', { class: 'ico' }, icon(ICON[t], { size: 19 })), h('span', {}, LABEL[t]));
  const mobileTabbar = h('nav', { class: 'mobile-tabbar noprint' },
    mobilePrimary.map((t) => mobileNavBtn(t)),
    mobileOverflow.length > 0 && h('details', { class: 'mobile-more' },
      h('summary', {}, h('span', { class: 'ico' }, icon('more', { size: 19 })), h('span', {}, 'More')),
      h('div', { class: 'mobile-more-sheet' }, mobileOverflow.map((t) =>
        mobileNavBtn(t, (e) => e.currentTarget.closest('details')?.removeAttribute('open'))))));
  // The logo sits plain in its slot by default (see .brand-mark in style.css); a background
  // box is only added, after the fact, if fitLogoToBackground finds the logo's own colours
  // would otherwise blend into the sidebar. No logo set → the generic church icon keeps its
  // usual teal box (the 'icon' class) regardless.
  const brandMark = h('span', { class: churchSettings.logo ? 'brand-mark' : 'brand-mark icon' },
    churchSettings.logo ? h('img', { src: churchSettings.logo, alt: '' }) : icon('church', { size: 22 }));
  if (churchSettings.logo) fitLogoToBackground(brandMark, churchSettings.logo, getComputedStyle(document.documentElement).getPropertyValue('--panel'));
  // The sidebar is drawn afresh with the page, so keep where it was scrolled to: picking an item
  // low in a long menu shouldn't jump the menu back to the top.
  const navScroll = root.querySelector('.shell > nav')?.scrollTop || 0;
  root.replaceChildren(h('div', { class: 'shell' },
    h('nav', {}, h('div', { class: 'brand' }, brandMark,
        h('h1', {}, 'The Church', h('span', {}, 'Flow'), h('small', {}, churchSettings.motto || 'Church management'))),
      h('div', { class: 'navlinks' }, navItems),
      // Your name card at the foot of the menu: photo, name and role (opens your profile), with sign-out beside it.
      h('div', { class: 'nav-me' },
        h('button', { type: 'button', class: 'nav-me-who', title: 'My profile', onclick: () => openSettingsAt('my-profile') },
          avatar(user.name, user.photo, 36), h('span', { class: 'nav-me-text' }, h('b', {}, user.name), h('small', {}, roleLabel(user.role)))),
        h('button', { type: 'button', class: 'nav-me-out', title: 'Sign out', 'aria-label': 'Sign out', onclick: signOut }, icon('signout', { size: 18 })))),
    h('main', {}, h('div', { class: 'bar top' }, topBar), licenceBar(licence, user, () => ctx.quick('settings', 'reveal:licence')), h('div', { class: quiet ? '' : arrive ? 'view-enter view-arrive' : 'view-enter' }, view)),
    mobileTabbar,
    isLocalEdition && await desktopStatusBar(user, pending)));
  // A tab chosen while drawing (the role's default screen on first open) is the one just drawn: don't
  // let it count as a fresh navigation for whatever redraws next (e.g. switching dark mode).
  navPending = false;
  if (navScroll) { const n = root.querySelector('.shell > nav'); if (n) n.scrollTop = navScroll; }
  if (arrive) { arriving = false; countUpIn(root.querySelector('.view-arrive')); }
}

// ======================= desktop (offline, one-PC) edition =======================
// Everything below only runs in the offline installer (isLocalEdition): the hosted app and the
// cloud desktop app never reach any of it. It replaces the website-style marketing sign-in with a
// small first-run setup and a plain sign-in, adds a status bar, and gives owners a recovery code
// (a PC with no internet cannot email a "reset your password" link).
const fmtWhen = (ms) => {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today at ${time}`;
  if (new Date(now - 86_400_000).toDateString() === d.toDateString()) return `yesterday at ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
};
let backupInfo = null, backupInfoAt = 0;
async function desktopStatusBar(user, pending) {
  if (['owner', 'admin'].includes(user.role) && Date.now() - backupInfoAt > 15_000) {
    backupInfoAt = Date.now(); // set first, so a failing call isn't retried on every redraw
    try { backupInfo = await repo.backupStatus(); } catch { /* the bar just leaves the backup part out */ }
  }
  repo.churchName().then(setDesktopTitle).catch(() => {});
  const saving = syncing || pending > 0;
  const left = lastError ? 'Church records are not responding' : saving ? 'Saving…' : 'All changes saved on this computer';
  let right = null;
  if (['owner', 'admin'].includes(user.role) && backupInfo) {
    const last = backupInfo.last, failed = last?.results?.some((r) => !r.ok);
    const stale = !last || Date.now() - last.at > 2 * 86_400_000;
    // The USB copy is the one that survives a broken computer, so say so when it is missing or old.
    const driveDays = backupInfo.lastOnDrive ? Math.floor((Date.now() - backupInfo.lastOnDrive) / 86_400_000) : null;
    const driveStale = !!backupInfo.extraDir && (driveDays === null || driveDays >= 7);
    const usbNote = !backupInfo.extraDir ? ' · not on a USB drive yet' : driveStale ? (driveDays === null ? ' · USB drive has no copy yet' : ` · USB copy is ${driveDays} days old`) : '';
    right = h('button', { class: `link ${failed || stale || driveStale ? 'warn' : ''}`, title: 'Open backup settings',
      onclick: () => { setTab('settings'); render().then(() => revealInSettings('backup-card')); } },
      failed ? 'Last backup had a problem — click to check' : (last ? `Last backup: ${fmtWhen(last.at)}` : 'No backup yet — click to back up') + usbNote);
  }
  return h('footer', { class: 'statusbar noprint', role: 'status' },
    h('span', { class: lastError ? 'dot off' : saving ? 'dot busy' : 'dot' }), h('span', {}, left),
    h('span', { class: 'sb-spacer' }), right, h('span', { class: 'sb-ver' }, `v${APP_VERSION}`));
}

const brandRowEl = () => h('div', { class: 'brand-row' }, h('span', { class: 'brand-mark' }, brandLogo()),
  h('div', { class: 'wordmark' }, 'The Church', h('span', {}, 'Flow')));
const COPYRIGHT = `© ${new Date().getFullYear()} Joey Studios. All rights reserved.`;
const desktopFrame = (...body) => root.replaceChildren(h('div', { class: 'login-page desktop-welcome' },
  h('div', { class: 'welcome-col' },
    h('div', { class: 'card login-card' }, brandRowEl(), ...body),
    h('p', { class: 'copyright' }, COPYRIGHT))));
// The native window title follows the church (the desktop shell exposes set_window_title).
let lastTitle = '';
async function setDesktopTitle(churchName) {
  const title = churchName ? `${churchName} — The ChurchFlow` : 'The ChurchFlow';
  if (title === lastTitle) return;
  lastTitle = title;
  try { await window.__TAURI__?.core?.invoke('set_window_title', { title }); } catch { /* title is cosmetic */ }
}
const NO_RECORDS = 'The church records are not responding. Close The ChurchFlow and open it again.';

async function renderDesktopWelcome() {
  setDesktopTitle('');
  let health;
  try { health = await repo.health(); } catch {
    return desktopFrame(h('h1', {}, 'Starting up…'),
      h('p', { class: 'subtitle' }, 'The church records are not ready yet. If this stays on screen, close The ChurchFlow and open it again.'),
      h('p', {}, h('button', { class: 'btn block', onclick: () => render() }, 'Try again')));
  }
  return health.setupNeeded ? drawSetup() : drawSignIn();
}

function drawSignIn() {
  const err = h('div', { class: 'err', role: 'alert' });
  let saved = ''; try { saved = localStorage.getItem('lastEmail') || ''; } catch {}
  const emailInput = h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username', value: saved });
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button:not([type=button])'); btn.disabled = true; err.textContent = '';
    progress.start();
    try {
      await repo.login(emailInput.value.trim(), f.elements.password.value);
      try { localStorage.setItem('lastEmail', emailInput.value.trim()); } catch {}
      showPulled(btn);
      try { await sync(); } finally { onPulled = null; }
      render();
    } catch (ex) {
      err.textContent = isNetworkError(ex) ? NO_RECORDS : ex.status === 401 ? 'Wrong email or password.' : ex.message;
      btn.disabled = false;
    } finally { progress.done(); }
  } },
    h('label', {}, 'Email'), emailInput,
    passwordField('Password', { autocomplete: 'current-password' }), err,
    h('p', { class: 'forgot-link' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openRecovery(emailInput.value.trim()); } }, 'Forgot password?')),
    h('p', {}, h('button', { class: 'btn block' }, 'Sign in')));
  desktopFrame(h('h1', {}, 'Sign in'), h('p', { class: 'subtitle' }, 'Enter your email and password to open the church records.'), f);
  (saved ? f.elements.password : emailInput).focus();
}

// First run on a new PC: three short steps (church, sign-in details, recovery code), then straight
// into the app already signed in.
function drawSetup() {
  const d = { churchName: '', name: '' };
  const dots = (n) => h('div', { class: 'wizard-dots', 'aria-label': `Step ${n} of 3` }, [1, 2, 3].map((i) => h('span', { class: i === n ? 'on' : i < n ? 'done' : '' })));
  const step1 = () => {
    const f = h('form', { onsubmit: (e) => { e.preventDefault(); d.churchName = f.elements.church.value.trim(); d.name = f.elements.name.value.trim(); step2(); } },
      h('label', {}, 'Church name'), h('input', { name: 'church', required: true, value: d.churchName, placeholder: 'e.g. Grace Chapel International' }),
      h('label', {}, 'Your name'), h('input', { name: 'name', required: true, value: d.name, autocomplete: 'name' }),
      h('p', { class: 'hint' }, 'You will be the super admin of the church records on this computer. You can add admins, secretaries and other staff afterwards.'),
      h('p', {}, h('button', { class: 'btn block' }, 'Continue')));
    desktopFrame(dots(1), h('h1', {}, 'Welcome to The ChurchFlow'),
      h('p', { class: 'subtitle' }, "Let's set up your church. It takes about a minute, and everything stays on this computer."), f,
      h('p', { class: 'hint', style: 'text-align:center;margin-top:14px' }, 'Already use The ChurchFlow on another computer? ',
        h('button', { type: 'button', class: 'link', onclick: () => openRestore({ repo, fresh: true, onDone: () => render() }) }, 'Restore from a backup')));
    f.elements.church.focus();
  };
  const step2 = () => {
    const err = h('div', { class: 'err', role: 'alert' });
    const confirmIn = h('input', { name: 'confirm', type: 'password', required: true, autocomplete: 'new-password' });
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const pw = f.elements.password.value;
      if (pw !== confirmIn.value) { err.textContent = "The two passwords don't match."; return; }
      const email = f.elements.email.value.trim();
      const btn = f.querySelector('button:not([type=button])'); btn.disabled = true; progress.start();
      try {
        const { recoveryCode } = await repo.registerLocalChurch({ churchName: d.churchName, name: d.name, email, password: pw });
        try { localStorage.setItem('lastEmail', email); } catch {}
        step3(recoveryCode);
      } catch (ex) { err.textContent = isNetworkError(ex) ? NO_RECORDS : ex.message; btn.disabled = false; }
      finally { progress.done(); }
    } },
      h('label', {}, 'Email (you will sign in with this)'), h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username' }),
      passwordField('Password', { autocomplete: 'new-password', withStrength: true }),
      h('label', {}, 'Type the password again'), confirmIn, err,
      h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn ghost', onclick: step1 }, 'Back'), h('button', { class: 'btn' }, 'Create church')));
    desktopFrame(dots(2), h('h1', {}, 'Create your sign-in'), h('p', { class: 'subtitle' }, `For ${d.churchName}. Use at least 8 characters.`), f);
    f.elements.email.focus();
  };
  const step3 = (code) => {
    const ok = h('input', { type: 'checkbox' });
    const finish = h('button', { class: 'btn block', disabled: true, onclick: async () => { await sync(); render(); } }, 'Finish and open The ChurchFlow');
    ok.onchange = () => { finish.disabled = !ok.checked; };
    desktopFrame(dots(3), h('h1', {}, 'Save your recovery code'),
      h('p', { class: 'subtitle' }, 'If you ever forget your password, this code is how you get back in. It is shown only once.'),
      h('div', { class: 'recovery-code selectable', 'aria-label': 'Recovery code' }, code),
      h('p', { class: 'hint' }, "Write it down or print it, and keep it somewhere safe that is not on this computer — with the church treasurer or in the pastor's file, for example."),
      h('p', { class: 'actions noprint' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => printPage() }, icon('print', { size: 15 }), 'Print'),
        h('button', { type: 'button', class: 'btn ghost', onclick: async () => { try { await navigator.clipboard.writeText(code); toast('Code copied'); } catch { toast('Could not copy — please write it down instead.', 'err'); } } }, 'Copy')),
      h('label', { class: 'check noprint' }, ok, ' I have saved my recovery code'),
      h('p', { class: 'noprint' }, finish));
  };
  step1();
}

function openRecovery(prefill) {
  const emailIn = h('input', { type: 'email', required: true, value: prefill || '', autocomplete: 'username' });
  const codeIn = h('input', { required: true, placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: false, style: 'text-transform:uppercase;letter-spacing:.08em' });
  const err = h('div', { class: 'err', role: 'alert' });
  const body = h('div', {});
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    const btn = form.querySelector('button:not([type=button])'); btn.disabled = true;
    try {
      const r = await repo.recoverPassword(emailIn.value.trim(), codeIn.value, form.elements.password.value);
      body.replaceChildren(h('p', {}, 'Your password has been changed. Here is your NEW recovery code — the old one no longer works. Write it down.'),
        h('div', { class: 'recovery-code selectable' }, r.recoveryCode),
        h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: () => m.close() }, 'Done — back to sign in')));
    } catch (ex) { err.textContent = isNetworkError(ex) ? NO_RECORDS : ex.message; btn.disabled = false; }
  } },
    h('p', {}, 'Enter the email on the super admin account, the recovery code you saved when the church was set up, and a new password.'),
    h('p', { class: 'hint' }, 'Not the super admin? Ask the super admin or an admin to reset your password in Settings → Staff & leaders.'),
    h('label', {}, 'Email'), emailIn, h('label', {}, 'Recovery code'), codeIn,
    passwordField('New password', { autocomplete: 'new-password', withStrength: true }), err,
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Set new password')));
  body.append(form);
  const m = modal('Forgot your password?', body);
  (prefill ? codeIn : emailIn).focus();
}

// The menu bar (File / Edit / Go / Help) lives in the desktop shell (src-tauri/src/lib.rs); choosing
// an item calls this with the item's id.
if (isLocalEdition) {
  window.__cfMenu = async (id) => {
    try {
      if (id.startsWith('go_')) {
        const label = LABEL[id.slice(3)];
        [...document.querySelectorAll('.shell > nav .navlinks button')].find((b) => b.textContent.trim() === label)?.click();
      } else if (id === 'backup_now') {
        if (!(await repo.user())) return toast('Sign in first, then back up.', 'err');
        const r = await repo.runBackup();
        const bad = r.results?.find((x) => !x.ok);
        toast(bad ? `Backup problem: ${bad.error}` : 'Backup saved.', bad ? 'err' : 'ok');
        backupInfoAt = 0; render();
      } else if (id === 'backup_settings') {
        if (!(await repo.user())) return;
        setTab('settings'); render().then(() => revealInSettings('backup-card'));
      } else if (id === 'sign_out') {
        document.querySelector('button.signout')?.click();
      } else if (id === 'help') {
        if (!(await repo.user())) return;
        setTab('settings'); render().then(() => revealInSettings('help-card'));
      } else if (id === 'about') {
        modal('About The ChurchFlow', h('div', {},
          h('p', {}, h('b', {}, 'The ChurchFlow'), ' — offline edition'),
          h('p', { class: 'hint' }, `Version ${APP_VERSION}`),
          h('p', {}, "Your church's records are kept only on this computer, and backed up automatically (see Settings → Backups)."),
          h('p', { class: 'hint' }, COPYRIGHT)));
      }
    } catch (ex) { toast(ex.status === 403 ? 'Only the super admin or an admin can do that.' : ex.message, 'err'); }
  };
}

// Behaviour that makes it feel like installed software rather than a page: no browser right-click
// menu or page zoom, F5 saves instead of reloading, and the usual keyboard shortcuts.
if (isLocalEdition) {
  addEventListener('contextmenu', (e) => { if (!e.target.closest?.('input, textarea, [contenteditable="true"], .selectable')) e.preventDefault(); });
  addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  addEventListener('dragstart', (e) => { if (['IMG', 'A'].includes(e.target.tagName)) e.preventDefault(); });
  addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && ['+', '=', '-', '0'].includes(e.key)) return e.preventDefault();
    if (e.key === 'F5' || (mod && e.key.toLowerCase() === 'r')) { e.preventDefault(); sync({ quiet: false }); return; }
    if (mod && ['k', 'f'].includes(e.key.toLowerCase())) {
      const i = document.querySelector('input[aria-label="Search everything"]');
      if (i) { e.preventDefault(); i.focus(); i.select(); }
      return;
    }
    if (e.key === 'F1') { e.preventDefault(); setTab('settings'); render().then(() => revealInSettings('help-card')); return; }
    if (mod && /^[1-9]$/.test(e.key)) { document.querySelectorAll('.shell > nav .navlinks button')[Number(e.key) - 1]?.click(); e.preventDefault(); }
  });
}

// Two panes on a screen wide enough for them: a teal/navy info side (the same hero-gradient the
// dashboard uses) selling what the app actually does, next to the sign-in/registration card
// itself — a more typical "marketing login" look than a lone card floating on a plain backdrop.
// Phone keeps things simple: the info side just isn't there (see the max-width:760px rule in
// style.css), so it's the same single centered card as before, just with the nicer form controls
// below. `.login-page`/`.login-card` (the plain single-card look) stay as they were for
// admin.js's own separate operator console — this only touches the church app's own login.
const LOGIN_FEATURES = [
  ['members', 'Members & households, all in one directory'],
  ['attendance', 'Attendance in a tap, even offline'],
  ['finance', 'Giving, pledges and reports tracked automatically'],
  ['calendar', 'Programmes and events everyone can see'],
];
// The login screen's "Forgot password?" link — a small modal that always ends with the same
// generic confirmation, whether or not the email actually has an account (the server itself
// never says either way — see its own note on that in server/src/app.js), so this can't be used
// to find out who has an account here.
function openForgotPassword(prefillValue) {
  const emailIn = h('input', { type: 'email', required: true, autocomplete: 'email', value: prefillValue || '' });
  const btn = h('button', { class: 'btn block' }, 'Send reset link');
  const send = async () => {
    const email = emailIn.value.trim();
    if (!email) return emailIn.focus();
    btn.disabled = true;
    try { await repo.requestPasswordReset(email); }
    catch { /* the endpoint itself never errors for a bad/unknown email — only a real network problem lands here, and the message below still covers it fine */ }
    m.close();
    toast("If that email has an account, we've sent a link to reset the password.");
  };
  btn.onclick = send;
  const m = modal('Reset your password', h('div', {},
    h('p', {}, "Enter the email on your account — if it has one, we'll send a link to reset the password."),
    h('label', {}, 'Email'), emailIn,
    h('p', { class: 'actions' }, btn)));
  emailIn.focus();
}

// Reached from /?resetToken=... (see render()'s check above), the link a password-reset email
// (server/src/email.js) sends out. Its own login-shell/login-card markup below deliberately
// mirrors renderLogin()'s — same brand mark and layout — rather than reusing renderLogin() itself,
// since this screen needs none of its login/register mode-switching, just one password field.
function renderResetPassword(token) {
  const err = h('div', { class: 'err', role: 'alert' });
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button'); btn.disabled = true;
    try {
      await repo.resetPassword(token, f.elements.password.value);
      // Drop the one-time token from the address bar now that it's spent, so refreshing this tab
      // (or a share/bookmark of it) can't try to reuse it or leave it sitting in browser history.
      history.replaceState(null, '', location.pathname);
      toast('Password updated — sign in with your new password.');
      render();
    } catch (ex) {
      err.textContent = isNetworkError(ex) ? 'Cannot reach the server. Try again once you\'re online.' : ex.message;
      btn.disabled = false;
    }
  } },
    passwordField('New password', { autocomplete: 'new-password', withStrength: true }), err,
    h('p', {}, h('button', { class: 'btn block' }, 'Set new password')));
  const brandRow = (cls) => h('div', { class: `brand-row ${cls}` }, h('span', { class: 'brand-mark' }, brandLogo()),
    h('div', { class: 'wordmark' }, 'The Church', h('span', {}, 'Flow')));
  root.replaceChildren(h('div', { class: 'login-shell' },
    h('div', { class: 'login-aside' },
      h('div', { class: 'login-aside-body' },
        brandRow('login-aside-brand'),
        h('h2', {}, 'Choose a new password.'), h('p', {}, "Pick something you haven't used here before — you'll use it to sign in from now on.")),
      h('div', { class: 'login-aside-watermark' }, icon('church', { size: 220 }))),
    h('div', { class: 'login-main' }, h('div', { class: 'card login-card' },
      brandRow('login-mobile-brand'),
      h('h1', {}, 'Reset your password'), h('p', { class: 'subtitle' }, 'This link only works once.'),
      f,
      h('p', { class: 'switch' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); history.replaceState(null, '', location.pathname); render(); } }, 'Back to sign in'))))));
}

function renderLogin() {
  if (isLocalEdition) return renderDesktopWelcome(); // the offline edition has its own, simpler first screens
  let mode = 'login';
  // Set right after a successful registration so the login screen that follows can prefill the
  // email the person just chose — cleared as soon as it's been used, so it never leaks into a
  // later plain sign-in.
  let prefillEmail = '';
  const COPY = {
    login: { h1: 'Welcome back', sub: "Sign in to your church's workspace.", btn: 'Sign in', switchTo: 'Register a new church',
      asideH: 'Good to see you again.', asideP: 'Pick up right where you left off — your members, attendance and giving are all synced and waiting.' },
    register: { h1: 'Register your church', sub: 'Create your account — takes less than a minute.', btn: 'Create church account', switchTo: 'I already have an account',
      asideH: 'Run your whole church from one place.', asideP: "Members, attendance, giving and programmes — organized and synced across every device, even when the internet isn't." },
  };
  const draw = () => {
    const c = COPY[mode];
    const err = h('div', { class: 'err', role: 'alert' });
    const emailInput = h('input', { name: 'email', type: 'email', required: true, autocomplete: 'username', value: prefillEmail });
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const g = (n) => f.elements[n].value.trim();
      const btn = f.querySelector('button'); btn.disabled = true;
      progress.start();
      // Visible "working" state: the button swaps to a spinner + label for the whole attempt
      // (the network call, then the first sync), and gets its normal label back on failure.
      const idleLabel = btn.textContent;
      btn.classList.add('busy');
      btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), mode === 'login' ? ' Signing in…' : ' Creating account…');
      const restoreBtn = () => { btn.disabled = false; btn.classList.remove('busy'); btn.replaceChildren(idleLabel); };
      try {
        if (mode === 'login') {
          const email = g('email'), password = f.elements.password.value;
          try {
            await repo.login(email, password);
          } catch (ex) {
            // A real fetch()-level network failure is always a TypeError — but its message text
            // differs by browser engine ("Failed to fetch" in Chrome/Edge/WebView2, "Load failed"
            // in Safari/WKWebView — which is what the Mac desktop app uses — "NetworkError when
            // attempting to fetch resource." in Firefox), so check the error's type, not its
            // wording. Anything else (wrong status code, server-reported error) is a real answer
            // from the server and shouldn't be second-guessed.
            if (!isNetworkError(ex)) throw ex;
            await repo.loginOffline(email, password); // couldn't even reach the server — fall back to this device's saved copy, if any
          }
          showPulled(btn);
          try { await sync(); } finally { onPulled = null; }
          render();
        } else {
          const email = g('email');
          await repo.registerChurch({ churchName: g('church'), name: g('name'), email, password: f.elements.password.value });
          // Registering signs the account in server-side, but we don't want to drop the person
          // straight into the dashboard — send them back to the sign-in screen so they log in
          // explicitly, same as anyone else. Nothing has synced yet at this point, so clearing
          // the session here can't lose any data.
          await repo.logout();
          toast('Church created — sign in to get started.');
          mode = 'login'; prefillEmail = email; draw();
        }
      } catch (ex) { err.textContent = isNetworkError(ex) ? 'Cannot reach the server. The first sign-in needs internet.' : ex.message; restoreBtn(); }
      finally { progress.done(); }
    } },
      mode === 'register' && [h('label', {}, 'Church name'), h('input', { name: 'church', required: true }), h('label', {}, 'Your name'), h('input', { name: 'name', required: true, autocomplete: 'name' })],
      h('label', {}, 'Email'), emailInput,
      // The strength meter only makes sense while picking a *new* password — signing in shows
      // just the reveal toggle, not a live grade of a password that's already set.
      passwordField('Password', { autocomplete: mode === 'login' ? 'current-password' : 'new-password', withStrength: mode === 'register' }), err,
      mode === 'login' && h('p', { class: 'forgot-link' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openForgotPassword(emailInput.value.trim()); } }, 'Forgot password?')),
      h('p', {}, h('button', { class: 'btn block' }, c.btn)));
    prefillEmail = '';
    const brandRow = (cls) => h('div', { class: `brand-row ${cls}` }, h('span', { class: 'brand-mark' }, brandLogo()),
      h('div', { class: 'wordmark' }, 'The Church', h('span', {}, 'Flow')));
    root.replaceChildren(h('div', { class: 'login-shell' },
      h('div', { class: 'login-aside' },
        h('div', { class: 'login-aside-body' },
          brandRow('login-aside-brand'),
          h('h2', {}, c.asideH), h('p', {}, c.asideP),
          h('ul', { class: 'login-features' }, LOGIN_FEATURES.map(([ic, text]) =>
            h('li', {}, h('span', { class: 'ico' }, icon(ic, { size: 16 })), text)))),
        h('div', { class: 'login-aside-watermark' }, icon('church', { size: 220 }))),
      h('div', { class: 'login-main' }, h('div', { class: 'card login-card' },
        // Shown only on phone, where .login-aside above is hidden entirely — otherwise the
        // brand mark would be missing from the screen altogether.
        brandRow('login-mobile-brand'),
        h('h1', {}, c.h1), h('p', { class: 'subtitle' }, c.sub),
        f,
        h('p', { class: 'switch' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); mode = mode === 'login' ? 'register' : 'login'; draw(); } }, c.switchTo))))));
  };
  draw();
}

addEventListener('online', () => { if (isLocalEdition) return; online = true; sync(); checkForUpdate(); });
addEventListener('offline', () => { if (isLocalEdition) return; online = false; if (!isEditingPage()) render(); }); // don't wipe an in-progress form just to flip the status dot (see isEditingPage() above); it'll show on the next render regardless

// ---- auto sign-out after inactivity (browser/PWA only) ----------------------------------------
// A shared church-office computer left signed in on a browser tab is easy to forget about; the
// cloud Tauri desktop build (see isTauri in config.js) is skipped, since that's a device someone already
// had to be signed into on their own — leaving it open isn't the same exposure as a browser tab.
// The shared church PC locks itself sooner than a website tab does.
const IDLE_LIMIT_MS = (isLocalEdition ? 15 : 30) * 60_000; // no mouse/keyboard/touch activity for this long...
const IDLE_WARNING_MS = 60_000;    // ...shows this countdown before actually signing out
// Everything is measured against the wall clock (Date.now()) rather than counting timer ticks:
// browsers slow timers down in background tabs and stop them entirely while a laptop sleeps, so a
// "wait 60 seconds" built from setTimeout/setInterval can take far longer than 60 seconds -- or
// never finish -- and the person would never actually be signed out. A once-a-second check
// compares the clock to the last real activity instead, so it signs out on time (or the moment
// the tab wakes up) whatever the timers did in between.
let lastActivity = Date.now(), idleModal = null, idleDeadline = 0, idleCountEl = null, idleSigningOut = false;

async function idleSignOut() {
  if (idleSigningOut) return;
  idleSigningOut = true;
  try {
    idleModal?.close(); idleModal = null;
    if (!(await repo.user())) return; // already signed out some other way (e.g. a 401) meanwhile
    await repo.logout();
    setTab(null);
    render();
    toast(`Signed out after ${IDLE_LIMIT_MS / 60_000} minutes of inactivity.`);
  } finally { idleSigningOut = false; lastActivity = Date.now(); }
}

async function showIdleWarning() {
  if (!(await repo.user())) { lastActivity = Date.now(); return; } // nothing to protect — e.g. sitting on the login screen
  if (idleModal) return;
  idleDeadline = lastActivity + IDLE_LIMIT_MS; // fixed now, so nothing that happens later can stretch it
  idleCountEl = h('b', {}, String(Math.max(0, Math.ceil((idleDeadline - Date.now()) / 1000))));
  idleModal = modal('Still there?', h('div', {},
    h('p', {}, 'You’ll be signed out in ', idleCountEl, ' seconds because of inactivity.'),
    h('p', { class: 'actions' }, h('button', { class: 'btn block', onclick: () => resetIdleTimer(true) }, 'Stay signed in'))));
}

// Runs once a second for as long as the app is open.
function idleCheck() {
  const now = Date.now();
  if (idleModal) {
    // Closing the warning with its X / Escape / a click outside counts as "I'm here".
    if (!idleModal.el.isConnected) return resetIdleTimer(true);
    const left = Math.ceil((idleDeadline - now) / 1000);
    if (left <= 0) return idleSignOut();
    idleCountEl.textContent = String(left);
    return;
  }
  const idleFor = now - lastActivity;
  if (idleFor >= IDLE_LIMIT_MS) idleSignOut();            // e.g. the computer slept through the whole thing
  else if (idleFor >= IDLE_LIMIT_MS - IDLE_WARNING_MS) showIdleWarning();
}

// Real mouse/keyboard/touch activity (throttled) resets the clock -- but only while the warning is
// NOT showing. Once the countdown is up, only its own "Stay signed in" button (force: true) or
// closing it counts; otherwise a nudge of the mouse or a page that scrolls itself would quietly
// cancel the sign-out and the countdown could run out without anything ever happening.
function resetIdleTimer(force = false) {
  const now = Date.now();
  if (!force && (idleModal || now - lastActivity < 2000)) return;
  lastActivity = now;
  if (idleModal) { idleModal.close(); idleModal = null; }
}

if (!isTauri || isLocalEdition) {
  // 'scroll' is left out on purpose: it also fires when the page scrolls itself (a screen
  // re-rendering, a sync finishing), which is not the person being there.
  ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((ev) =>
    addEventListener(ev, () => resetIdleTimer(), { passive: true, capture: true }));
  setInterval(idleCheck, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) idleCheck(); });
}

// The notification bell (see notificationBell() above), any ui.js menu() dropdown, and phone's
// own bottom-bar "More" panel (mobileTabbar's .mobile-more, above) are all native
// <details>/<summary> — clicking their own summary toggles them, and a full render() (e.g.
// after navigating to a tab) rebuilds them closed from scratch, but neither of those covers a
// click elsewhere on the page while nothing else changes (e.g. just glancing at the dashboard
// behind it). One delegated listener at the document level, registered once here rather than
// per-render, closes whichever of them is currently open whenever a click lands outside it.
addEventListener('click', (e) => {
  for (const open of document.querySelectorAll('.notif-bell[open], .menu[open], .mobile-more[open]')) if (!open.contains(e.target)) open.removeAttribute('open');
});
// sync() itself now skips its own render() calls while a form control in the page is focused
// (see isEditingPage() above), so these automatic triggers no longer need to guard themselves.
// On the offline edition the church's records are on this same computer, so a change is sent there almost at
// once (closing the app a moment after saving then never leaves it waiting); online it waits a little longer
// so a burst of edits goes up together.
let t; repo.onChange(() => { clearTimeout(t); t = setTimeout(async () => { if (await repo.pending()) sync(); }, isLocalEdition ? 300 : 1500); });
setInterval(() => { sync(); }, 60_000);
// Desktop only (checkForUpdate no-ops on web/PWA, where there's no window.__TAURI__ at all) --
// checked here on every app open, and again every few hours in case the app is just left running
// for days, rather than only ever on the 'online' trigger above.
setInterval(() => { checkForUpdate(); }, 4 * 60 * 60_000);
// Runs before the very first render(): if this build wasn't reached through the in-app updater
// above (someone instead ran a freshly downloaded installer by hand), and this device has a
// signed-in session left over from whatever it had before, that session is cleared first -- see
// updater.js's own note on why. render() itself is what shows the sign-in screen once there's no
// session for it to find.
(isLocalEdition ? (progress.start(), repo.waitUntilUp().finally(() => progress.done())) : Promise.resolve())
  // The offline edition runs on one shared church PC: closing the program ends the session, so the
  // next person who opens it always lands on the sign-in screen. Anything not yet saved stays on
  // this PC and is saved to the church records after the next sign-in.
  .then(() => isLocalEdition && repo.logout())
  .then(() => signOutIfInstalledOutsideUpdater(repo))
  .then(() => render().then(() => { sync(); checkForUpdate(); }));
