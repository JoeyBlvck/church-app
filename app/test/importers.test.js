import test from 'node:test';
import assert from 'node:assert/strict';
import { rowsToMemberRecords, normalizePhone, isValidEmail, servicesOnDay, isActiveService, specialOn, specialDates, isSpecialWeek, matchMemberRow, planMemberImport, extractAttendanceEntries, matchIdentifier, planAttendanceImport,
  looksLikeHikvisionLog, parseHikvisionLog, planHikvisionImport, dayNameFor, attendanceTargetForDay, parseClockMinutes, serviceStartFor, mergeArrivals,
  parseDateLoose, splitMinistryNames, matchMinistry, prettyMinistryName } from '../js/importers.js';

// ---- member spreadsheet import ----

test('rowsToMemberRecords maps headers case-insensitively and drops blank cells', () => {
  const csvRows = [
    ['Name', 'Device ID', 'Phone', 'Email', 'Gender', 'Status', 'Birthday', 'Household'],
    ['Ama Mensah', '7', '', 'ama@example.com', 'female', '', '', ''],
    ['', '', '', '', '', '', '', ''], // fully-blank row is skipped entirely
  ];
  assert.deepEqual(rowsToMemberRecords(csvRows), [{ name: 'Ama Mensah', deviceUserId: '7', email: 'ama@example.com', gender: 'female' }]);
});

test('rowsToMemberRecords ignores unrecognized columns and is case-insensitive', () => {
  const csvRows = [['NAME', 'notes', 'STATUS'], ['Kofi', 'ignored', 'visitor']];
  assert.deepEqual(rowsToMemberRecords(csvRows), [{ name: 'Kofi', status: 'visitor' }]);
});

test('matchMemberRow matches by device ID first, then by case-insensitive name', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', deviceUserId: '7' }, { id: 'm2', name: 'Kofi Boateng' }];
  assert.equal(matchMemberRow({ name: 'someone else', deviceUserId: '7' }, members).id, 'm1');
  assert.equal(matchMemberRow({ name: 'kofi boateng' }, members).id, 'm2');
  assert.equal(matchMemberRow({ name: 'Nobody' }, members), null);
});

test('planMemberImport: creates, updates, and skips rows missing a name', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', deviceUserId: '7', phone: '0240000000' }];
  const rows = [
    { name: 'Ama Mensah', deviceUserId: '7', email: 'ama@x.org' }, // matches m1 by device ID -> update
    { name: 'New Person', status: 'visitor' },                      // no match -> create
    { deviceUserId: '99' },                                         // no name -> skip
  ];
  const actions = planMemberImport(rows, members);
  assert.deepEqual(actions[0], { type: 'update', id: 'm1', fields: { name: 'Ama Mensah', deviceUserId: '7', email: 'ama@x.org' } });
  assert.deepEqual(actions[1], { type: 'create', fields: { name: 'New Person', status: 'visitor' } });
  assert.equal(actions[2].type, 'skip');
  assert.equal(actions[2].reason, 'missing name');
});

test('planMemberImport only carries fields the row actually provided, so blanks never overwrite', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', phone: '0240000000', email: 'old@x.org' }];
  const actions = planMemberImport([{ name: 'Ama Mensah', email: 'new@x.org' }], members);
  assert.deepEqual(actions[0].fields, { name: 'Ama Mensah', email: 'new@x.org' }); // no `phone` key at all
});

test('planMemberImport passes a household name through unresolved for the caller to link/create', () => {
  const actions = planMemberImport([{ name: 'Ama', household: 'Mensah family' }], []);
  assert.equal(actions[0].fields.household, 'Mensah family');
});

// ---- Google Form "contact information" sheet ----

const FORM_HEADER = ['Timestamp', 'FULL NAME', 'DATE OF BIRTH', 'GENDER', 'HOME TOWN', 'DEPARTMENT', 'MARIATAL STATUS', 'NUMBER OF CHILDREN', 'CONTACT',
  'WHERE YOU STAY', 'FATHER’S NAME', "MOTHER'S NAME", 'YEAR YOU JOINED THE CHURCH', 'E-MAIL', 'OCCUPATION'];
