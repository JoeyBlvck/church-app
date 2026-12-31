// Uploading attendance from a spreadsheet, shared by the Attendance page and each service's own page.
// Two kinds of file, told apart automatically:
//  - the clock-in device's own record log (Hikvision recordList export, .csv or .xlsx): it brings its own
//    dates and times, so every day it covers is filed under whatever the church held that day (the weekly
//    service, a special week, each session of a day with a morning and an evening session, or the ministry
//    meeting that day), with lateness from that service's start time. A month's file fills a month.
//    Anyone the device knows who is not a member yet is added; existing members are only matched.
//  - a plain "who was present" list for one date: one column of names or clock-in IDs. It goes on the
//    service passed in (`target`, from a service's own page) or, on the Attendance page, on whatever was
//    held on the chosen date, and adds to a register already taken for it.
import { today } from './ui.js';
import { parseCSV } from './csv.js';
import { isXlsx, readXlsx } from './xlsx.js';
import { extractAttendanceEntries, planAttendanceImport, looksLikeHikvisionLog, parseHikvisionLog, planHikvisionImport, attendanceTargetsForDay,
  mergeArrivals, specialOn, servicesOnDay, isActiveService, sessionsOn, sessionServiceName, dayNameFor } from './importers.js';

export async function readAttendanceFile(file) {
  return isXlsx(file) ? readXlsx(await file.arrayBuffer()) : parseCSV(await file.text());
}

// Returns { ok, message, isDeviceLog }.
export async function importAttendanceRows(rows, { repo, members, ministries, services, cs = {}, recs, date, target = null }) {
  return looksLikeHikvisionLog(rows) ? importDeviceLog(rows, { repo, members, ministries, services, cs, recs })
    : importPlainList(rows, { repo, members, services, recs, date: date || today(), target });
}

async function importDeviceLog(rows, { repo, members, ministries, services, cs, recs }) {
  const entries = parseHikvisionLog(rows);
  if (!entries.length) return { ok: false, isDeviceLog: true, message: 'No recognizable clock-in records found in that file.' };
  const plan = planHikvisionImport(entries, members);
  const idFor = new Map();
  for (const c of plan.toCreate) idFor.set(c.key, await repo.save('members', { name: c.name, deviceUserId: c.deviceUserId, status: 'member', joined: today() }));
  for (const { id, deviceUserId } of plan.toBackfill) {
    const existing = members.find((m) => m.id === id);
    if (existing) await repo.save('members', { ...existing, deviceUserId });
  }
  let imported = 0, skipped = 0, lateCount = 0;
  const filedUnder = new Set();
  for (const { date, keys, first, times } of plan.days) {
    const targets = attendanceTargetsForDay(date, ministries, { services, serviceTimes: cs.serviceTimes });
    if (!targets.length) { skipped++; continue; }
    imported++;
    for (const t of targets) {
      const arrivals = keys.map((k) => {
        const id = idFor.get(k) ?? k;
        if (targets.length === 1) return { id, minutes: first?.[k] ?? null };
        const inWindow = (times?.[k] ?? []).filter((m) => m >= t.from && m < t.to);
        return inWindow.length ? { id, minutes: Math.min(...inWindow) } : null;
      }).filter(Boolean);
      if (!arrivals.length) continue;
      const existing = recs.find((r) => r.date === date && r.service === t.service && (r.ministryId ?? undefined) === t.ministryId);
      // The device only says who scanned and when -- lateness is the church's own rule: a first scan after
      // the start time plus the grace period is Late. Anyone already recorded keeps their status.
      const lists = mergeArrivals(existing, arrivals, { start: t.start, graceMinutes: cs.lateGraceMinutes ?? 30 });
      lateCount += lists.lateIds.length - (existing?.lateIds?.length ?? 0);
      const rec = { ...existing, date, service: t.service, ministryId: t.ministryId, ...(t.serviceId && { serviceId: t.serviceId }),
        ...(t.sessionKey && { sessionKey: t.sessionKey }), ...lists, extra: existing?.extra ?? 0 };
      const id = await repo.save('attendance', rec);
      if (!existing) recs.push({ ...rec, id }); // a second session or file in the same run finds it
      filedUnder.add(t.service);
    }
  }
  let message = `${imported} day${imported === 1 ? '' : 's'} of attendance imported from the clock-in file`;
  if (filedUnder.size) message += ` (${[...filedUnder].slice(0, 4).join(', ')}${filedUnder.size > 4 ? '…' : ''})`;
  if (lateCount > 0) message += `, ${lateCount} arrival${lateCount === 1 ? '' : 's'} marked late`;
  if (skipped) message += `, ${skipped} day${skipped === 1 ? '' : 's'} skipped (no service or ministry meeting that day)`;
  if (plan.toCreate.length) message += `, ${plan.toCreate.length} new member${plan.toCreate.length === 1 ? '' : 's'} added`;
  if (plan.toBackfill.length) message += `, ${plan.toBackfill.length} linked to a clock-in ID`;
  return { ok: imported > 0, isDeviceLog: true, message };
}

async function importPlainList(rows, { repo, members, services, recs, date, target }) {
  const entries = extractAttendanceEntries(rows);
  const { presentIds, unmatched } = planAttendanceImport(entries, members);
  // Which register: the one passed in, else what the church held that day (a special week's first
  // session, the weekly service, Sunday service).
  let t = target;
  if (!t) {
    const sp = specialOn(date, services);
    const first = sp && sessionsOn(date, sp)[0];
    const weekly = servicesOnDay(date, (services ?? []).filter(isActiveService))[0];
    t = sp ? { service: sessionServiceName(sp, first), serviceId: sp.id, ...(first?.key && { sessionKey: first.key }) }
      : weekly ? { service: weekly.name, serviceId: weekly.id } : { service: dayNameFor(date) === 'Sunday' ? 'Sunday service' : 'Attendance upload' };
  }
  const mid = t.ministryId ?? undefined; // a ministry's own register (e.g. Choir meeting), else the church's
  const existing = recs.find((r) => r.date === date && (r.ministryId ?? undefined) === mid && r.service === t.service)
    ?? (mid ? null : recs.find((r) => r.date === date && !r.ministryId && r.service === 'Attendance upload'));
  // Someone already marked late stays late; someone marked excused who is on the list came after all.
  const lateIds = existing?.lateIds ?? [];
  const merged = new Set([...(existing?.presentIds ?? []), ...presentIds.filter((id) => !lateIds.includes(id))]);
  const excusedIds = (existing?.excusedIds ?? []).filter((id) => !merged.has(id));
  await repo.save('attendance', { ...existing, date, service: existing?.service === 'Attendance upload' ? t.service : (existing?.service ?? t.service), ministryId: mid,
    ...(t.serviceId && { serviceId: t.serviceId }), ...(t.sessionKey && { sessionKey: t.sessionKey }), presentIds: [...merged], lateIds, excusedIds, extra: existing?.extra ?? 0 });
  let message = `${presentIds.length} marked present for ${t.service}`;
  if (unmatched.length) message += `, ${unmatched.length} not matched: ${unmatched.slice(0, 8).join(', ')}${unmatched.length > 8 ? '…' : ''}`;
  return { ok: presentIds.length > 0, isDeviceLog: false, message };
}
