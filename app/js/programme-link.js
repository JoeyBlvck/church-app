// A programme (Harvest, Convention, Watch Night…) can take attendance: ticking "Take attendance and
// clock-in" on it makes a special week in Services for its dates, linked both ways
// (programme.serviceId ↔ service.programmeId). While it is on, clock-in scans count for it instead of
// the usual service and its start time decides who is late, exactly like a special week added by hand.
import { nextOccurrence, dateKey, today } from './ui.js';

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// The date its sessions start: a yearly programme's next date, otherwise its own date.
export const programmeFrom = (p) => (p.recurring ? dateKey(nextOccurrence(p.date, true)) : p.date);
export const sessionDaysOf = (p) => Math.min(31, Math.max(1, Math.round(Number(p.sessionDays) || 1)));
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (iso) => WEEK[new Date(`${iso}T00:00:00Z`).getUTCDay()];
// The dates it is held on: "Runs for N days" counts the days ticked under "Held on" (Mon to Sun), from its
// date on: 3 days with Wed, Fri and Sun ticked is the first Wednesday, Friday and Sunday. Nothing ticked
// (programmes saved before) means N days in a row.
export function programmeDates(p) {
  const from = programmeFrom(p), n = sessionDaysOf(p), days = p.heldDays?.length ? p.heldDays : null;
  if (!from) return [];
  const out = [];
  for (let i = 0; out.length < n && i < n * 7 + 7; i++) { const d = addDays(from, i); if (!days || days.includes(weekdayOf(d))) out.push(d); }
  return out;
}

// Make the linked special week match the programme (or take it away when the box is unticked).
// Returns the programme with its serviceId set or cleared; the caller saves it.
export async function linkProgrammeSession(repo, p, services) {
  const linked = p.serviceId ? (services ?? []).find((s) => s.id === p.serviceId) : null;
  if (!p.takeAttendance) {
    // An upcoming one goes; one already held stays in Services as a record of that programme.
    if (linked && (linked.to ?? '') >= today()) await repo.remove('services', linked.id);
    return { ...p, serviceId: undefined };
  }
  const dates = programmeDates(p);
  const from = dates[0] ?? programmeFrom(p);
  // A yearly programme whose linked week was last year's gets a new one, so last year's register stays with it.
  const fresh = !linked || (p.recurring && (linked.to ?? '') < from && (linked.from ?? '').slice(0, 4) !== from.slice(0, 4));
  const held = p.heldDays?.length && p.heldDays.length < 7 ? WEEK.filter((d) => p.heldDays.includes(d)) : undefined;
  const rec = { ...(fresh ? {} : linked), kind: 'special', name: p.name, from, to: dates[dates.length - 1] ?? from, days: held,
    start: p.start || undefined, end: p.end || undefined, sessions: p.sessions?.length ? p.sessions : undefined, place: p.location || undefined, description: p.notes || undefined,
    active: true, programmeId: p.id };
  const id = await repo.save('services', rec);
  return { ...p, serviceId: rec.id ?? id };
}

// A yearly programme that takes attendance: once this year's has passed, set up next year's, so the
// clock-in already knows about it. Run when Home, Programmes or Services opens, by anyone allowed to.
export async function rollYearlyProgrammes(repo, programmes, services) {
  let changed = false;
  for (const p of programmes ?? []) {
    if (!p.takeAttendance || !p.recurring || !p.id) continue;
    const linked = (services ?? []).find((s) => s.id === p.serviceId);
    if (linked && (linked.to ?? '') >= programmeFrom(p)) continue;
    if (linked && (linked.from ?? '') >= programmeFrom(p)) continue;
    await repo.save('programmes', await linkProgrammeSession(repo, p, services)); changed = true;
  }
  return changed;
}
