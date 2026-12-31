import { h, ministryChoices, field, val, opts, byName, today, fmtDate, modal, confirmDialog, toast, empty, barChart, attendanceCount, attendanceChecklist, bulkBar, sum, download, toCsv, pdfHeader, printPage } from '../ui.js';
import { icon } from '../icons.js';
import { isLocalEdition } from '../config.js';
import { parseCSV } from '../csv.js';
import { importAttendanceRows, readAttendanceFile } from '../attendance-import.js';
import { isXlsx, readXlsx } from '../xlsx.js';
import { attendanceTargetsForDay, extractAttendanceEntries, planAttendanceImport, looksLikeHikvisionLog, parseHikvisionLog, planHikvisionImport, attendanceTargetForDay, dayNameFor, DAY_NAMES, mergeArrivals, serviceStartFor, servicesOnDay, isActiveService, specialOn, isSpecialWeek, sessionsOn, sessionServiceName, sessionWindows } from '../importers.js';

// Exported so ministries.js's own inline attendance panel (take/edit/delete a ministry's own
// attendance without leaving the ministry) can offer the same service datalist.
export const SERVICES = ['Sunday service', 'Midweek service', 'Prayer meeting', 'Bible study', 'Youth meeting', 'Choir rehearsal', 'Special service'];
const PAGE_SIZES = [10, 20, 50, 100, 200];

// Sort direction, page size and which dates are expanded — kept at module scope (like
// members.js's selectedMemberId) rather than as local state inside attendanceView(), because a
// record save/delete calls the app's outer rerender(), which throws away and rebuilds this whole
// view from scratch. Without this surviving the remount, taking attendance would silently reset
// you to page 1, the default sort, and every date fold closed.
let sortDir = 'desc'; // 'desc' = newest date first, 'asc' = oldest first
let pageSize = 20;
let currentPage = 1;
let expandedDates = new Set();
// 'all' or an exact day name ('Sunday', 'Monday', …) — which day a record falls under is decided
// purely from the record's own date (dayNameFor, the same calendar-based day-of-week check the
// Hikvision bridge and CSV import use), never from what its `service` name happens to say — a
// record named "Sunday service" still files under whatever its date's actual weekday is, and
// that's deliberate: the filter reflects the calendar, not a label.
let dayGroup = 'all';