// A form row, with each answer overridable by column name.
const formRow = (o = {}) => { const d = { Timestamp: '2025-02-16 14:08:43', 'FULL NAME': 'Ama Mensah ', 'DATE OF BIRTH': '2001-06-13', GENDER: 'FEMALE', 'HOME TOWN': 'Dunkwa', DEPARTMENT: 'YOUTH MINISTRY',
  'MARIATAL STATUS': 'SINGLE', 'NUMBER OF CHILDREN': '0', CONTACT: '0559523538', 'WHERE YOU STAY': 'Babianiha', 'FATHER’S NAME': 'Kwame Mensah', "MOTHER'S NAME": 'Esi Mensah',
  'YEAR YOU JOINED THE CHURCH': '2012', 'E-MAIL': 'Ama@Example.com', OCCUPATION: 'Teacher', ...o }; return FORM_HEADER.map((h) => d[h]); };

test('a Google Form sheet maps onto member fields, into their own member fields (not notes)', () => {
  const [r] = rowsToMemberRecords([FORM_HEADER, formRow()]);
  assert.deepEqual(r, { name: 'Ama Mensah', birthday: '2001-06-13', gender: 'female', phone: '0559523538', address: 'Babianiha', email: 'ama@example.com',
    joined: '2012-01-01', ministry: 'YOUTH MINISTRY', hometown: 'Dunkwa', maritalStatus: 'Single', children: '0', occupation: 'Teacher',
    fatherName: 'Kwame Mensah', motherName: 'Esi Mensah' });
});

test('form answers of "None" are treated as empty rather than stored', () => {
  const [r] = rowsToMemberRecords([FORM_HEADER, formRow({ 'E-MAIL': 'None', OCCUPATION: 'None', 'FATHER’S NAME': 'N/A', CONTACT: 'None' })]);
  assert.equal(r.email, undefined); assert.equal(r.phone, undefined); assert.equal(r.issues, undefined);
  assert.equal(r.occupation, undefined); assert.equal(r.fatherName, undefined);
});

test('gender spellings (FEMAL, Female, MALE) all normalize to the two values the app uses', () => {
  const g = (v) => rowsToMemberRecords([FORM_HEADER, formRow({ GENDER: v })])[0].gender;
  assert.deepEqual(['FEMAL', 'Female', 'FEMALE', 'MALE', 'Male'].map(g), ['female', 'female', 'female', 'male', 'male']);
});

test('phone numbers: a lost leading 0 is restored, two run-together numbers are split, a number spreadsheet-mangled into scientific notation is reported', () => {
  const p = (v) => rowsToMemberRecords([FORM_HEADER, formRow({ CONTACT: v })])[0];
  assert.equal(p('559523538').phone, '0559523538');
  assert.equal(p('243477381.0').phone, '0243477381');
  assert.equal(p('024 123 4567').phone, '024 123 4567'); // already fine: left exactly as typed
  const two = p('05481427130548142714');
  assert.equal(two.phone, '0548142713'); assert.equal(two.phone2, '0548142714');
  const slash = p('0241234567 / 0551234567');
  assert.equal(slash.phone, '0241234567'); assert.equal(slash.phone2, '0551234567'); assert.equal(slash.issues, undefined);
  assert.equal(p('241234567,551234567').phone2, '0551234567');
  const excelPair = p('2434773810024370200'); // two numbers an .xlsx stored as one big number
  assert.equal(excelPair.phone, '0243477381'); assert.equal(excelPair.issues[0].field, 'phone2'); assert.equal(excelPair.issues[0].start, '00243702');
  const lost = p('2.43477381002437e+18');
  assert.equal(lost.phone, undefined); assert.equal(lost.issues[0].field, 'phone');
});

test('an invalid email is dropped and reported, not stored', () => {
  const [r] = rowsToMemberRecords([FORM_HEADER, formRow({ 'E-MAIL': 'someone@gmail' })]);
  assert.equal(r.email, undefined); assert.equal(r.issues[0].field, 'email');
});

