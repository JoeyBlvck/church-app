// The times of a programme or special week: one gathering (Starts / Ends), or several sessions a day
// (an Easter convention's Morning session and Evening session), each with its own name, times and the
// days it is held on. Used by the programme form (programmes.js) and the special week form (services.js).
import { h, timePicker, badTimeRange, fmtTime } from './ui.js';
import { icon } from './icons.js';

let uid = 0;
const newKey = () => Math.random().toString(36).slice(2, 8);
// A name from the time of day, for a session left unnamed: "Morning session" / "Afternoon session" / "Evening session".
const nameFor = (start) => { const hr = Number(String(start).split(':')[0]); return hr < 12 ? 'Morning session' : hr < 17 ? 'Afternoon session' : 'Evening session'; };

// `dayChoices`: the weekdays it is held on (e.g. ['Friday', 'Saturday', 'Sunday', 'Monday']); a session
// can be limited to some of them. `graceMinutes` is only for the hint under the first Starts.
export function sessionsEditor({ start, end, sessions, dayChoices = [], graceMinutes = 15 }) {
  const list = h('div', { class: 'sessions-list' });
  const rows = [];
  let days = dayChoices;
  const addBtn = h('button', { type: 'button', class: 'btn ghost sm sessions-add' }, icon('plus', { size: 13 }), 'Add a session (e.g. evening)');

  const addRow = (x = {}) => {
    const id = ++uid;
    const name = h('input', { class: 'session-name', placeholder: 'e.g. Morning session', value: x.name ?? '', maxlength: 40, autocomplete: 'off', 'aria-label': 'Session name' });
    const st = timePicker(`ses${id}-start`, x.start ?? ''), en = timePicker(`ses${id}-end`, x.end ?? '');
    const dayBox = h('div', { class: 'session-days' });
    // Nothing is ticked for a new session: the days it is held on are ticked by hand. A session saved
    // before with no days of its own was held on every day, so those show all ticked.
    const picked = new Set(x.days?.length ? x.days : x.saved ? days : []);
    const drawDays = () => dayBox.replaceChildren(...days.map((d) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', value: d, checked: picked.has(d), onchange: (e) => { if (e.target.checked) picked.add(d); else picked.delete(d); } }), ' ', d.slice(0, 3))));
    const remove = h('button', { type: 'button', class: 'icon-btn session-remove', title: 'Remove this session', 'aria-label': 'Remove this session' }, icon('trash', { size: 14 }));
    const el = h('div', { class: 'session-row' },
      h('div', { class: 'session-name-wrap' }, h('label', {}, 'Session'), name),
      h('div', {}, h('label', {}, 'Starts'), st),
      h('div', {}, h('label', {}, 'Ends'), en),
      h('div', { class: 'session-days-wrap' }, h('label', {}, 'Held on'), dayBox),
      remove);
    const row = { key: x.key || newKey(), el, name, st, en, picked, drawDays };
    remove.onclick = () => { rows.splice(rows.indexOf(row), 1); el.remove(); refresh(); };
    drawDays(); rows.push(row); list.append(el); refresh();
    return row;
  };
  const hint = h('div', { class: 'hint' });
  const refresh = () => {
    const many = rows.length > 1;
    list.classList.toggle('many', many);
    hint.textContent = many
      ? 'Each session gets its own register. The clock-in device counts a scan for the session it falls in, and each session\'s start time decides who is late.'
      : `Arriving more than ${graceMinutes} minutes after the start is late. Add a session if there is a morning and an evening one.`;
  };
  addBtn.onclick = () => {
    const first = rows[0];
    if (rows.length === 1 && !first.name.value.trim()) first.name.value = nameFor(valueOf(first.st) || '09:00');
    const r = addRow({ name: rows.length === 1 ? 'Evening session' : '' }); r.name.focus();
  };
  const valueOf = (picker) => picker.querySelector('input[type=hidden]').value;

  (sessions?.length ? sessions.map((x) => ({ ...x, saved: true })) : [{ start, end, saved: !!start }]).forEach((x) => addRow(x));

  return {
    el: h('div', { class: 'sessions-editor' }, list, h('div', { class: 'sessions-foot' }, addBtn, hint)),
    // The weekdays it is held on changed (its dates or "Held on" days): every session offers those.
    setDayChoices(next) { days = next; rows.forEach((r) => { for (const d of [...r.picked]) if (!next.includes(d)) r.picked.delete(d); r.drawDays(); }); },
    // { start, end, sessions } to save, or { error }.
    read() {
      const out = rows.map((r) => ({ key: r.key, name: r.name.value.replace(/\s+/g, ' ').trim(), start: valueOf(r.st) || undefined, end: valueOf(r.en) || undefined,
        days: days.every((d) => r.picked.has(d)) ? undefined : days.filter((d) => r.picked.has(d)) }));
      for (const x of out) if (badTimeRange(x.start, x.end)) return { error: `${x.name || 'It'} ends at ${fmtTime(x.end)}, which is not after it starts (${fmtTime(x.start)}). Check AM / PM.` };
      if (out.length === 1) return { start: out[0].start, end: out[0].end, sessions: undefined };
      for (const x of out) {
        if (!x.start) return { error: `Pick a start time for ${x.name || 'each session'}.` };
        if (!x.name) x.name = nameFor(x.start);
        if (x.days && !x.days.length) return { error: `Tick the days ${x.name} is held on.` };
      }
      const seen = new Set(); for (const x of out) { const k = x.name.toLowerCase(); if (seen.has(k)) return { error: `Two sessions are both called "${x.name}". Give each its own name.` }; seen.add(k); }
      const sorted = out.slice().sort((a, b) => a.start.padStart(5, '0').localeCompare(b.start.padStart(5, '0')));
      const ends = out.map((x) => x.end).filter(Boolean).sort((a, b) => a.padStart(5, '0').localeCompare(b.padStart(5, '0')));
      return { start: sorted[0].start, end: ends[ends.length - 1], sessions: sorted };
    },
  };
}

// "Morning session 9:00 AM · Evening session 6:00 PM", or "6:30 PM – 9:00 PM" for one gathering.
export function timesLabel(s) {
  if (s?.sessions?.length) return s.sessions.map((x) => `${x.name} ${fmtTime(x.start)}${x.days?.length ? ` (${x.days.map((d) => d.slice(0, 3)).join(', ')})` : ''}`).join(' · ');
  return [s?.start && fmtTime(s.start), s?.end && fmtTime(s.end)].filter(Boolean).join(' – ');
}
