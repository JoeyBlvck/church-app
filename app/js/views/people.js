// Staff accounts + announcements board
import { icon } from '../icons.js';
import { h, ministryChoices, field, val, opts, byName, today, fmtDate, modal, confirmDialog, toast, empty, bulkBar, ROLE_HELP, roleLabel } from '../ui.js';
import { isLocalEdition } from '../config.js';

export async function staffView({ repo, user, ministries, rerender }) {
  let list = [], err = '';
  try { list = await repo.listStaff(); } catch { err = isLocalEdition ? 'The church records are not responding. Close The ChurchFlow and open it again.' : 'Connect to the internet to manage staff accounts.'; }
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));

  // Add or edit a login. Editing changes the name, the email they sign in with, the role, the ministry
  // (leaders), whether the account is switched on, and optionally sets a new password.
  const form = (u = {}) => {
    const self = u.id && u.id === user.id;
    const roleSel = h('select', { name: 'role', disabled: self, onchange: () => (minBox.hidden = roleSel.value !== 'leader') }, opts(Object.keys(ROLE_HELP).map((k) => [k, roleLabel(k)]), u.role ?? 'leader'));
    const minSel = h('select', { name: 'ministry' }, opts(ministryChoices(ministries), u.ministry_ids?.[0]));
    const minBox = field('Ministry they lead', minSel);
    minBox.hidden = (u.role ?? 'leader') !== 'leader';
    const f = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      try {
        const role = val(f, 'role'), ministryIds = role === 'leader' ? [val(f, 'ministry')].filter(Boolean) : [];
        if (role === 'leader' && !ministryIds.length) return toast('Create a ministry first, then assign the leader.', 'err');
        if (u.id) await repo.updateStaff({ id: u.id, name: val(f, 'name'), email: val(f, 'email'), role, ministryIds, active: self ? undefined : f.elements.active.checked, password: val(f, 'password') || undefined });
        else await repo.createStaff({ name: val(f, 'name'), email: val(f, 'email'), password: val(f, 'password'), role, ministryIds });
        dlg.close(); toast(u.id ? 'Changes saved' : 'Account created'); rerender();
      } catch (ex) { toast(/email in use/i.test(ex.message) ? `Someone already signs in with ${val(f, 'email')}. Use a different email.` : ex.message, 'err'); }
    } },
      h('div', { class: 'row' },
        field('Name', h('input', { name: 'name', required: true, value: u.name ?? '' })),
        field('Email (login)', h('input', { name: 'email', type: 'email', required: true, value: u.email ?? '' }), u.id ? 'Changing this changes the email they sign in with.' : null),
        field(u.id ? 'New password (leave blank to keep)' : 'Temporary password', h('input', { name: 'password', minlength: 8, required: !u.id, autocomplete: 'new-password' }), '8+ characters'),
        field('Role', roleSel, self ? 'You cannot change your own role.' : 'Admin sees everything; leaders see only their ministry.'), minBox),
      u.id && !self && h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: !!u.active }), ' Account switched on (untick to stop them signing in, without deleting the login)'),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, u.id ? 'Save changes' : 'Create account'),
        u.id && !self && h('button', { type: 'button', class: 'btn del', onclick: () => { dlg.close(); remove(u); } }, icon('trash', { size: 15 }), 'Delete login')));
    const dlg = modal(u.id ? `Edit ${u.name}` : 'New staff account', f);
  };

  const remove = async (u) => {
    if (!(await confirmDialog(`Delete ${u.name}'s login for good? They will no longer be able to sign in. Records they entered (giving, attendance, notices) stay as they are. To stop them signing in for now, use Edit and switch the account off instead.`, 'Delete login'))) return;
    try { await repo.deleteStaff(u.id); toast(`${u.name}'s login deleted`); rerender(); } catch (ex) { toast(ex.message, 'err'); }
  };

  const rowActions = (u) => {
    if (u.role === 'owner') return h('span', { class: 'hint' }, u.id === user.id ? 'You · change in My account' : 'Main account');
    const self = u.id === user.id;
    return h('div', { class: 'staff-actions' },
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => form(u) }, icon('edit', { size: 14 }), 'Edit'),
      !self && h('button', { type: 'button', class: 'btn ghost sm staff-del', title: `Delete ${u.name}'s login`, onclick: () => remove(u) }, icon('trash', { size: 14 }), 'Delete'));
  };

  return h('div', {}, h('div', { class: 'bar' }, h('h2', {}, 'Staff & leaders'), !err && h('button', { class: 'btn', onclick: () => form() }, icon('plus', { size: 15 }), 'Add account')),
    err && h('p', { class: 'err' }, err),
    h('div', { class: 'card' }, list.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Login', 'Role', 'Ministry', 'Status', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, list.map((u) => h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', {}, u.email), h('td', {}, roleLabel(u.role)),
        h('td', {}, (u.ministry_ids ?? []).map((i) => mName[i]).filter(Boolean).join(', ')),
        h('td', {}, u.active ? h('span', { class: 'pill good' }, 'Active') : h('span', { class: 'pill bad' }, 'Switched off')),
        h('td', { class: 'staff-actions-cell' }, rowActions(u)))))) : empty('No accounts.')),
    h('div', { class: 'card' }, h('b', {}, 'Roles'), h('ul', { class: 'plain' }, [['owner', 'Everything, including staff logins, church settings, backups and the recovery code'], ...Object.entries(ROLE_HELP)].map(([k, v]) => h('li', {}, h('b', {}, roleLabel(k)), ` — ${v}`)))));
}