test('parseDateLoose reads ISO and day/month/year dates, rejects impossible ones', () => {
  assert.equal(parseDateLoose('2001-06-13 00:00:00'), '2001-06-13');
  assert.equal(parseDateLoose('13/06/2001'), '2001-06-13');
  assert.equal(parseDateLoose('06/13/2001'), '2001-06-13'); // 13 can only be a day, whichever way round it's written
  assert.equal(parseDateLoose('31/12/22'), '2022-12-31');
  assert.equal(parseDateLoose('03/04/1990', 'dmy'), '1990-04-03');
  assert.equal(parseDateLoose('03/04/1990', 'mdy'), '1990-03-04');
  assert.equal(parseDateLoose('31/02/2000'), null);
  assert.equal(parseDateLoose('Since birth'), null);
});

test('whether a birthday column is day-first or month-first is judged from the unambiguous dates in it', () => {
  const dob = (rows) => rowsToMemberRecords([FORM_HEADER, ...rows.map((v, i) => formRow({ 'FULL NAME': `P${i}`, 'DATE OF BIRTH': v }))]).map((r) => r.birthday);
  assert.deepEqual(dob(['13/06/2001', '03/04/1990']), ['2001-06-13', '1990-04-03']); // the 13 proves day-first
  assert.deepEqual(dob(['06/13/2001', '03/04/1990']), ['2001-06-13', '1990-03-04']); // the 13 proves month-first
});

test('"year joined" answers: a year or month+year becomes 1 January, a full date is kept, free text goes to notes', () => {
  const j = (v) => rowsToMemberRecords([FORM_HEADER, formRow({ 'YEAR YOU JOINED THE CHURCH': v })])[0];
  assert.equal(j('2012').joined, '2012-01-01');
  assert.equal(j('December 2006').joined, '2006-01-01');
  assert.equal(j('31/12/22').joined, '2022-12-31');
  const birth = j('Since birth');
  assert.equal(birth.joined, undefined); assert.match(birth.notes, /Joined: Since birth/);
});

test('two submissions for the same person merge into one, the later answer winning field by field', () => {
  const rows = rowsToMemberRecords([FORM_HEADER,
    formRow({ Timestamp: '2025-03-02 10:00:00', CONTACT: '0541111111', 'E-MAIL': 'None' }), // later submission is listed first
    formRow({ Timestamp: '2025-02-24 09:00:00', CONTACT: '2.4e+18', 'E-MAIL': 'first@example.com' }),
    formRow({ 'FULL NAME': 'Ama Mensah', 'DATE OF BIRTH': '1980-01-01', CONTACT: '0542222222' }), // same name, different birthday: someone else
  ]);
  assert.equal(rows.length, 2);
  const ama = rows.find((r) => r.birthday === '2001-06-13');
  assert.equal(ama.merged, 2);
  assert.equal(ama.phone, '0541111111');          // the later submission's phone wins
  assert.equal(ama.email, 'first@example.com');   // the earlier one's email survives, the later left it blank
  assert.equal(ama.issues, undefined);            // the earlier submission's bad phone was superseded
  assert.equal(rows.find((r) => r.birthday === '1980-01-01').merged, undefined);
});

test('ministry names: split on commas, match an existing ministry ignoring case and the word "Ministry", title-case a new one', () => {
  assert.deepEqual(splitMinistryNames('WOMEN MINISTRY, CHILDREN MINISTRY'), ['WOMEN MINISTRY', 'CHILDREN MINISTRY']);
  assert.deepEqual(splitMinistryNames('None'), []);
  const mins = [{ id: 'y', name: 'Youth' }, { id: 'w', name: 'Women Ministry' }];
  assert.equal(matchMinistry('YOUTH MINISTRY', mins).id, 'y');
  assert.equal(matchMinistry('women', mins).id, 'w');
  assert.equal(matchMinistry('MEN MINISTRY', mins), null);
  assert.equal(prettyMinistryName('MEN MINISTRY'), 'Men Ministry');
});