export async function attendanceView({ repo, user, ministries, members, rerender, sync, initialMinistryId = '' }) {
  const [recsRaw, churchName, settingsList, servicesRaw] = await Promise.all([repo.list('attendance'), repo.churchName(), repo.list('settings'), repo.list('services').catch(() => [])]);
  const weekly = servicesRaw.filter(isActiveService); // Services tab: names for the form
  // (clock-in imports get the whole list, special weeks included -- see attendanceTargetForDay)
  const recs = recsRaw.sort((a, b) => b.date.localeCompare(a.date));
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const isLeader = user.role === 'leader';
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const roster = members.filter((m) => m.status !== 'inactive' && m.status !== 'deceased').sort(byName);
  // Arriving via a ministry's own "View attendance" button (ministries.js) pre-filters to that
  // ministry — including the whole-church (no ministryId) records that reflect into it, since
  // leaders/admins can now read those for members who belong to this ministry (permissions.js).
  let ministryFilter = !isLeader ? initialMinistryId : '';

  const canPollDevice = isLocalEdition && ['owner', 'admin', 'secretary'].includes(user.role);
  const takeForm = (rec = {}) => {
    const checklist = attendanceChecklist(roster, rec);
    const ministrySel = h('select', { name: 'ministryId' }, !isLeader && h('option', { value: '' }, 'Whole church'), opts(ministryChoices(ministries), rec.ministryId));
    const counter = h('span', { class: 'hint' });
    const recount = () => { const c = checklist.counts(); counter.textContent = `${c.present} present · ${c.late} late · ${c.excused} excused`; };
    checklist.onChange(recount);
    // The register is named after what is held on its date (a special week, the weekly service, Sunday
    // service) or, for a ministry, "<ministry> meeting", and the name follows the date and the ministry
    // as they change, until someone types a name of their own.
    const mById = Object.fromEntries(ministries.map((m) => [m.id, m]));
    // A special week's day with sessions: the session going on now (today), else the day's first one.
    const specialName = (date) => {
      const sp = specialOn(date, servicesRaw); if (!sp) return null;
      const ss = sessionsOn(date, sp); if (!ss.length) return sp.name;
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const w = date === today() ? sessionWindows(ss).find((x) => nowMin >= x.from && nowMin < x.to) : null;
      return sessionServiceName(sp, w?.session ?? ss[0]);
    };
    const suggestName = (date, ministryId) => (ministryId && mById[ministryId] ? `${mById[ministryId].name} meeting`
      : specialName(date) ?? servicesOnDay(date, weekly)[0]?.name ?? (dayNameFor(date) === 'Sunday' ? 'Sunday service' : SERVICES[0]));
    let suggested = suggestName(rec.date ?? today(), rec.ministryId);
    const svc = h('input', { name: 'service', required: true, value: rec.service ?? suggested, list: 'svc-list' });
    let typedOwn = !!rec.id && rec.service !== suggested;
    svc.addEventListener('input', () => { typedOwn = svc.value.trim() !== '' && svc.value !== suggested; });
    // A ministry's register lists its own members (and those of its sub-ministries).
    const membersOf = (id) => { const ids = new Set([id, ...ministries.filter((m) => m.parentId === id).map((m) => m.id)]); return roster.filter((p) => p.ministryIds?.some((x) => ids.has(x))).map((p) => p.id); };
    const follow = () => {
      const date = f.elements.date.value, mid = f.elements.ministryId.value;
      const next = suggestName(date || today(), mid);
      if (!typedOwn) svc.value = next;
      suggested = next;
      checklist.only(mid ? membersOf(mid) : null);
    };
    // Ticks already made here are not saved by an upload: ask first.
    const leaveTicks = async () => { const c = checklist.counts(); return !(c.present + c.late + c.excused) || confirmDialog('The names ticked here are not saved yet. Continue without them?', 'Continue'); };
    const uploadIn = h('input', { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', style: 'display:none', onchange: async (e) => {
      const file = e.target.files[0]; e.target.value = ''; if (!file || !(await leaveTicks())) return;
      let rows;
      try { rows = await readAttendanceFile(file); }
      catch (ex) { return toast(`Could not read “${file.name}”: ${ex.message} Save it from Excel as .xlsx or CSV and try again.`, 'err'); }
      // A clock-in file files every day it covers by itself; a plain list goes on this register (its date, service and ministry).
      const target = { service: svc.value.trim() || suggested, ...(f.elements.ministryId.value && { ministryId: f.elements.ministryId.value }) };
      const r = await importAttendanceRows(rows, { repo, members, ministries, services: servicesRaw, cs, recs: [...recs], date: f.elements.date.value || today(), target });
      toast(r.message, r.ok ? 'ok' : 'err');
      if (r.ok) { dlg.close(); rerender(); }
    } });
    const pollDevice = async (btn) => {
      if (!(await leaveTicks())) return;
      btn.disabled = true; btn.lastChild.textContent = 'Checking the device…';
      try {
        const st = await repo.clockinPoll();
        if (!st.configured) toast('The clock-in device is not set up yet. Set it up in Settings → Church → Clock-in device.', 'err');
        else if (st.lastError) toast(st.lastError, 'err');
        else {
          await sync?.();
          toast(st.recordedNow ? `${st.recordedNow} new arrival${st.recordedNow === 1 ? '' : 's'} brought in from the clock-in device.` : 'Checked the clock-in device: no new scans since the last check.');
          dlg.close(); rerender(); return;
        }
      } catch (ex) { toast(ex.message, 'err'); }
      btn.disabled = false; btn.lastChild.textContent = 'The clock-in device now';
    };
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const { presentIds, lateIds, excusedIds } = checklist.result();
      await repo.save('attendance', { ...rec, date: val(f, 'date'), service: val(f, 'service'), ministryId: val(f, 'ministryId') || undefined, presentIds, lateIds, excusedIds, extra: Number(val(f, 'extra')) || 0 });
      dlg.close(); toast('Attendance saved'); rerender();
    } },
      // Instead of ticking names: upload a file, or bring in what the clock-in device has recorded.
      !rec.id && h('div', { class: 'take-other' },
        h('span', { class: 'hint' }, 'Or fill it in from:'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: () => uploadIn.click() }, icon('upload', { size: 14 }), 'A spreadsheet or clock-in file'),
        canPollDevice && h('button', { type: 'button', class: 'btn ghost sm', onclick: (e) => pollDevice(e.currentTarget) }, icon('clock', { size: 14 }), 'The clock-in device now'),
        uploadIn),
      h('datalist', { id: 'svc-list' }, [...new Set([...servicesRaw.filter(isSpecialWeek).flatMap((s) => (s.sessions?.length ? s.sessions.map((x) => sessionServiceName(s, x)) : [s.name])), ...weekly.map((s) => s.name), ...SERVICES])].map((s) => h('option', { value: s }))),
      h('div', { class: 'row' }, field('Date', h('input', { name: 'date', type: 'date', value: rec.date ?? today(), required: true })), field('Service / meeting', svc),
        field('For', ministrySel), field('Extra headcount', h('input', { name: 'extra', type: 'number', min: 0, value: rec.extra ?? 0 }), 'Visitors or children not on the register')),
      h('div', { class: 'filters' }, h('input', { type: 'search', placeholder: 'Find a member…', oninput: (e) => checklist.filter(e.target.value) }),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.markAllShown }, 'Mark all shown'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: checklist.clear }, 'Clear'), counter),
      roster.length > 0 && h('p', { class: 'hint' }, 'P = present · L = late · E = excused. Press a letter again to undo it.'),
      roster.length ? checklist.el : empty('Add members first to tick them present — or just enter a headcount.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, rec.id ? 'Save changes' : 'Save attendance')));
    f.elements.date.addEventListener('change', follow); ministrySel.addEventListener('change', follow);
    if (rec.ministryId || isLeader) follow();
    const dlg = modal(rec.id ? 'Edit attendance' : 'Take attendance', f, { wide: true }); recount();
  };

  const openDetail = (r) => {
    const allMembers = roster.concat(members.filter((m) => m.status === 'inactive' || m.status === 'deceased'));
    const namesOf = (ids) => allMembers.filter((m) => ids?.includes(m.id)).map((m) => m.name);
    const presentNames = namesOf(r.presentIds), lateNames = namesOf(r.lateIds), excusedNames = namesOf(r.excusedIds);
    const dlg = modal(`${r.service} · ${fmtDate(r.date)}`, h('div', {},
      h('p', { class: 'hint' }, `${r.ministryId ? mName[r.ministryId] ?? 'Ministry' : 'Whole church'} · ${presentNames.length} present · ${lateNames.length} late · ${excusedNames.length} excused${r.extra ? ` · ${r.extra} extra` : ''}`),
      presentNames.length ? h('p', {}, presentNames.map((n) => h('span', { class: 'pill good' }, n))) : null,
      lateNames.length ? h('p', {}, h('b', {}, 'Late: '), lateNames.map((n) => h('span', { class: 'pill warn' }, n))) : null,
      excusedNames.length ? h('p', {}, h('b', {}, 'Excused: '), excusedNames.map((n) => h('span', { class: 'pill muted' }, n))) : null,
      !presentNames.length && !lateNames.length && !excusedNames.length ? empty('No individual names recorded.') : null,
      h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: () => { dlg.close(); takeForm(r); } }, 'Edit'),
        h('button', { class: 'btn del', onclick: async () => { if (await confirmDialog('Delete this attendance record?')) { await repo.remove('attendance', r.id); dlg.close(); rerender(); } } }, icon('trash', { size: 15 }), 'Delete'))));
  };

  // ---- upload an attendance spreadsheet — two formats, told apart automatically ----
  // (1) a bare "who was present, for one date" list: one column of names or clock-in device
  //     IDs, with or without a header row (the plain path below, unchanged).
  // (2) a Hikvision clock-in device's own exported record log (often saved as
  //     recordListAutoRecovered_*.csv from the device's web UI): every check-in/out swipe,
  //     across however many days the device has on file, with its own Date column — so unlike
  //     (1), it brings its own dates and can add one attendance record per day in a single
  //     upload. It can also create members: anyone the device recognizes (by its enrolled
  //     name and job number) who isn't in the register yet is added automatically; someone
  //     already registered is only ever matched, never duplicated, though if they were matched
  //     by name alone and didn't have a Clock-in device ID on file, this backfills it from the
  //     log so future imports (and the live device bridge) match them by ID too.
  const importDate = h('input', { type: 'date', value: today() });

  const importFile = h('input', { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', style: 'display:none', onchange: async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    let rows;
    try { rows = await readAttendanceFile(file); }
    catch (ex) { toast(`Could not read “${file.name}”: ${ex.message} Save it from Excel as .xlsx or CSV and try again.`, 'err'); return; }
    const r = await importAttendanceRows(rows, { repo, members, ministries, services: servicesRaw, cs, recs: [...recs], date: importDate.value || today() });
    toast(r.message, r.ok ? 'ok' : 'err');
    rerender();
  } });
  // Collapsed by default: it is a once-in-a-while import, and its long explanation used to push the actual
  // attendance records down the page.
  const uploadCard = h('details', { class: 'card noprint import-card' }, h('summary', {}, h('b', {}, 'Import attendance from a spreadsheet or clock-in device')),
    h('p', { class: 'hint' }, 'Either your clock-in device\'s own exported file (any number of days: each day goes under what the church held that day, the weekly service, a special week or each of its sessions, or the ministry meeting, with lateness from its start time), or a plain "who was present" list for one date: one column of names or clock-in IDs. The device file also adds anyone it knows who isn\'t a member yet; existing members are only matched, never duplicated. Each service\'s own page has an Upload button too.'),
    h('div', { class: 'row' }, field('Date', importDate, 'Only used for the plain "who was present" list — a device log carries its own dates.'),
      field('Spreadsheet', h('button', { type: 'button', class: 'btn ghost', onclick: () => importFile.click() }, icon('upload', { size: 15 }), 'Upload spreadsheet'))), importFile);

  const trend = recs.filter((r) => !r.ministryId).slice(0, 8).reverse().map((r) => ({ label: r.date.slice(5), value: attendanceCount(r) }));

  // ---- ministry filter: when set, shows that ministry's own records plus whole-church ones
  // (its members may well have attended the main service too — permissions.js now lets a
  // leader read those alongside their own ministry's records) — with an extra column counting
  // how many of THIS ministry's members were present in each record, alongside its own total.
  const tableCard = h('div', { class: 'card' });
  // ---- bulk delete: select several attendance records (checkbox column) and remove them all
  // at once, instead of opening each one's own detail modal just to delete it.
  const sel = bulkBar([{ label: 'Delete', danger: true, run: async (ids) => {
    if (!(await confirmDialog(`Delete ${ids.length} attendance record${ids.length === 1 ? '' : 's'}? This can't be undone.`, 'Delete'))) return;
    for (const id of ids) await repo.remove('attendance', id);
    toast(`${ids.length} attendance record${ids.length === 1 ? '' : 's'} deleted`); rerender();
  } }]);
  const drawTable = () => {
    const ministryMemberIds = ministryFilter ? new Set(members.filter((m) => m.ministryIds?.includes(ministryFilter)).map((m) => m.id)) : null;
    const ministryScoped = recs.filter((r) => !ministryFilter || r.ministryId === ministryFilter || !r.ministryId);
    // One tab per day of the week that actually HAS attendance recorded (in calendar order),
    // rather than a fixed list of seven — a church that only ever records Sunday, Monday,
    // Tuesday and Friday (say, because Wednesday/Saturday are rehearsals it doesn't track
    // attendance for) just sees those four day tabs, and a Wednesday tab appears on its own the
    // day something is actually recorded on one. Recomputed against the current ministry filter,
    // so switching ministries can change which day tabs make sense to show.
    const daysWithData = DAY_NAMES.filter((d) => ministryScoped.some((r) => dayNameFor(r.date) === d));
    if (dayGroup !== 'all' && !daysWithData.includes(dayGroup)) dayGroup = 'all';
    // Which day a record falls under is read straight off its own date (dayNameFor), never off
    // its `service` text — see the note by `dayGroup` above.
    const rows = ministryScoped.filter((r) => dayGroup === 'all' || dayNameFor(r.date) === dayGroup);
    const heads = ['Service', 'For', 'Total', 'Late', 'Excused', ...(ministryMemberIds ? [`${mName[ministryFilter] ?? 'Ministry'} present`] : [])];

    // ---- group into one fold per date, newest (or oldest) date first ----
    const byDate = new Map();
    for (const r of rows) { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); }
    const dateGroups = [...byDate.entries()].sort((a, b) => (sortDir === 'asc' ? a[0].localeCompare(b[0]) : b[0].localeCompare(a[0])));

    // ---- paginate the date folds themselves, not the raw records: that's the unit the person
    // actually sees and clicks through, so it's what "20 per page" should count. ----
    const totalPages = Math.max(1, Math.ceil(dateGroups.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const pageGroups = dateGroups.slice((currentPage - 1) * pageSize, currentPage * pageSize);
    const pageRows = pageGroups.flatMap(([, dayRecs]) => dayRecs);

    // Export CSV / PDF — scoped to the current ministry AND day-group filters, but every
    // matching record across every page, not just what's currently on screen (a report that
    // silently dropped whatever page you weren't looking at would be worse than no export at all).
    const scope = (ministryFilter ? mName[ministryFilter] ?? 'Ministry' : 'Whole church') + (dayGroup === 'all' ? '' : ` — ${dayGroup}s`);
    const exportCsv = () => download(`attendance-${scope.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`, toCsv([['date', 'service', 'for', 'total present', 'late', 'excused', ...(ministryMemberIds ? [`${scope} present`] : [])],
      ...rows.map((r) => [r.date, r.service, r.ministryId ? mName[r.ministryId] ?? '' : 'Whole church', attendanceCount(r), (r.lateIds ?? []).length, (r.excusedIds ?? []).length,
        ...(ministryMemberIds ? [(r.presentIds ?? []).filter((id) => ministryMemberIds.has(id)).length] : [])])]), 'text/csv');
    const printHead = pdfHeader(churchName, cs, `Attendance report — ${scope}`,
      h('div', {}, `${rows.length} record${rows.length === 1 ? '' : 's'}`), user.name);
    const printTable = h('table', { class: 'print-table' },
      h('thead', {}, h('tr', {}, ['Date', ...heads].map((t) => h('th', {}, t)))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('td', {}, fmtDate(r.date)), h('td', {}, r.service), h('td', {}, r.ministryId ? mName[r.ministryId] ?? '' : 'Whole church'), h('td', {}, attendanceCount(r)),
        h('td', {}, (r.lateIds ?? []).length), h('td', {}, (r.excusedIds ?? []).length),
        ministryMemberIds && h('td', {}, (r.presentIds ?? []).filter((id) => ministryMemberIds.has(id)).length)))));

    const dayTabs = h('div', { class: 'tabs' }, [['all', 'All'], ...daysWithData.map((d) => [d, d])].map(([key, label]) => h('button', { type: 'button', class: `tab ${dayGroup === key ? 'on' : ''}`,
      onclick: () => { dayGroup = key; currentPage = 1; drawTable(); } }, label)));

    const controls = h('div', { class: 'filters' },
      !isLeader && ministries.length > 0 && h('select', { onchange: (e) => { ministryFilter = e.target.value; currentPage = 1; drawTable(); } },
        h('option', { value: '' }, 'All ministries'), opts(ministryChoices(ministries), ministryFilter)),
      h('select', { 'aria-label': 'Sort by date', onchange: (e) => { sortDir = e.target.value; currentPage = 1; drawTable(); } },
        opts([['desc', 'Newest first'], ['asc', 'Oldest first']], sortDir)),
      h('select', { 'aria-label': 'Records per page', onchange: (e) => { pageSize = Number(e.target.value); currentPage = 1; drawTable(); } },
        opts(PAGE_SIZES.map((n) => [n, `${n} per page`]), pageSize)),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => printPage() }, icon('print', { size: 14 }), 'Export PDF'),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: exportCsv }, icon('download', { size: 14 }), 'Export CSV'),
      pageRows.length > 0 && h('label', { class: 'check' }, sel.headBox(), ' Select all on this page'));

    const dateFolds = pageGroups.map(([date, dayRecs]) => {
      const dayTotal = sum(dayRecs, attendanceCount);
      return h('details', { class: 'attendance-fold', open: expandedDates.has(date),
        ontoggle: (e) => { if (e.target.open) expandedDates.add(date); else expandedDates.delete(date); } },
        h('summary', {}, icon('chevronDown', { size: 15, cls: 'chev' }), h('b', {}, fmtDate(date)),
          h('span', { class: 'fold-meta' }, `${dayRecs.length} record${dayRecs.length === 1 ? '' : 's'} · ${dayTotal} total present`)),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'sel-col' }, ''), heads.map((t) => h('th', {}, t)))),
          h('tbody', {}, dayRecs.map((r) => h('tr', { class: 'click', onclick: () => openDetail(r) },
            h('td', { class: 'sel-col', onclick: (e) => e.stopPropagation() }, sel.box(r.id)),
            h('td', {}, r.service), h('td', {}, r.ministryId ? mName[r.ministryId] ?? '' : 'Whole church'), h('td', {}, attendanceCount(r)),
            h('td', {}, (r.lateIds ?? []).length), h('td', {}, (r.excusedIds ?? []).length),
            ministryMemberIds && h('td', {}, (r.presentIds ?? []).filter((id) => ministryMemberIds.has(id)).length))))));
    });

    const pager = dateGroups.length > pageSize || totalPages > 1 ? h('div', { class: 'pager' },
      h('button', { type: 'button', class: 'btn ghost sm', disabled: currentPage <= 1, onclick: () => { currentPage--; drawTable(); } }, '‹ Prev'),
      h('span', { class: 'hint' }, `Page ${currentPage} of ${totalPages} · ${dateGroups.length} date${dateGroups.length === 1 ? '' : 's'}`),
      h('button', { type: 'button', class: 'btn ghost sm', disabled: currentPage >= totalPages, onclick: () => { currentPage++; drawTable(); } }, 'Next ›')) : null;

    // .filter(Boolean): unlike h()'s own children (which drop a bare `false`/`null`),
    // replaceChildren() is a native DOM method — it has no such filtering, and stringifies a
    // falsy non-node argument into a literal "false" text node instead of just omitting it.
    tableCard.replaceChildren(printHead, printTable, h('div', { class: 'noprint' }, ...[
      dayTabs,
      controls,
      rows.length && sel.bar,
      dateFolds.length ? h('div', {}, dateFolds) : empty(ministryFilter ? 'No attendance recorded for this ministry yet.' : 'No attendance recorded yet.'),
      pager,
    ].filter(Boolean)));
    sel.sync(pageRows.map((r) => r.id));
  };
  drawTable();

  return h('div', {}, h('div', { class: 'bar' }, h('h2', {}, 'Attendance'), h('button', { class: 'btn', 'data-quick': 'take-attendance', onclick: () => takeForm() }, icon('plus', { size: 15 }), 'Take attendance')),
    uploadCard,
    trend.length > 1 && h('div', { class: 'card noprint' }, h('b', {}, 'Recent church-wide attendance'), barChart(trend)),
    tableCard);
}