export async function announcementsView({ repo, user, ministries, rerender }) {
  const canPost = user.role !== 'treasurer' && user.role !== 'leader'; // matches who the server lets post 'messages' and send SMS
  const [log, smsConfig, whatsappConfig] = await Promise.all([
    repo.list('messages').then((l) => l.sort((a, b) => (b.date + (b.at ?? 0)).localeCompare(a.date + (a.at ?? 0)))),
    canPost && !isLocalEdition ? repo.getSmsConfig().catch(() => ({ configured: false })) : { configured: false },
    canPost && !isLocalEdition ? repo.getWhatsappConfig().catch(() => ({ configured: false })) : { configured: false },
  ]);
  const mName = Object.fromEntries(ministries.map((m) => [m.id, m.name]));
  const sortedMinistries = ministries.slice().sort(byName);
  // A notice can be deleted (individually or in bulk) by an owner/admin, or by whoever posted
  // it — same rule either way, so bulk-selecting never offers to delete a notice you couldn't
  // remove one at a time.
  const canDeleteMsg = (m) => ['owner', 'admin'].includes(user.role) || m.author === user.name;
  const bulkDeleteNotices = async (ids) => {
    if (!(await confirmDialog(`Delete ${ids.length} notice${ids.length === 1 ? '' : 's'}? This can't be undone.`, 'Delete'))) return;
    for (const id of ids) await repo.remove('messages', id);
    toast(`${ids.length} notice${ids.length === 1 ? '' : 's'} deleted`); rerender();
  };
  const sel = bulkBar([{ label: 'Delete', danger: true, run: bulkDeleteNotices }]);
  sel.sync(log.filter(canDeleteMsg).map((m) => m.id));

  // ---- who gets the SMS: independent of the notice's own single "Audience" field below, so a
  // church can post a whole-church notice on the board while texting just one or two ministries
  // about it — or the reverse. "Whole church" and specific ministries are mutually exclusive:
  // checking one clears the other, and whichever is checked at send time wins.
  const smsWhole = h('input', { type: 'checkbox', name: 'smsWhole', checked: true, onchange: (e) => { if (e.target.checked) smsMinBoxes.forEach((b) => (b.checked = false)); } });
  const smsMinBoxes = sortedMinistries.map((mm) => h('input', { type: 'checkbox', name: 'smsMin', value: mm.id, onchange: (e) => { if (e.target.checked) smsWhole.checked = false; } }));
  const smsTargets = h('div', { class: 'sms-targets', hidden: true },
    h('p', { class: 'hint' }, 'Text which members? (can differ from the audience above)'),
    h('label', { class: 'check' }, smsWhole, ' Whole church'),
    sortedMinistries.length > 0 && h('div', {}, sortedMinistries.map((mm, i) => h('label', { class: 'check' }, smsMinBoxes[i], ' ', mm.name))));
  const resetSmsTargets = () => { smsWhole.checked = true; smsMinBoxes.forEach((b) => (b.checked = false)); smsTargets.hidden = true; };

  // ---- who gets the WhatsApp broadcast: same independent-audience pattern as SMS above ----
  const waWhole = h('input', { type: 'checkbox', name: 'waWhole', checked: true, onchange: (e) => { if (e.target.checked) waMinBoxes.forEach((b) => (b.checked = false)); } });
  const waMinBoxes = sortedMinistries.map((mm) => h('input', { type: 'checkbox', name: 'waMin', value: mm.id, onchange: (e) => { if (e.target.checked) waWhole.checked = false; } }));
  const waTargets = h('div', { class: 'sms-targets', hidden: true },
    h('p', { class: 'hint' }, 'Message which members on WhatsApp? (can differ from the audience above)'),
    h('label', { class: 'check' }, waWhole, ' Whole church'),
    sortedMinistries.length > 0 && h('div', {}, sortedMinistries.map((mm, i) => h('label', { class: 'check' }, waMinBoxes[i], ' ', mm.name))));
  const resetWaTargets = () => { waWhole.checked = true; waMinBoxes.forEach((b) => (b.checked = false)); waTargets.hidden = true; };

  const f = canPost && h('form', { onsubmit: async (e) => { e.preventDefault();
    const text = val(f, 'text'), ministryId = val(f, 'ministryId') || undefined, alsoSms = f.elements.sms?.checked, alsoWa = f.elements.wa?.checked;
    let smsTargetIds = [], waTargetIds = [];
    if (alsoSms) {
      smsTargetIds = smsWhole.checked ? [] : smsMinBoxes.filter((b) => b.checked).map((b) => b.value);
      if (!smsWhole.checked && !smsTargetIds.length) return toast('Pick at least one ministry to text, or check "Whole church."', 'err');
    }
    if (alsoWa) {
      waTargetIds = waWhole.checked ? [] : waMinBoxes.filter((b) => b.checked).map((b) => b.value);
      if (!waWhole.checked && !waTargetIds.length) return toast('Pick at least one ministry to message on WhatsApp, or check "Whole church."', 'err');
    }
    await repo.save('messages', { ministryId, text, date: today(), at: Date.now(), author: user.name });
    f.reset(); resetSmsTargets(); resetWaTargets(); toast('Posted'); rerender();
    if (alsoSms) {
      try {
        const r = await repo.sendSms(text, smsTargetIds);
        if (!r.total) toast('No members matched that audience to text.', 'err');
        else if (!r.sent) toast(`None of the ${r.total} members in that audience have a usable phone number on file.`, 'err');
        else toast(`Texted ${r.sent} member${r.sent === 1 ? '' : 's'}${r.missing ? ` (${r.missing} had no usable phone number)` : ''}${r.failed ? ` — ${r.failed} failed to send` : ''}.`, r.failed || r.errors?.length ? 'err' : 'ok');
      } catch (ex) { toast(`Posted, but the SMS couldn't be sent: ${ex.message}`, 'err'); }
    }
    if (alsoWa) {
      try {
        const r = await repo.sendWhatsapp(text, waTargetIds);
        if (!r.total) toast('No members matched that audience to message.', 'err');
        else if (!r.sent) toast(`None of the ${r.total} members in that audience have a usable phone number on file.`, 'err');
        else toast(`Sent to ${r.sent} member${r.sent === 1 ? '' : 's'} on WhatsApp${r.missing ? ` (${r.missing} had no usable phone number)` : ''}${r.failed ? ` — ${r.failed} failed to send` : ''}.`, r.failed || r.errors?.length ? 'err' : 'ok');
      } catch (ex) { toast(`Posted, but the WhatsApp broadcast couldn't be sent: ${ex.message}`, 'err'); }
    }
  } },
    h('div', { class: 'row' }, field('Audience', h('select', { name: 'ministryId' }, h('option', { value: '' }, 'Whole church'), opts(ministryChoices(ministries)))),
      field('Announcement', h('textarea', { name: 'text', 'data-quick': 'post-notice', rows: 3, required: true, placeholder: 'Sunday service starts at 8am. Harvest planning meeting after church…' }))),
    // The offline edition has no internet, so no texting or WhatsApp -- and no "set it up" hints for them.
    isLocalEdition ? null : smsConfig.configured
      ? h('div', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'sms', onchange: (e) => { smsTargets.hidden = !e.target.checked; } }), ' Also send as SMS to members’ phones (via Arkesel)'), smsTargets)
      : h('p', { class: 'hint' }, 'Set up an SMS sender under Settings → SMS to also text this to members’ phones.'),
    isLocalEdition ? null : whatsappConfig.configured
      ? h('div', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'wa', onchange: (e) => { waTargets.hidden = !e.target.checked; } }), ' Also send as a WhatsApp broadcast'), waTargets)
      : h('p', { class: 'hint' }, 'Set up WhatsApp under Settings → WhatsApp to also broadcast this on WhatsApp.'),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Post notice')));
  return h('div', {}, h('h2', {}, 'Notices'), h('p', { class: 'hint' }, isLocalEdition ? 'A notice board shared with your team and your ministry leaders. Notices also show up on the Home screen.' : 'A notice board shared with your team — optionally also sent to members by SMS, to the whole church or just one or more ministries.'), canPost && h('div', { class: 'card' }, f),
    h('div', { class: 'card' }, sel.bar, log.length ? log.map((m) => h('div', { class: 'feed' },
      canDeleteMsg(m) && sel.box(m.id), ' ',
      h('span', { class: 'hint' }, `${fmtDate(m.date)} · ${m.author} → ${mName[m.ministryId] ?? 'Whole church'}`), h('div', {}, m.text),
      h('button', { class: 'btn ghost sm', onclick: async () => { await navigator.clipboard?.writeText(m.text); toast('Copied'); } }, icon('chat', { size: 13 }), 'Copy'),
      canDeleteMsg(m) && h('button', { class: 'btn del sm', onclick: async () => { await repo.remove('messages', m.id); rerender(); } }, icon('trash', { size: 13 })))) : empty('No notices yet.')));
}