test('planMemberImport passes ministry, issues and merged count through for the view to act on', () => {
  const [a] = planMemberImport(rowsToMemberRecords([FORM_HEADER, formRow({ CONTACT: '2.4e+18' }), formRow({ CONTACT: '2.4e+18', Timestamp: '2025-03-01 00:00:00' })]), []);
  assert.equal(a.type, 'create'); assert.equal(a.fields.ministry, 'YOUTH MINISTRY');
  assert.equal(a.merged, 2); assert.equal(a.issues[0].field, 'phone');
});

// ---- attendance spreadsheet import ----

test('extractAttendanceEntries drops a recognizable header row and blank lines', () => {
  assert.deepEqual(extractAttendanceEntries([['Name'], ['Ama Mensah'], [''], ['Kofi Boateng']]), ['Ama Mensah', 'Kofi Boateng']);
});

test('extractAttendanceEntries works with no header row at all', () => {
  assert.deepEqual(extractAttendanceEntries([['Ama Mensah'], ['7']]), ['Ama Mensah', '7']);
});

test('extractAttendanceEntries accepts a Device ID header too', () => {
  assert.deepEqual(extractAttendanceEntries([['Device ID'], ['7'], ['9']]), ['7', '9']);
});

test('matchIdentifier matches by device ID or case-insensitive name', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', deviceUserId: '7' }, { id: 'm2', name: 'Kofi Boateng' }];
  assert.equal(matchIdentifier('7', members).id, 'm1');
  assert.equal(matchIdentifier('kofi boateng', members).id, 'm2');
  assert.equal(matchIdentifier('nobody', members), null);
});

test('planAttendanceImport reports matched member IDs and unmatched entries', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', deviceUserId: '7' }, { id: 'm2', name: 'Kofi Boateng' }];
  const { presentIds, unmatched } = planAttendanceImport(['7', 'Kofi Boateng', 'Ghost Person'], members);
  assert.deepEqual(presentIds.sort(), ['m1', 'm2']);
  assert.deepEqual(unmatched, ['Ghost Person']);
});

test('planAttendanceImport de-duplicates repeated matches to the same member', () => {
  const members = [{ id: 'm1', name: 'Ama Mensah', deviceUserId: '7' }];
  const { presentIds } = planAttendanceImport(['7', 'Ama Mensah'], members);
  assert.deepEqual(presentIds, ['m1']);
});

// ---- Hikvision clock-in device "record list" export ----

const HIK_HEADER = ['sName', 'sJobNo', 'sCard', 'Date', 'Time', 'IN/OUT', 'ReadID', 'EventMainCode', 'EventSubCode', 'AttendanceStatus', 'SerialNo'];
const hikRow = (name, jobNo, date, time, status = 'checkIn') => [`'${name}`, `'${jobNo}`, "'NULL", date, time, "'IN", '1', '5', '38', status, '1'];

test('looksLikeHikvisionLog recognizes the device export header and rejects the plain one-column format', () => {
  assert.equal(looksLikeHikvisionLog([HIK_HEADER]), true);
  assert.equal(looksLikeHikvisionLog([['Name'], ['Ama Mensah']]), false);
  assert.equal(looksLikeHikvisionLog([]), false);
});

test('parseHikvisionLog strips the leading quote marks, converts M/D/YYYY dates, and collapses repeat swipes to one entry per person per day', () => {
  const rows = [HIK_HEADER,
    hikRow('Philip Abebreseh', '27', '1/2/2025', '7:08:04', 'checkIn'),
    hikRow('Philip Abebreseh', '27', '1/2/2025', '17:31:00', 'checkOut'), // same person, same day -> collapses
    hikRow('Steven Baidoo', '17', '1/2/2025', '7:18:29', 'checkIn'),
  ];
  const entries = parseHikvisionLog(rows);
  assert.deepEqual(entries.map(({ times, ...e }) => e), [
    { date: '2025-01-02', name: 'Philip Abebreseh', jobNo: '27', minutes: 7 * 60 + 8 + 4 / 60 }, // the earliest swipe is the arrival
    { date: '2025-01-02', name: 'Steven Baidoo', jobNo: '17', minutes: 7 * 60 + 18 + 29 / 60 },
  ]);
  // every swipe of the day is kept as well, for a day with a morning and an evening session
  assert.deepEqual(entries[0].times, [7 * 60 + 8 + 4 / 60, 17 * 60 + 31]);
});

