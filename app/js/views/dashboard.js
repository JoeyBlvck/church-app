import { h, byName, sum, money, today, fmtDate, monthKey, barChart, ringStat, relTime, empty, attendanceCount, signedAmount,
  nextOccurrence, daysUntil, countdownLabel, fitLogoToBackground, dateKey, avatar, segmentDonut, genderSplit, modal, ageFromBirthday } from '../ui.js';
import { icon } from '../icons.js';
import { rollYearlyProgrammes } from '../programme-link.js';
import { STATUSES, showMembersFiltered } from './members.js';
import { showMinistriesWithoutMeetingDay } from './ministries.js';
import { openServicePage } from './services.js';
import { DAY_NAMES, parseClockMinutes, serviceStartFor, servicesOnDay, isActiveService, specialOn, sessionsOn, sessionServiceName } from '../importers.js';
import { isLocalEdition } from '../config.js';

// Home's giving chart: which month it shows (0 = this month, -1 = last month…) and whether it shows the
// days of that month or the last six months. Kept while the app redraws.
let giveOffset = 0, giveView = 'days';

export async function dashboardView({ repo, user, ministries, members, go, quick, popup, tabs = [] }) {
  const role = user.role;
  const wantsFinance = ['owner', 'admin', 'treasurer'].includes(role);
  const wantsPeople = role !== 'treasurer';
  const canManage = ['owner', 'admin'].includes(role);
  const [tx, att, updates, messages, programmesRaw, churchName, settingsList, funds, regs, backupInfo] = await Promise.all([wantsFinance ? repo.list('transactions') : [], wantsPeople ? repo.list('attendance') : [],
    wantsPeople ? repo.list('ministryUpdates') : [], wantsPeople ? repo.list('messages') : [], repo.list('programmes'), repo.churchName(), repo.list('settings'),
    wantsFinance ? repo.list('funds') : [], wantsPeople ? repo.list('registrations') : [],
    isLocalEdition && canManage ? repo.backupStatus().catch(() => null) : null]);
  let allServices = wantsPeople ? await repo.list('services').catch(() => []) : []; // the Services tab
  // A yearly programme that takes attendance gets next year's sessions set up once this year's has passed.
  if (wantsPeople && ['owner', 'admin', 'secretary'].includes(user.role) && await rollYearlyProgrammes(repo, programmesRaw, allServices).catch(() => false)) allServices = await repo.list('services').catch(() => allServices);
  const weekly = allServices.filter(isActiveService);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  const month = monthKey(today());
  // whichever programmes (Harvest, Convention, Watch Night…) fall within the next two
  // weeks, nearest first — every role sees this, since it's not ministry- or role-specific.
  const soonProgrammes = programmesRaw.map((p) => { const occ = nextOccurrence(p.date, p.recurring); return { ...p, occ, days: daysUntil(occ) }; })
    .filter((p) => p.days >= 0 && p.days <= 14).sort((a, b) => a.days - b.days);
  const income = (list) => list.filter((t) => t.type !== 'expense');
  // one of HotspotHub's four tone accents per tile (colors the top tab + icon box) — cycling
  // by which screen the tile links to, so the same screen always gets the same tone.
  const TILE_TONE = { members: 'tone-blue', ministries: 'tone-teal', attendance: 'tone-purple', finance: 'tone-orange' };
  const QA_TONE = { attendance: 'tone-purple', finance: 'tone-orange', members: 'tone-blue', announcements: 'tone-teal' };
  // extra: a second, smaller line under the label (the giving box's "Today GHS 250.00").
  const tile = (ic, n, l, tab, extra) => h('div', { class: `card stat tile ${TILE_TONE[tab] ?? ''} ${tab ? 'click' : ''}`.trim(), onclick: tab && (() => go(tab)) },
    h('span', { class: 'stat-ico' }, icon(ic, { size: 19 })), h('div', { class: 'stat-body' }, h('b', {}, n), h('span', {}, l), extra && h('small', { class: 'tile-extra' }, extra)));

  const church = att.filter((a) => !a.ministryId).sort((a, b) => b.date.localeCompare(a.date));
  const attChart = church.slice(0, 8).reverse().map((a) => ({ label: a.date.slice(5), value: attendanceCount(a) }));
  const months = [...Array(6)].map((_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (5 - i)); return dateKey(d).slice(0, 7); }); // local month, not UTC (toISOString would shift near a month boundary)
  const giveChart = months.map((mo) => ({ label: mo.slice(5), value: sum(income(tx).filter((t) => monthKey(t.date) === mo), signedAmount) }));

  // this week's attendance (all services, last 7 days including today)
  const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 6);
  const weekAgoStr = dateKey(weekAgo); // local calendar day, not UTC (see today()'s own comment in ui.js)
  const weekAttendance = sum(att.filter((a) => a.date >= weekAgoStr), attendanceCount);

  // members by status, one ring-with-percentage widget per status
  const RING_COLORS = ['var(--tone-blue)', 'var(--tone-teal)', 'var(--tone-purple)', 'var(--mute)'];
  const statusCounts = STATUSES.map((s) => ({ label: s, value: members.filter((m) => m.status === s).length }));
  const statusTotal = sum(statusCounts, (s) => s.value);

  // people who need attention
  const thisMonth = new Date().getMonth();
  const birthdays = members.filter((m) => m.birthday && new Date(m.birthday + 'T00:00:00').getMonth() === thisMonth)
    .sort((a, b) => a.birthday.slice(8).localeCompare(b.birthday.slice(8)));
  const visitors = members.filter((m) => m.status === 'visitor');
  const recent = church.slice(0, 3);
  // Late still counts as "seen" here — they showed up, just not on time — so only Present/Late
  // keep someone off this list; Excused does not (a known reason for missing is still worth a
  // pastoral check-in, same as before Late/Excused existed).
  const seenIn = (a, id) => a.presentIds?.includes(id) || a.lateIds?.includes(id);
  const absent = recent.length === 3 ? members.filter((m) => m.status === 'member' && att.some((a) => seenIn(a, m.id)) && !recent.some((a) => seenIn(a, m.id))) : [];

  // `all`: show every item (scrolling if there are many) instead of the first six and "+ N more".
  const list = (title, items, render, none, { all = false } = {}) => h('div', { class: 'card' }, h('b', {}, title),
    items.length ? h('ul', { class: 'plain', style: all && items.length > 8 ? 'max-height:300px;overflow-y:auto;' : '' }, (all ? items : items.slice(0, 6)).map((x) => h('li', {}, render(x)))) : h('p', { class: 'hint' }, none),
    !all && items.length > 6 && h('p', { class: 'hint' }, `+ ${items.length - 6} more`));

  // ---- recent activity feed: merge announcements, newly added members and attendance
  // takes already loaded above — no extra collections or requests, just re-sort what's here.
  const activity = [
    ...messages.map((m) => ({ date: m.date, at: m.at ?? 0, ic: 'notices', text: `${m.author} posted: ${m.text.length > 70 ? m.text.slice(0, 70) + '…' : m.text}` })),
    ...members.filter((m) => m.joined).map((m) => ({ date: m.joined, at: 0, ic: 'members', text: `${m.name} joined the church` })),
    ...att.map((a) => ({ date: a.date, at: 0, ic: 'attendance', text: `${a.service}${a.ministryId ? '' : ' (whole church)'} — ${attendanceCount(a)} present` })),
  ].sort((x, y) => y.date.localeCompare(x.date) || y.at - x.at).slice(0, 5);

  const todayStr = today();
  const now = new Date();
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const firstNames = (list, n = 2) => { const names = list.slice(0, n).map((m) => m.name.split(' ')[0]); return list.length > n ? `${names.join(', ')} and ${list.length - n} more` : names.join(' and '); };

  // ---- Today strip: what is on today, in time order, with "Now" on the one happening.
  // Sunday is the main service; any other day lists the ministries that meet that day (their own
  // meeting time, or the day's start time from Settings), plus programmes falling today.
  const dayName = DAY_NAMES[now.getDay()];
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const timeOf = (t) => (t ? parseClockMinutes(t) : null);
  const meetDays = (m) => (m.meetDays?.length ? m.meetDays : m.meetDay ? [m.meetDay] : []);
  const happeningOn = (date) => {
    const day = DAY_NAMES[date.getDay()], key = dateKey(date);
    const items = [];
    // The church's weekly services for that day (Services tab); with none set up, Sunday still has its service.
    // A special week (Revival Week…) on that day takes the place of the usual services and meetings.
    const special = specialOn(key, allServices);
    if (special) {
      // one item per session (Morning session, Evening session), or the special week itself
      for (const x of sessionsOn(key, special)) items.push({ name: sessionServiceName(special, x), time: x.start || null, ministryId: undefined, serviceId: special.id, tab: 'services' });
      // A programme that takes attendance IS this special week (its sessions), so it isn't listed a second time.
      for (const p of programmesRaw) if (dateKey(nextOccurrence(p.date, p.recurring)) === key && special.programmeId !== p.id) items.push({ name: p.name, time: null, programme: true, tab: 'programmes' });
      return items.sort((a, b) => (timeOf(a.time) ?? 9999) - (timeOf(b.time) ?? 9999));
    }
    const svcs = servicesOnDay(day, weekly);
    for (const sv of svcs) items.push({ name: sv.name, time: sv.start || null, ministryId: undefined, serviceId: sv.id, tab: 'services' });
    if (!svcs.length && day === 'Sunday') items.push({ name: 'Sunday service', time: serviceStartFor(key, cs.serviceTimes), ministryId: undefined, tab: 'attendance' });
    for (const m of ministries.filter((x) => meetDays(x).includes(day)).sort(byName))
      items.push({ name: `${m.name} meeting`, time: m.meetTime || serviceStartFor(key, cs.serviceTimes, weekly), ministryId: m.id, tab: 'attendance' });
    for (const p of programmesRaw) if (dateKey(nextOccurrence(p.date, p.recurring)) === key) items.push({ name: p.name, time: null, programme: true, tab: 'programmes' });
    return items.sort((a, b) => (timeOf(a.time) ?? 9999) - (timeOf(b.time) ?? 9999));
  };
  const todayItems = wantsPeople ? happeningOn(now) : [];
  for (const it of todayItems) {
    const rec = !it.programme && att.find((a) => a.date === todayStr && (it.ministryId ? a.ministryId === it.ministryId : !a.ministryId && (!it.serviceId || a.serviceId === it.serviceId || a.service === it.name)));
    it.count = rec ? attendanceCount(rec) : null;
    const start = timeOf(it.time);
    it.state = start == null ? 'today' : nowMin > start + 150 ? 'done' : nowMin >= start - 20 ? 'now' : 'later';
  }
  const nextIdx = todayItems.findIndex((it) => it.state === 'later');
  let comingUp = null;
  if (wantsPeople && !todayItems.length) for (let i = 1; i <= 7 && !comingUp; i++) {
    const d = new Date(now); d.setDate(d.getDate() + i);
    const first = happeningOn(d)[0];
    if (first) comingUp = { ...first, when: i === 1 ? 'tomorrow' : DAY_NAMES[d.getDay()] };
  }
  const fmtTime = (t) => { const m = timeOf(t); if (m == null) return ''; const hh = Math.floor(m / 60), mm = Math.round(m % 60); return `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`; };
  const todayStrip = wantsPeople && h('div', { class: 'today-strip' },
    h('div', { class: 'today-label' }, h('b', {}, 'Today'), h('span', {}, now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }))),
    h('div', { class: 'today-items' }, todayItems.length
      ? todayItems.map((it, i) => h('button', { type: 'button', class: `today-item ${it.state} ${i === nextIdx ? 'next' : ''}`, onclick: () => { if (it.serviceId) openServicePage(it.serviceId); go(it.tab); } },
          icon(it.programme ? 'calendar' : 'attendance', { size: 15 }),
          h('span', { class: 'today-name' }, it.name, it.time && h('em', {}, fmtTime(it.time))),
          it.state === 'now' ? h('span', { class: 'today-badge now' }, 'Now')
            : it.count != null ? h('span', { class: 'today-badge done' }, `${it.count} present`)
            : i === nextIdx ? h('span', { class: 'today-badge' }, 'Next') : null))
      : h('span', { class: 'today-empty' }, comingUp ? `Nothing on today. Next: ${comingUp.name}, ${comingUp.when}${comingUp.time ? ` at ${fmtTime(comingUp.time)}` : ''}.` : 'Nothing on the calendar this week.')),
    h('button', { type: 'button', class: 'today-go', title: 'Open Attendance', 'aria-label': 'Open Attendance', onclick: () => go('attendance') }, '›'));

  // ---- Needs attention: up to four cards, each one job with a button that goes straight to it.
  const attention = [];
  if (backupInfo) {
    const driveDays = backupInfo.lastOnDrive ? Math.floor((Date.now() - backupInfo.lastOnDrive) / 86_400_000) : null;
    if (!backupInfo.extraDir) attention.push({ tone: 'bad', ic: 'shield', cat: 'Backups', title: 'No USB backup yet', text: 'If this computer breaks, the records go with it. Turn on backups to a USB drive.', act: 'Set up USB backup', run: () => quick('settings', 'reveal:backup-card') });
    else if (driveDays === null || driveDays >= 7) attention.push({ tone: 'bad', ic: 'shield', cat: 'Backups', title: driveDays === null ? 'USB drive has no backup' : `USB backup is ${driveDays} days old`, text: 'Plug in the USB drive and press Back up now.', act: 'Open backups', run: () => quick('settings', 'reveal:backup-card') });
  }
  // (Members who missed the last 3 services have their own card, "Haven't been coming", beside Faithful attenders.)
  if (wantsPeople && visitors.length) attention.push({ tone: 'blue', ic: 'members', cat: 'Visitors', title: `${plural(visitors.length, 'visitor')} to follow up`, text: `${firstNames(visitors)} — call or visit and invite them back.`, act: 'Open visitors', run: () => { showMembersFiltered({ status: 'visitor' }); go('members'); } });
  const usesDevice = members.some((m) => m.deviceUserId);
  const noDeviceId = usesDevice ? members.filter((m) => !m.deviceUserId && !['inactive', 'deceased'].includes(m.status)) : [];
  if (wantsPeople && noDeviceId.length) attention.push({ tone: 'purple', ic: 'fingerprint', cat: 'Clock-in device', title: `${plural(noDeviceId.length, 'member')} without a clock-in ID`, text: 'Their scans on the device are not counted until their member record has the device number.', act: 'Add IDs', run: () => { showMembersFiltered({ clockin: 'missing' }); go('members'); } });
  const noMeetDay = usesDevice ? ministries.filter((m) => !meetDays(m).length) : [];
  if (wantsPeople && noMeetDay.length) attention.push({ tone: 'purple', ic: 'church', cat: 'Ministries', title: `${plural(noMeetDay.length, 'ministry', 'ministries')} with no meeting day`, text: `${noMeetDay.slice(0, 2).map((m) => m.name).join(', ')} — clock-in scans for their meetings are skipped.`, act: 'Set meeting days', run: () => { showMinistriesWithoutMeetingDay(); go('ministries'); } });
  // Today's birthdays open in a pop-up over Home: who, how old, and a Call or WhatsApp greeting for each.
  const birthdayPopup = () => {
    const wa = (m) => `https://wa.me/${m.phone.replace(/\D/g, '').replace(/^0/, '233')}?text=${encodeURIComponent(`Happy birthday, ${m.name.split(' ')[0]}! 🎂 Wishing you God's blessings on your special day. From all of us at ${churchName || 'church'}.`)}`;
    const dlg = modal(`${plural(bdToday.length, 'birthday')} today 🎂`, h('div', {},
      h('ul', { class: 'away-list bd-list' }, bdToday.sort(byName).map((m) => h('li', {},
        avatar(m.name, m.photo, 36),
        h('button', { type: 'button', class: 'away-who', title: `Open ${m.name}'s profile`, onclick: async () => { dlg.close(); if (!tabs.includes('members')) return; (await import('./members.js')).showMemberProfile(m.id, { label: 'Home', tab: 'dashboard' }); go('members'); } },
          h('b', {}, m.name), h('span', {}, [ageFromBirthday(m.birthday) != null && `Turns ${ageFromBirthday(m.birthday)} today`, m.phone].filter(Boolean).join(' · '))),
        h('div', { class: 'away-actions' },
          m.phone && h('a', { class: 'icon-btn', href: `tel:${m.phone}`, title: `Call ${m.phone}`, 'aria-label': `Call ${m.name}` }, icon('phone', { size: 15 })),
          m.phone && h('a', { class: 'icon-btn', href: wa(m), target: '_blank', rel: 'noopener', title: 'Send a WhatsApp greeting', 'aria-label': `WhatsApp ${m.name}` }, icon('chat', { size: 15 })))))),
      h('p', { class: 'hint' }, 'The WhatsApp button opens a greeting ready to send.')));
  };
  const bdToday = members.filter((m) => m.birthday && m.birthday.slice(5) === todayStr.slice(5));
  if (wantsPeople && bdToday.length) attention.push({ tone: 'blue', ic: 'cake', cat: 'Birthdays', title: `${plural(bdToday.length, 'birthday')} today`, text: `${firstNames(bdToday, 3)} — send a greeting.`, act: 'See who', run: () => birthdayPopup() });
  // Only four cards fit; the rest go to the bell. Backups and today's birthdays come first (a birthday
  // only matters today), then the others in the order above.
  const FIRST = { Backups: 0, Birthdays: 1 };
  attention.sort((a, b) => (FIRST[a.cat] ?? 2) - (FIRST[b.cat] ?? 2));
  // Four cards show; "Show N more" opens the rest right here (and "Show fewer" folds them away again).
  const attentionCard = (a) => h('div', { class: `attention-card ${a.tone}` },
    h('div', { class: 'attention-top' }, h('span', { class: 'attention-ico' }, icon(a.ic, { size: 16 })), h('span', { class: 'attention-cat' }, a.cat)),
    h('b', { class: 'attention-title' }, a.title), h('p', {}, a.text),
    h('div', { class: 'attention-foot' }, h('button', { type: 'button', class: 'btn sm', onclick: a.run }, a.act)));
  const attentionCards = h('div', { class: 'attention-cards' }, attention.slice(0, 4).map(attentionCard));
  let attentionOpen = false;
  const moreBtn = attention.length > 4 && h('button', { type: 'button', class: 'link-btn', onclick: () => {
    attentionOpen = !attentionOpen;
    attentionCards.replaceChildren(...(attentionOpen ? attention : attention.slice(0, 4)).map(attentionCard));
    moreBtn.textContent = attentionOpen ? 'Show fewer' : `Show ${attention.length - 4} more`;
  } }, `Show ${attention.length - 4} more`);
  const attentionRow = (wantsPeople || backupInfo) && h('div', { class: 'attention' },
    h('div', { class: 'attention-head' }, h('b', {}, 'Needs attention'), moreBtn),
    attention.length
      ? attentionCards
      : h('div', { class: 'attention-clear' }, icon('attendance', { size: 18 }), 'All caught up — nothing needs attention right now.'));

  // ---- Suggestions: plain tips worked out from the church's own records (no internet, no AI).
  const tips = [];
  const thisMo = monthKey(todayStr);
  const prevMoDate = new Date(now); prevMoDate.setDate(1); prevMoDate.setMonth(prevMoDate.getMonth() - 1);
  const prevMo = dateKey(prevMoDate).slice(0, 7);
  const avgOf = (list) => (list.length ? sum(list, attendanceCount) / list.length : null);
  const avgThis = avgOf(church.filter((a) => a.date.startsWith(thisMo))), avgPrev = avgOf(church.filter((a) => a.date.startsWith(prevMo)));
  if (avgThis != null && avgPrev) {
    const pct = Math.round(((avgThis - avgPrev) / avgPrev) * 100);
    if (Math.abs(pct) >= 3) tips.push({ title: `Sunday attendance is ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% on last month`, text: `Around ${Math.round(avgThis)} a service this month, against ${Math.round(avgPrev)} last month.${pct < 0 ? ' Worth a word at the next service.' : ''}`, tab: 'attendance' });
  }
  const longGone = absent.filter((m) => m.phone);
  if (longGone.length) tips.push({ title: `Give ${firstNames(longGone)} a call`, text: `${longGone.length === 1 ? 'They have' : 'They have each'} missed the last 3 services. A call this week can bring them back.`, tab: 'members' });
  const visitCount = (id) => att.filter((a) => seenIn(a, id)).length;
  const returning = visitors.filter((m) => visitCount(m.id) >= 2);
  if (returning.length) tips.push({ title: `${plural(returning.length, 'visitor')} keep${returning.length === 1 ? 's' : ''} coming back`, text: `${firstNames(returning)} came 2 or more times. Invite ${returning.length === 1 ? 'them' : 'them'} to become members.`, tab: 'members' });
  for (const p of programmesRaw) {
    const occ = nextOccurrence(p.date, p.recurring), d = daysUntil(occ);
    if (d < 0 || d > 14) continue;
    const n = regs.filter((r) => r.programmeId === p.id && r.status !== 'cancelled').length;
    tips.push({ title: `${p.name} is ${countdownLabel(d).toLowerCase()}`, text: n ? `${plural(n, 'person', 'people')} registered so far. Remind the church at the next service.` : 'No one has registered yet. Announce it and open registrations.', tab: 'programmes' });
    break;
  }
  if (wantsFinance) {
    const givenThis = sum(income(tx).filter((t) => t.date.startsWith(thisMo) && !t.reverses), signedAmount);
    const givenPrev = sum(income(tx).filter((t) => t.date.startsWith(prevMo) && !t.reverses), signedAmount);
    if (givenPrev > 0) tips.push({ title: `Giving so far is ${Math.round((givenThis / givenPrev) * 100)}% of last month`, text: `${money(givenThis)} this month, against ${money(givenPrev)} for the whole of last month.`, tab: 'finance' });
    const fund = funds.filter((f) => f.goal).map((f) => ({ f, raised: sum(tx.filter((t) => t.fundId === f.id), signedAmount) })).sort((a, b) => a.raised / a.f.goal - b.raised / b.f.goal)[0];
    if (fund) tips.push({ title: `${fund.f.name} is at ${Math.max(0, Math.round((fund.raised / fund.f.goal) * 100))}% of its goal`, text: `${money(fund.raised)} raised of ${money(fund.f.goal)}. ${money(Math.max(0, fund.f.goal - fund.raised))} still to go.`, tab: 'finance' });
  }
  const noPhone = members.filter((m) => !m.phone && m.status !== 'deceased');
  if (wantsPeople && noPhone.length >= 3) tips.push({ title: `${plural(noPhone.length, 'member')} have no phone number`, text: 'Add their numbers so the church can reach them.', tab: 'members' });
  const tipsCard = tips.length > 0 && h('div', { class: 'card tips-card' },
    h('div', { class: 'tips-head' }, h('span', { class: 'tips-ico' }, icon('bulb', { size: 17 })), h('b', {}, 'Suggestions'), h('span', { class: 'tips-sub' }, 'From your church records')),
    h('div', { class: 'tips-list' }, tips.slice(0, 4).map((t) => h('button', { type: 'button', class: 'tip', onclick: () => go(t.tab) },
      h('div', {}, h('b', {}, t.title), h('span', {}, t.text)), h('span', { class: 'tip-chev', 'aria-hidden': 'true' }, '›')))));

  // ---- Faithful attenders: who came to the most church services this year (Sunday, Bible studies,
  // prayer meetings: every whole-church register, not ministry meetings).
  const year = todayStr.slice(0, 4);
  const sundaysThisYear = church.filter((a) => a.date.startsWith(year));
  const faithful = sundaysThisYear.length >= 3 ? members.filter((m) => !['deceased'].includes(m.status))
    .map((m) => { const came = sundaysThisYear.filter((a) => seenIn(a, m.id)); return { m, n: came.length, late: came.filter((a) => a.lateIds?.includes(m.id)).length }; })
    .filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.late - b.late || a.m.name.localeCompare(b.m.name)).slice(0, 5) : [];
  const faithfulCard = wantsPeople && h('div', { class: 'card faithful-card' },
    h('div', { class: 'faithful-head' }, h('b', { class: 'faithful-title' }, h('span', { class: 'faithful-ico' }, icon('trophy', { size: 16 })), 'Faithful attenders'), h('span', { class: 'hint' }, `Church services in ${year}`)),
    faithful.length ? h('ol', { class: 'faithful-list' }, faithful.map(({ m, n, late }, i) => h('li', {},
      h('span', { class: `faithful-rank r${i + 1}` }, i + 1), avatar(m.name, m.photo, 36),
      h('div', { class: 'faithful-who' }, h('b', {}, m.name), h('div', { class: 'meter' }, h('i', { style: `width:${Math.round((n / sundaysThisYear.length) * 100)}%` }))),
      h('div', { class: 'faithful-score' }, h('b', {}, `${n}/${sundaysThisYear.length}`), h('span', {}, late ? `${late} late` : 'never late')))))
      : empty('Shows once 3 church services are recorded this year.'));

  // ---- Haven't been coming: members who missed the last 3 church services (the same people as the
  // "missed 3 services" card), longest away first, with a call / WhatsApp button and their last visit.
  const lastSeen = (id) => church.find((a) => seenIn(a, id))?.date ?? null; // church is newest first
  const away = absent.map((m) => ({ m, last: lastSeen(m.id) })).sort((a, b) => (a.last ?? '').localeCompare(b.last ?? ''));
  const openProfile = async (id) => { if (!tabs.includes('members')) return; (await import('./members.js')).showMemberProfile(id, { label: 'Home', tab: 'dashboard' }); go('members'); };
  const awayCard = wantsPeople && h('div', { class: 'card away-card' },
    h('div', { class: 'faithful-head' }, h('b', { class: 'faithful-title' }, h('span', { class: 'faithful-ico away-ico' }, icon('userPlus', { size: 16 })), 'Haven’t been coming'),
      h('span', { class: 'hint' }, 'Missed the last 3 services')),
    recent.length < 3 ? empty('Shows once 3 church services are recorded.') : away.length ? h('div', {},
      h('ul', { class: 'away-list' }, away.slice(0, 6).map(({ m, last }) => h('li', {},
        avatar(m.name, m.photo, 36),
        h('button', { type: 'button', class: 'away-who', onclick: () => openProfile(m.id), title: `Open ${m.name}'s profile` }, h('b', {}, m.name),
          h('span', {}, last ? `Last came ${fmtDate(last)} · ${Math.round((now - new Date(`${last}T00:00:00`)) / 86_400_000)} days ago` : 'Not seen yet')),
        h('div', { class: 'away-actions' },
          m.phone && h('a', { class: 'icon-btn', href: `tel:${m.phone}`, title: `Call ${m.phone}`, 'aria-label': `Call ${m.name}` }, icon('phone', { size: 15 })),
          m.phone && h('a', { class: 'icon-btn', href: `https://wa.me/${m.phone.replace(/\D/g, '').replace(/^0/, '233')}`, target: '_blank', rel: 'noopener', title: 'WhatsApp', 'aria-label': `WhatsApp ${m.name}` }, icon('chat', { size: 15 })))))),
      away.length > 6 && h('button', { type: 'button', class: 'link-btn away-more', onclick: () => { showMembersFiltered({ ids: away.map((x) => x.m.id), label: 'Missed the last 3 services' }); go('members'); } }, `See all ${away.length}`))
      : h('p', { class: 'away-none' }, icon('attendance', { size: 18 }), 'Everyone has come at least once in the last 3 services.'));

  const genderCard = wantsPeople && members.length > 0 && h('div', { class: 'card' }, h('b', {}, 'Men, women & children'), segmentDonut(genderSplit(members, todayStr), { centerLabel: 'members' }));

  // ---- hero card: a dark navy gradient card up top (church identity + a few headline
  // numbers), in the spirit of the account-summary card on HotspotHub's own dashboard — same
  // "one dark card with your name and stats on it" feeling, different content and layout.
  const heroStats = [
    { v: fmtDate(today()).replace(/,? \d{4}$/, ''), l: 'Today' },
    wantsPeople && { v: members.length, l: 'Members' },
    wantsPeople ? { v: weekAttendance, l: "This week's attendance" } : wantsFinance && { v: money(sum(income(tx).filter((t) => t.date.startsWith(month)), signedAmount)), l: "This month's giving" },
  ].filter(Boolean);
  const firstName = user.name.split(' ')[0];
  // Time-of-day greeting instead of a flat "Welcome back" — a small touch, but one that makes
  // the dashboard feel like it's actually looking at the clock rather than showing the same
  // static line all day.
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  // The logo sits plain on the hero gradient by default (see .dash-hero-badge in style.css);
  // fitLogoToBackground only adds a contrasting card behind it if the logo's own colours are
  // close to the hero's — checked against --navy, the gradient's own dark corner colour where
  // the badge actually sits, so this stays right even if the palette changes later. No logo
  // set → the generic church icon keeps its usual frosted-glass box (the 'icon' class).
  const heroBadge = h('div', { class: cs.logo ? 'dash-hero-badge' : 'dash-hero-badge icon' },
    cs.logo ? h('img', { src: cs.logo, alt: '' }) : icon('church', { size: 24 }));
  if (cs.logo) fitLogoToBackground(heroBadge, cs.logo, getComputedStyle(document.documentElement).getPropertyValue('--navy'));

  // ---- Giving, full width: one bar per day of the month (or per month for the last six), with the
  // amount on each bar, Sundays marked, today highlighted, and arrows to look at earlier months.
  const short = (v) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}m` : v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k` : String(Math.round(v)));
  function givingCard() {
    const card = h('div', { class: 'card giving-chart' });
    const draw = () => {
      const base = new Date(now.getFullYear(), now.getMonth() + giveOffset, 1);
      const y = base.getFullYear(), mi = base.getMonth(), key = `${y}-${String(mi + 1).padStart(2, '0')}`;
      const monthName = base.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      let cols, title, summary;
      if (giveView === 'days') {
        const days = new Date(y, mi + 1, 0).getDate();
        const rows = income(tx).filter((t) => t.date.startsWith(key));
        const vals = [...Array(days)].map((_, i) => sum(rows.filter((t) => Number(t.date.slice(8, 10)) === i + 1), signedAmount));
        const total = vals.reduce((a, b) => a + b, 0), best = vals.indexOf(Math.max(...vals));
        cols = vals.map((v, i) => {
          const d = new Date(y, mi, i + 1), iso = `${key}-${String(i + 1).padStart(2, '0')}`;
          return { v, label: String(i + 1), sunday: d.getDay() === 0, today: iso === todayStr, future: iso > todayStr, minor: i > 0 && d.getDay() !== 0 && iso !== todayStr,
            tip: `${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}: ${money(v)}` };
        });
        title = giveOffset === 0 ? 'Giving this month' : `Giving in ${monthName}`;
        const bd = new Date(y, mi, best + 1);
        summary = total ? `${money(total)} · best day ${bd.toLocaleDateString(undefined, { weekday: 'short' })} ${bd.getDate()} ${bd.toLocaleDateString(undefined, { month: 'short' })} (${money(vals[best])})` : 'Nothing recorded yet';
      } else {
        const ms = [...Array(6)].map((_, i) => new Date(y, mi - 5 + i, 1));
        cols = ms.map((d) => { const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, v = sum(income(tx).filter((t) => t.date.startsWith(k)), signedAmount);
          return { v, label: d.toLocaleDateString(undefined, { month: 'short' }), today: k === todayStr.slice(0, 7), tip: `${d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}: ${money(v)}` }; });
        title = 'Giving, last six months';
        summary = `${money(cols.reduce((a, c) => a + c.v, 0))} in six months`;
      }
      const max = Math.max(1, ...cols.map((c) => c.v)), noGiving = cols.every((c) => !c.v);
      card.replaceChildren(
        h('div', { class: 'giving-chart-head' },
          h('div', {}, h('b', {}, title), h('span', { class: 'hint' }, summary)),
          h('div', { class: 'giving-chart-tools' },
            h('div', { class: 'seg' }, [['days', 'Days'], ['months', 'Months']].map(([k, l]) => h('button', { type: 'button', class: giveView === k ? 'on' : '', onclick: () => { giveView = k; draw(); } }, l))),
            h('button', { type: 'button', class: 'icon-btn', title: 'Earlier', 'aria-label': 'Earlier', onclick: () => { giveOffset -= 1; draw(); } }, icon('chevronLeft', { size: 16 })),
            h('span', { class: 'giving-chart-month' }, monthName),
            h('button', { type: 'button', class: 'icon-btn', title: 'Later', 'aria-label': 'Later', disabled: giveOffset >= 0, onclick: () => { giveOffset = Math.min(0, giveOffset + 1); draw(); } }, h('span', { style: 'display:flex;transform:rotate(180deg)' }, icon('chevronLeft', { size: 16 }))))),
        h('div', { class: `daybars ${giveView}` },
          // Nothing given in the period: no made-up scale (it read "1, 1, 0"), just a note across the empty chart.
          h('div', { class: 'daybars-grid' }, [1, 0.5, 0].map((f) => h('div', { class: 'daybars-line' }, h('span', {}, f ? (noGiving ? '' : short(max * f)) : '0')))),
          noGiving && h('div', { class: 'daybars-empty hint' }, giveView === 'days' ? `No giving recorded in ${monthName} yet.` : 'No giving recorded in these six months.'),
          h('div', { class: 'daybars-cols' }, cols.map((c) => h('div', { class: `dbar-col ${c.sunday ? 'sunday' : ''} ${c.today ? 'today' : ''} ${c.future ? 'future' : ''} ${c.minor ? 'minor' : ''}`.trim(), title: c.tip },
            h('div', { class: 'dbar-wrap' }, c.v > 0 && h('span', { class: 'dbar-val' }, short(c.v)), h('div', { class: 'dbar', style: `height:${(c.v / max) * 100}%` })),
            h('span', { class: 'dbar-day' }, c.label))))),
        giveView === 'days' && h('div', { class: 'daybars-key hint' }, h('span', { class: 'key-sun' }, 'Sundays'), h('span', { class: 'key-today' }, 'Today')));
    };
    draw();
    return card;
  }

  // The theme shows in its own year. Next year's theme already shows in December, when churches
  // announce it (often at Watch Night); last year's stops showing once the year is over.
  const themeYear = Number(cs.yearThemeYear ?? now.getFullYear());
  const showTheme = !!cs.yearTheme && (themeYear === now.getFullYear() || (themeYear === now.getFullYear() + 1 && now.getMonth() === 11));
  return h('div', {},
    h('div', { class: 'dash-hero' },
      // An admin-picked background photo (Settings → Church profile) replaces the plain
      // decorative watermark icon — the two don't compete for the same space. The gradient
      // itself is unaffected either way: it's .dash-hero's own background, painted underneath.
      cs.heroImage
        ? h('div', { class: 'dash-hero-photo', style: `background-image:url(${cs.heroImage});background-position:${cs.heroImagePosX ?? 50}% ${cs.heroImagePosY ?? 50}%;transform-origin:${cs.heroImagePosX ?? 50}% ${cs.heroImagePosY ?? 50}%;transform:scale(${(cs.heroImageZoom ?? 100) / 100});opacity:${(cs.heroImageOpacity ?? 35) / 100}` })
        : h('div', { class: 'dash-hero-watermark' }, icon('church', { size: 170 })),
      h('div', { class: 'dash-hero-top' },
        heroBadge,
        h('div', { class: 'dash-hero-id' },
          h('div', { class: 'dash-hero-name' }, churchName || 'Your church'),
          h('div', { class: 'dash-hero-tagline' }, `${greeting}, ${firstName} 👋${cs.motto ? ` · ${cs.motto}` : ''}`))),
      h('div', { class: 'dash-hero-stats' }, heroStats.map((s) => h('div', { class: 'dash-hero-stat' }, h('b', {}, s.v), h('span', {}, s.l))))),
    // Theme of the year (Settings -> Church), in large type for everyone.
    showTheme && h('div', { class: 'year-theme' },
      h('span', { class: 'year-theme-label' }, `Theme for ${cs.yearThemeYear ?? new Date().getFullYear()}`),
      h('div', { class: 'year-theme-text' }, cs.yearTheme),
      cs.yearThemeVerse && h('span', { class: 'year-theme-verse' }, cs.yearThemeVerse)),
    todayStrip,
    // Quick actions: the jobs staff do most, one click from Home. Only the ones this login's screens
    // allow (a treasurer sees Record giving, a secretary no money button, and so on).
    (() => {
      const acts = [
        ['attendance', 'take-attendance', 'attendance', 'Take attendance', 'Mark who came today'],
        ['finance', 'record-giving', 'coins', 'Record giving', 'Tithes, offerings, expenses'],
        ['members', 'add-member', 'userPlus', 'Add member', 'New member or visitor'],
        ['announcements', 'post-notice', 'notices', 'Post notice', 'For staff and leaders'],
      ].filter(([t]) => tabs.includes(t));
      return acts.length > 0 && quick && h('div', { class: 'quick-actions' }, acts.map(([t, key, ic, label, sub]) =>
        // Each action wears the colour of its screen's number box below (members blue, attendance
        // purple, money orange), so the same job always has the same colour; notices use teal.
        h('button', { type: 'button', class: `quick-action ${QA_TONE[t] ?? ''}`, onclick: () => (popup ?? quick)(t, key) },
          h('span', { class: 'qa-ico' }, icon(ic, { size: 20 })), h('span', { class: 'qa-text' }, h('b', {}, label), h('span', {}, sub)))));
    })(),
    // A month/day date chip (see .date-chip in style.css) reads at a glance, like a paper
    // calendar page, in place of the plain calendar icon every other feed-list uses — the
    // weekday name fills the spot the date used to occupy, so nothing shown before is lost.
    soonProgrammes.length > 0 && h('div', { class: 'card' }, h('b', {}, 'Upcoming programmes'),
      h('ul', { class: 'feed-list' }, soonProgrammes.map((p) => h('li', {},
        h('div', { class: 'date-chip' }, h('span', {}, p.occ.toLocaleDateString(undefined, { month: 'short' })), h('b', {}, p.occ.getDate())),
        h('div', { class: 'fi-body' }, h('b', {}, p.name), h('time', {}, [p.occ.toLocaleDateString(undefined, { weekday: 'long' }), p.location].filter(Boolean).join(' · '))),
        h('span', { class: `pill ${p.days <= 1 ? 'warn' : ''}` }, countdownLabel(p.days)))))),
    h('div', { class: 'grid home-tiles' },
      wantsPeople && tile('members', members.length, 'Total members', 'members'),
      role !== 'treasurer' && tile('church', ministries.length, 'Active ministries', 'ministries'),
      wantsPeople && tile('attendance', weekAttendance, "This week's attendance", 'attendance'),
      wantsFinance && tile('finance', money(sum(income(tx).filter((t) => t.date.startsWith(month)), signedAmount)), "This month's giving", 'finance',
        `Today ${money(sum(income(tx).filter((t) => t.date === todayStr), signedAmount))}`)),
    attentionRow,
    (faithfulCard || awayCard) && h('div', { class: 'grid home-pair' }, faithfulCard, awayCard),
    tipsCard,
    wantsFinance && givingCard(),
    h('div', { class: 'grid wide' },
      attChart.length > 1 && h('div', { class: 'card' }, h('b', {}, 'Attendance trend'), barChart(attChart)),
      wantsPeople && statusTotal > 0 && h('div', { class: 'card' }, h('b', {}, 'Members by status'),
        h('div', { class: 'ring-row' }, statusCounts.map((s, i) => ringStat(statusTotal ? (s.value / statusTotal) * 100 : 0, s.label, RING_COLORS[i % RING_COLORS.length])))),
      genderCard,
      wantsPeople && activity.length > 0 && h('div', { class: 'card' }, h('b', {}, 'Recent activity'),
        h('ul', { class: 'feed-list' }, activity.map((a) => h('li', {}, h('span', { class: 'fi-ico' }, icon(a.ic, { size: 15 })),
          h('div', { class: 'fi-body' }, a.text, h('time', {}, relTime(a.date))))))) ),
    wantsPeople && h('div', { class: 'grid wide' },
      list('Birthdays this month', birthdays, (m) => [h('b', {}, m.name), ` · ${fmtDate(m.birthday).replace(/,? \d{4}$/, '')}`], 'No birthdays recorded this month.', { all: true }),
      list('Visitors to follow up', visitors, (m) => [h('b', {}, m.name), m.phone ? ` · ${m.phone}` : ''], 'No visitors on the list.'),
      role !== 'treasurer' && list('Latest ministry updates', updates.sort((a, b) => b.date.localeCompare(a.date)), (u) => [h('b', {}, ministries.find((m) => m.id === u.ministryId)?.name ?? ''), `: ${u.text.slice(0, 80)}`], 'No updates posted yet.')),
    !members.length && !ministries.length && wantsPeople && h('div', { class: 'card' }, h('b', {}, 'Getting started'), h('ol', {}, h('li', {}, 'Add your ministries (Choir, Youth, Ushers…).'), h('li', {}, 'Add members and assign them to ministries.'),
      h('li', {}, 'Create login accounts for your ministry leaders under Staff.'), h('li', {}, 'Record attendance and giving each week.'))));
}