test('a special week with a morning and an evening session splits a day\'s scans between them', async () => {
  const { attendanceTargetsForDay, sessionsOn } = await import('../js/importers.js');
  const easter = { id: 'ez', kind: 'special', name: 'Easter Convention', from: '2027-03-26', to: '2027-03-29', start: '09:00',
    sessions: [{ key: 'm', name: 'Morning session', start: '09:00', end: '12:00', days: ['Saturday', 'Sunday', 'Monday'] }, { key: 'e', name: 'Evening session', start: '18:00', end: '21:00' }] };
  // Friday: evening only
  const fri = attendanceTargetsForDay('2027-03-26', [], { services: [easter] });
  assert.deepEqual(fri.map((t) => t.service), ['Easter Convention · Evening session']);
  // Saturday: both, split halfway between 12:00 and 18:00
  const sat = attendanceTargetsForDay('2027-03-27', [], { services: [easter] });
  assert.deepEqual(sat.map((t) => [t.service, t.start, t.from, t.to]), [['Easter Convention · Morning session', '09:00', 0, 15 * 60], ['Easter Convention · Evening session', '18:00', 15 * 60, 24 * 60]]);
  // a special week without sessions is one gathering, as before
  assert.equal(sessionsOn('2027-03-27', { ...easter, sessions: undefined }).length, 1);
  // a normal Sunday is one target with its start time
  const sun = attendanceTargetsForDay('2027-03-21', [], { services: [{ id: 's', name: 'Sunday service', day: 'Sunday', start: '08:30', active: true }] });
  assert.deepEqual(sun.map((t) => [t.service, t.start]), [['Sunday service', '08:30']]);
});

test('parseHikvisionLog drops swipes with no enrolled name ("NULL")', () => {
  const rows = [HIK_HEADER, hikRow('NULL', '', '4/7/2025', '19:28:57', 'undefined')];
  assert.deepEqual(parseHikvisionLog(rows), []);
});

test('planHikvisionImport marks an already-known member present by device ID or name, with no create/backfill', () => {
  const members = [{ id: 'm1', name: 'Philip Abebreseh', deviceUserId: '27' }, { id: 'm2', name: 'Steven Baidoo' }];
  const entries = [{ date: '2025-01-02', name: 'Philip Abebreseh', jobNo: '27' }, { date: '2025-01-02', name: 'Steven Baidoo', jobNo: '17' }];
  const plan = planHikvisionImport(entries, members);
  assert.deepEqual(plan.days, [{ date: '2025-01-02', keys: ['m1', 'm2'] }]);
  assert.deepEqual(plan.toCreate, []);
  // Steven matched by name only, and the log has a job number (17) he doesn't have on file yet
  assert.deepEqual(plan.toBackfill, [{ id: 'm2', deviceUserId: '17' }]);
});

test('planHikvisionImport queues an unrecognized person to create exactly once, however many days they appear', () => {
  const entries = [
    { date: '2025-01-02', name: 'New Person', jobNo: '40' },
    { date: '2025-01-09', name: 'New Person', jobNo: '40' },
  ];
  const plan = planHikvisionImport(entries, []);
  assert.deepEqual(plan.toCreate, [{ key: 'new:40', name: 'New Person', deviceUserId: '40' }]);
  assert.deepEqual(plan.days, [
    { date: '2025-01-02', keys: ['new:40'] },
    { date: '2025-01-09', keys: ['new:40'] },
  ]);
});

test('planHikvisionImport groups multiple people into the same day and sorts days chronologically', () => {
  const entries = [
    { date: '2025-01-09', name: 'Later Person', jobNo: '5' },
    { date: '2025-01-02', name: 'Earlier Person', jobNo: '6' },
  ];
  const plan = planHikvisionImport(entries, []);
  assert.deepEqual(plan.days.map((d) => d.date), ['2025-01-02', '2025-01-09']);
});

// ---- attributing a clock-in day to a service/ministry ----

test('dayNameFor reads the date as UTC regardless of the machine\'s own time zone', () => {
  // 2026-09-27 is a Sunday, 2026-09-30 a Wednesday (fixed dates, checked against a calendar).
  assert.equal(dayNameFor('2026-09-27'), 'Sunday');
  assert.equal(dayNameFor('2026-09-30'), 'Wednesday');
});

test('attendanceTargetForDay: Sunday always goes to the main service, no ministry needed', () => {
  assert.deepEqual(attendanceTargetForDay('2026-09-27', []), { ministryId: undefined, service: 'Sunday service' });
  // Even when a ministry happens to also meet on Sunday, Sunday still wins.
  const ministries = [{ id: 'yth', name: 'Youth', meetDays: ['Sunday'] }];
  assert.deepEqual(attendanceTargetForDay('2026-09-27', ministries), { ministryId: undefined, service: 'Sunday service' });
  // sundayService is configurable.
  assert.deepEqual(attendanceTargetForDay('2026-09-27', [], { sundayService: 'Main service' }), { ministryId: undefined, service: 'Main service' });
});

test('attendanceTargetForDay: a weekday with one matching ministry files under that ministry', () => {
  const ministries = [{ id: 'yth', name: 'Youth', meetDays: ['Wednesday'] }, { id: 'wm', name: 'Women', meetDay: 'Friday' }];
  assert.deepEqual(attendanceTargetForDay('2026-09-30', ministries), { ministryId: 'yth', service: 'Youth meeting' });
});

test('attendanceTargetForDay: a weekday with no ministry meeting scheduled is skipped (null)', () => {
  const ministries = [{ id: 'yth', name: 'Youth', meetDays: ['Friday'] }];
  assert.equal(attendanceTargetForDay('2026-09-30', ministries), null);
  assert.equal(attendanceTargetForDay('2026-09-30', []), null);
});

test('attendanceTargetForDay: two ministries meeting the same day pick one alphabetically by name', () => {
  const ministries = [{ id: 'yth', name: 'Youth', meetDays: ['Wednesday'] }, { id: 'chr', name: 'Choir', meetDays: ['Wednesday'] }];
  assert.deepEqual(attendanceTargetForDay('2026-09-30', ministries), { ministryId: 'chr', service: 'Choir meeting' });
});

test('planMemberImport passes the profile fields (hometown, marital status, children, occupation, parents) through to the member', () => {
  const [r] = rowsToMemberRecords([FORM_HEADER, formRow()]);
  const [a] = planMemberImport([r], []);
  assert.equal(a.type, 'create');
  assert.deepEqual([a.fields.hometown, a.fields.maritalStatus, a.fields.children, a.fields.occupation, a.fields.fatherName, a.fields.motherName],
    ['Dunkwa', 'Single', '0', 'Teacher', 'Kwame Mensah', 'Esi Mensah']);
  assert.equal(a.fields.notes, undefined);
});

test('emails with capital letters are lowercased and kept; only ones that are not real addresses are reported', () => {
  const [ok] = rowsToMemberRecords([FORM_HEADER, formRow({ 'E-MAIL': ' CillaOwusu534@Gmail.COM ' })]);
  assert.equal(ok.email, 'cillaowusu534@gmail.com'); assert.equal(ok.issues, undefined);
  const [bad] = rowsToMemberRecords([FORM_HEADER, formRow({ 'E-MAIL': 'Paulafugu@icloud' })]);
  assert.equal(bad.email, undefined); assert.equal(bad.issues[0].field, 'email');
});

// ---- lateness (the device only reports when someone scanned; the church's own start time decides) ----

test('parseClockMinutes reads the time shapes a device or export uses, and nothing else', () => {
  assert.equal(parseClockMinutes('7:08:04'), 7 * 60 + 8 + 4 / 60);
  assert.equal(parseClockMinutes('08:30'), 510);
  assert.equal(parseClockMinutes('8:05 AM'), 485);
  assert.equal(parseClockMinutes('1:15 PM'), 13 * 60 + 15);
  assert.equal(parseClockMinutes('12:05 AM'), 5);
  assert.equal(parseClockMinutes('2026-11-15T08:12:03+00:00'), 8 * 60 + 12 + 3 / 60); // wall clock; the zone suffix is ignored
  assert.equal(parseClockMinutes(''), null);
  assert.equal(parseClockMinutes('no time here'), null);
  assert.equal(parseClockMinutes('25:00'), null);
});

test('serviceStartFor finds the start time for the weekday of a date', () => {
  const times = { sunday: '08:00', wednesday: '18:30' };
  assert.equal(serviceStartFor('2026-09-27', times), '08:00');   // a Sunday
  assert.equal(serviceStartFor('2026-09-30', times), '18:30');   // a Wednesday
  assert.equal(serviceStartFor('2026-09-29', times), null);      // a Tuesday: none set
  assert.equal(serviceStartFor('2026-09-27', undefined), null);
  assert.equal(serviceStartFor('2026-09-27', { sunday: 'soon' }), null);
});

test('mergeArrivals: on time is present, after start + grace is late, exactly at the limit is still on time', () => {
  const r = mergeArrivals(undefined, [{ id: 'a', minutes: 7 * 60 + 50 }, { id: 'b', minutes: 8 * 60 + 30 }, { id: 'c', minutes: 8 * 60 + 31 }], { start: '08:00', graceMinutes: 30 });
  assert.deepEqual(r, { presentIds: ['a', 'b'], lateIds: ['c'], excusedIds: [] });
});

test('mergeArrivals: no start time for the day means everyone is present; an unknown arrival time is never late', () => {
  assert.deepEqual(mergeArrivals(undefined, [{ id: 'a', minutes: 15 * 60 }], { start: null }), { presentIds: ['a'], lateIds: [], excusedIds: [] });
  assert.deepEqual(mergeArrivals(undefined, [{ id: 'a', minutes: null }], { start: '08:00', graceMinutes: 0 }), { presentIds: ['a'], lateIds: [], excusedIds: [] });
});

test('mergeArrivals: someone already recorded keeps their status; device presence replaces a manual excused', () => {
  const existing = { presentIds: ['early'], lateIds: ['slow'], excusedIds: ['away', 'sick'] };
  const r = mergeArrivals(existing, [{ id: 'early', minutes: 9 * 60 }, { id: 'slow', minutes: 7 * 60 }, { id: 'away', minutes: 7 * 60 + 45 }], { start: '08:00', graceMinutes: 30 });
  assert.deepEqual(r.presentIds.sort(), ['away', 'early']);
  assert.deepEqual(r.lateIds, ['slow']);
  assert.deepEqual(r.excusedIds, ['sick']);
});

test('planHikvisionImport carries each person\'s first arrival per day, only when the log had times', () => {
  const entries = [{ date: '2025-01-02', name: 'A', jobNo: '1', minutes: 500 }, { date: '2025-01-02', name: 'A', jobNo: '1', minutes: 480 }, { date: '2025-01-02', name: 'B', jobNo: '2' }];
  const plan = planHikvisionImport(entries, []);
  assert.deepEqual(plan.days[0].first, { 'new:1': 480 });
  assert.equal('first' in planHikvisionImport([{ date: '2025-01-02', name: 'B', jobNo: '2' }], []).days[0], false);
});

test('problems keep what was typed, for the review window', () => {
  const r = (cols) => rowsToMemberRecords([FORM_HEADER, formRow(cols)])[0];
  const y = r({ 'DATE OF BIRTH': '1996' });
  assert.equal(y.birthday, undefined); assert.equal(y.issues[0].field, 'birthday'); assert.equal(y.issues[0].year, '1996'); assert.match(y.issues[0].message, /only the year/);
  const e = r({ 'E-MAIL': 'ankrahrichmond2001' });
  assert.equal(e.issues[0].field, 'email'); assert.equal(e.issues[0].value, 'ankrahrichmond2001');
});

test('normalizePhone and isValidEmail (used when fixing an upload)', () => {
  assert.equal(normalizePhone('24 123 4567'), '0241234567');
  assert.equal(normalizePhone('+233 24 123 4567'), '0241234567');
  assert.equal(normalizePhone(''), '');
  assert.equal(normalizePhone('hello'), null);
  assert.equal(isValidEmail('kofi@gmail.com'), true);
  assert.equal(isValidEmail('kofi@gmail'), false);
  assert.equal(isValidEmail('kofigmail.com'), false);
});

test('weekly services decide where a day\'s clock-in scans go and when lateness starts', () => {
  const services = [
    { id: 's1', name: 'Sunday service', day: 'Sunday', start: '08:00' },
    { id: 's2', name: 'Tuesday Bible studies', day: 'Tuesday', start: '18:00' },
    { id: 's3', name: 'Early prayer', day: 'Tuesday', start: '6:00' },
    { id: 's4', name: 'Old Friday vigil', day: 'Friday', start: '21:00', active: false },
  ];
  const ministries = [{ id: 'm1', name: 'Choir', meetDays: ['Friday'] }];
  // 2026-12-29 is a Tuesday, 2027-01-01 a Friday, 2027-01-03 a Sunday, 2027-01-04 a Monday
  assert.deepEqual(attendanceTargetForDay('2026-12-29', ministries, { services }), { ministryId: undefined, service: 'Early prayer', serviceId: 's3' }); // earliest that day
  assert.equal(serviceStartFor('2026-12-29', {}, services), '6:00');
  assert.deepEqual(attendanceTargetForDay('2027-01-01', ministries, { services }), { ministryId: 'm1', service: 'Choir meeting' }); // paused service -> the ministry
  assert.equal(attendanceTargetForDay('2027-01-03', ministries, { services }).serviceId, 's1');
  assert.equal(attendanceTargetForDay('2027-01-04', ministries, { services }), null); // nothing on Mondays
  assert.equal(serviceStartFor('2027-01-04', { monday: '17:00' }, services), '17:00'); // the old Settings time still works where no service has one
  assert.deepEqual(servicesOnDay('Tuesday', services).map((x) => x.id), ['s3', 's2']);
  assert.equal(isActiveService(services[3]), false);
});

test('a special week (Revival Week) takes over clock-in on its dates', () => {
  const services = [
    { id: 's2', name: 'Tuesday Bible studies', day: 'Tuesday', start: '18:00' },
    { id: 'rv', kind: 'special', name: 'Revival Week', from: '2027-01-04', to: '2027-01-08', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], start: '19:00' },
    { id: 'cx', kind: 'special', name: 'Cancelled convention', from: '2027-02-01', to: '2027-02-03', active: false },
  ];
  assert.deepEqual(attendanceTargetForDay('2027-01-05', [], { services }), { ministryId: undefined, service: 'Revival Week', serviceId: 'rv' }); // a Tuesday inside it
  assert.equal(serviceStartFor('2027-01-05', {}, services), '19:00');
  assert.equal(attendanceTargetForDay('2027-01-12', [], { services }).service, 'Tuesday Bible studies'); // the Tuesday after: back to normal
  assert.equal(specialOn('2027-01-09', services), null); // Saturday is not one of its days
  assert.equal(specialOn('2027-02-02', services), null); // cancelled
  assert.deepEqual(specialDates(services[1]), ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']);
  assert.equal(isActiveService(services[1]), false); // never shows up as a weekly service
  assert.equal(isSpecialWeek(services[1]), true);
});

test('names typed all small or all capitals are tidied, mixed ones kept', async () => {
  const { tidyNameCase } = await import('../js/importers.js');
  assert.equal(tidyNameCase('kofi boateng'), 'Kofi Boateng');
  assert.equal(tidyNameCase('AKOSUA ASANTE-MENSAH'), 'Akosua Asante-Mensah');
  assert.equal(tidyNameCase('mary-jane ADDO'), 'Mary-Jane Addo');
  assert.equal(tidyNameCase('Kofi deGraft'), 'Kofi deGraft');
  assert.equal(tidyNameCase("ama o'neil"), "Ama O'Neil");
});
