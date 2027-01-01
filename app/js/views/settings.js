import { h, field, val, opts, download, today, toast, confirmDialog, fmtDate, photoPicker, modal, roleLabel, printPage } from '../ui.js';
import { icon } from '../icons.js';
import { toCSV } from '../csv.js';
import { renderQrToCanvas, qrToSvgString } from '../vendor/qrcode.js';
import { getTheme, setTheme, withColourFade } from '../theme.js';
import { APP_VERSION, isLocalEdition } from '../config.js';
import { openRestore } from '../restore.js';
import { DAY_NAMES } from '../importers.js';
import { BRANDS, DEFAULT_BRAND, applyBrand } from '../brand.js';

// The 16 regions of Ghana (2019 boundaries) — a convenience picker, since this app is built
// for Ghanaian churches; District and Location stay free text since there are far too many
// districts/towns to enumerate, and it keeps the app usable outside Ghana too.
const GHANA_REGIONS = ['Ahafo', 'Ashanti', 'Bono', 'Bono East', 'Central', 'Eastern', 'Greater Accra', 'North East',
  'Northern', 'Oti', 'Savannah', 'Upper East', 'Upper West', 'Volta', 'Western', 'Western North'];

// Which section of Settings is open; remembered while the app runs, so saving something doesn't jump back.
let activeSection = 'account';

export async function settingsView({ repo, user, sync, rerender, go }) {
  const canManageChurch = ['owner', 'admin'].includes(user.role);
  // A secretary can't rename the check-in service, but — same as sending a Notice by SMS/WhatsApp —
  // is exactly who'd be asked to pull up and display the QR code at the door, so they can view it.
  const canViewCheckin = canManageChurch || user.role === 'secretary';
  const [last, church, pending, settingsList, smsConfig, paystackConfig, whatsappConfig, checkinConfig, backupInfo] = await Promise.all([repo.lastSync(), repo.churchName(), repo.pending(), repo.list('settings'),
    canManageChurch ? repo.getSmsConfig().catch(() => ({ configured: false, senderId: null })) : Promise.resolve(null),
    canManageChurch ? repo.getPaystackConfig().catch(() => ({ configured: false, publicKey: null, testMode: null })) : Promise.resolve(null),
    canManageChurch ? repo.getWhatsappConfig().catch(() => ({ configured: false })) : Promise.resolve(null),
    canViewCheckin ? repo.getCheckinConfig().catch(() => ({ serviceName: '' })) : Promise.resolve(null),
    // Only the offline (one PC) edition has backups; anywhere else this is a 404 and the card never shows.
    canManageChurch ? repo.backupStatus().catch(() => null) : Promise.resolve(null)]);
  const cs = settingsList.find((s) => s.id === 'church') ?? {};
  // ---- Licence (offline edition): who it is for, until when, and where to enter a key ----
  const licence = isLocalEdition ? await repo.licence().catch(() => null) : null;
  const licenceCard = licence && licence.state !== 'none' && (() => {
    const planName = licence.plan === 'full' ? 'Full licence' : licence.plan === 'pilot' ? 'Pilot licence' : 'Free trial';
    const stateLine = licence.unlimited ? 'Unlimited: it does not end' : !licence.canWrite ? `Ended on ${fmtDate(licence.until)}` : `Valid until ${fmtDate(licence.until)} (${licence.daysLeft} day${licence.daysLeft === 1 ? '' : 's'} left)`;
    const keyIn = h('textarea', { name: 'key', rows: 3, placeholder: 'CF1.…  (paste the whole key from Joey Studios)', spellcheck: false, autocomplete: 'off', class: 'licence-key-in' });
    const form = canManageChurch && h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button'); btn.disabled = true;
      try { const st = await repo.activateLicence(keyIn.value); toast(`Licence saved: ${st.plan === 'full' ? 'full licence' : 'pilot licence'}${st.unlimited ? ', unlimited' : ` until ${fmtDate(st.until)}`}.`); rerender(); }
      catch (ex) { toast(ex.message, 'err'); btn.disabled = false; }
    } }, field(licence.state === 'active' ? 'Enter a new key (to renew)' : 'Licence key', keyIn), h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save key')));
    return h('div', { class: 'card', id: 'licence' }, h('b', {}, 'Licence'),
      h('div', { class: `licence-status ${!licence.canWrite ? 'bad' : licence.remind ? 'warn' : 'good'}` },
        h('b', {}, planName), h('span', {}, licence.church), h('span', {}, stateLine)),
      licence.badKey && h('p', { class: 'hint warn-text' }, licence.badKey),
      h('p', { class: 'hint' }, 'The ChurchFlow is licensed by Joey Studios (call or WhatsApp 0547580808). A key is made for this church’s name and its super admin’s email, and works without internet. When it ends, records can still be opened, printed and exported, but nothing new is saved until a new key is entered.'),
      form || h('p', { class: 'hint' }, 'The super admin or an admin can enter a new key here.'));
  })();

  let myPhoto = user.photo ?? null;
  const profile = h('form', { onsubmit: async (e) => { e.preventDefault();
    // The licence key is made for the super admin's email: changing it means asking Joey Studios for a new key.
    if (user.role === 'owner' && licence?.state === 'active' && val(profile, 'email').toLowerCase() !== (user.email ?? '').toLowerCase()
      && !(await confirmDialog('The licence key for this church is made for your current email. If you change it, the key stops working and the church needs a new key from Joey Studios (0547580808). Change the email anyway?', 'Change email'))) return;
    try { await repo.updateProfile(val(profile, 'name'), val(profile, 'email'), myPhoto); toast('Profile updated'); rerender(); } catch (ex) { toast(ex.message, 'err'); } } },
    photoPicker(myPhoto, (p) => { myPhoto = p; }, { round: true, label: 'Your photo' }),
    h('div', { class: 'row' }, field('Your name', h('input', { name: 'name', required: true, value: user.name, autocomplete: 'name' })),
      field('Your email', h('input', { name: 'email', type: 'email', required: true, value: user.email, autocomplete: 'email' }))),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save profile')));

  const pw = h('form', { onsubmit: async (e) => { e.preventDefault();
    try { await repo.changePassword(val(pw, 'cur'), val(pw, 'next')); pw.reset(); toast('Password changed'); } catch (ex) { toast(ex.message, 'err'); } } },
    h('div', { class: 'row' }, field('Current password', h('input', { name: 'cur', type: 'password', required: true, autocomplete: 'current-password' })), field('New password', h('input', { name: 'next', type: 'password', minlength: 8, required: true, autocomplete: 'new-password' }))),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Change password')));

  // Light/dark is a personal, per-device display preference (app/js/theme.js), not something
  // that syncs between a person's own devices or is visible to anyone else — so this just flips
  // it immediately and re-renders, with no form/save step of its own.
  const themeTabs = h('div', { class: 'tabs' },
    h('button', { type: 'button', class: getTheme() === 'light' ? 'on' : '', onclick: () => { if (getTheme() !== 'light') withColourFade(async () => { setTheme('light'); await rerender(); }); } }, 'Light'),
    h('button', { type: 'button', class: getTheme() === 'dark' ? 'on' : '', onclick: () => { if (getTheme() !== 'dark') withColourFade(async () => { setTheme('dark'); await rerender(); }); } }, 'Dark'));
  // ---- church profile: logo, motto, location, district, region, dashboard background photo ----
  // Everyone can read this (it shows in the sidebar for every role); only owner/admin may
  // change it, so a leader/treasurer/secretary just sees it laid out, not an edit form.
  let logo = cs.logo ?? null;
  // The dashboard hero's background photo: it sits BEHIND the hero's own gradient (see
  // dashboard.js/.dash-hero-photo in style.css), so the gradient's colour always still washes
  // over it — the slider only controls how much of the photo shows through that gradient, not
  // how much of the gradient shows. Capped at 70% (not 100%) so the gradient can never be
  // fully hidden, no matter what the slider is set to.
  let heroImage = cs.heroImage ?? null;
  const heroOpacityOut = h('output', {}, `${cs.heroImageOpacity ?? 35}%`);
  // Where the photo sits in the header: up / down and left / right (0-100%, 50 = centred). A small copy
  // of the header shows it as it will look, and the photo can also be dragged in it.
  let posX = cs.heroImagePosX ?? 50, posY = cs.heroImagePosY ?? 50, zoom = cs.heroImageZoom ?? 100;
  const heroPreviewPhoto = h('div', { class: 'hero-preview-photo' });
  const heroPreview = h('div', { class: 'hero-preview', title: 'Drag the photo to move it' }, heroPreviewPhoto, h('span', { class: 'hero-preview-name' }, church || 'Church name'));
  const posXIn = h('input', { type: 'range', min: 0, max: 100, value: posX, disabled: !heroImage, 'aria-label': 'Move the photo left or right', oninput: (e) => { posX = Number(e.target.value); drawPreview(); } });
  const posYIn = h('input', { type: 'range', min: 0, max: 100, value: posY, disabled: !heroImage, 'aria-label': 'Move the photo up or down', oninput: (e) => { posY = Number(e.target.value); drawPreview(); } });
  const zoomIn = h('input', { type: 'range', min: 100, max: 300, step: 5, value: zoom, disabled: !heroImage, 'aria-label': 'Zoom the photo', oninput: (e) => { zoom = Number(e.target.value); drawPreview(); } });
  const drawPreview = () => {
    heroPreview.hidden = !heroImage;
    heroPreviewPhoto.style.backgroundImage = heroImage ? `url(${heroImage})` : '';
    heroPreviewPhoto.style.backgroundPosition = `${posX}% ${posY}%`;
    heroPreviewPhoto.style.transformOrigin = `${posX}% ${posY}%`; heroPreviewPhoto.style.transform = `scale(${zoom / 100})`; zoomIn.value = zoom;
    heroPreviewPhoto.style.opacity = String((Number(heroOpacityInput?.value ?? cs.heroImageOpacity ?? 35)) / 100);
    posXIn.value = posX; posYIn.value = posY;
  };
  // Dragging the photo: moving it down shows more of its top, like sliding a picture behind a frame.
  heroPreview.addEventListener('pointerdown', (e) => {
    if (!heroImage) return;
    const r = heroPreview.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, px = posX, py = posY;
    heroPreview.setPointerCapture(e.pointerId); heroPreview.classList.add('dragging');
    const move = (ev) => { posX = Math.min(100, Math.max(0, Math.round(px - ((ev.clientX - x0) / r.width) * 100))); posY = Math.min(100, Math.max(0, Math.round(py - ((ev.clientY - y0) / r.height) * 100))); drawPreview(); };
    const up = () => { heroPreview.removeEventListener('pointermove', move); heroPreview.classList.remove('dragging'); };
    heroPreview.addEventListener('pointermove', move); heroPreview.addEventListener('pointerup', up, { once: true }); heroPreview.addEventListener('pointercancel', up, { once: true });
  });
  const heroOpacityInput = h('input', { name: 'heroOpacity', type: 'range', min: 0, max: 70, value: cs.heroImageOpacity ?? 35, disabled: !heroImage,
    oninput: (e) => { heroOpacityOut.textContent = `${e.target.value}%`; drawPreview(); } });
  const churchForm = h('form', { onsubmit: async (e) => { e.preventDefault();
    try {
      await repo.save('settings', { ...cs, id: 'church', logo: logo ?? undefined, motto: val(churchForm, 'motto'),
        location: val(churchForm, 'location'), district: val(churchForm, 'district'), region: val(churchForm, 'region'),
        heroImage: heroImage ?? undefined, heroImageOpacity: Number(val(churchForm, 'heroOpacity')), heroImagePosX: posX, heroImagePosY: posY, heroImageZoom: zoom });
      toast('Church profile updated'); rerender();
    } catch (ex) { toast(ex.message, 'err'); }
  } },
    photoPicker(logo, (p) => { logo = p; }, { label: 'Church logo', fit: 'contain' }),
    h('div', { class: 'row' },
      field('Motto', h('input', { name: 'motto', value: cs.motto ?? '', placeholder: 'e.g. Faith and Works', maxlength: 120 })),
      field('Location', h('input', { name: 'location', value: cs.location ?? '', placeholder: 'e.g. Adenta' })),
      field('District', h('input', { name: 'district', value: cs.district ?? '', placeholder: 'e.g. Adenta Municipal' })),
      field('Region', h('select', { name: 'region' }, h('option', { value: '' }, '— select —'), opts(GHANA_REGIONS, cs.region ?? '')))),
    photoPicker(heroImage, (p) => { heroImage = p; heroOpacityInput.disabled = posXIn.disabled = posYIn.disabled = zoomIn.disabled = !p; if (p) { posX = 50; posY = 50; zoom = 100; } drawPreview(); }, { label: 'Dashboard background photo (optional)', compress: { maxSize: 960, maxBytes: 600 * 1024 } }),
    field('Background photo strength', h('div', { style: 'display:flex;align-items:center;gap:10px;max-width:320px' }, heroOpacityInput, heroOpacityOut),
      "How much of the photo shows through the dashboard header, behind the gradient — the gradient's colour always stays on top."),
    field('Photo position', h('div', { class: 'hero-pos' },
      heroPreview,
      h('div', { class: 'hero-pos-sliders' },
        h('label', {}, h('span', {}, 'Up / down'), posYIn),
        h('label', {}, h('span', {}, 'Left / right'), posXIn),
        h('label', {}, h('span', {}, 'Zoom'), zoomIn),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { posX = 50; posY = 50; zoom = 100; drawPreview(); } }, 'Reset'))),
      'Choose which part of the photo shows in the Home header: drag the photo in the small header, or use the sliders (zoom in to move it left or right). Save to keep it.'),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save church profile')));
  drawPreview();
  const churchCard = canManageChurch
    ? h('div', { class: 'card' }, h('b', {}, 'Church profile'), h('p', { class: 'hint' }, 'Shown in the sidebar and on printed reports.'), churchForm)
    : (cs.logo || cs.motto || cs.location || cs.district || cs.region) && h('div', { class: 'card' }, h('b', {}, 'Church profile'),
        h('div', { class: 'kv' }, [['Motto', cs.motto], ['Location', cs.location], ['District', cs.district], ['Region', cs.region]]
          .filter(([, v]) => v).map(([k, v]) => h('div', {}, h('span', { class: 'hint' }, k), h('div', {}, v)))));

  // ---- Service times (owner/admin): what "late" means. The clock-in device only records when someone
  // scanned; the app decides lateness from these start times plus one grace period, for clock-in check-ins
  // only (taking attendance by hand is still marked P / L / E by the person doing it). A blank day means
  // no lateness is worked out for that day -- everyone who scanned is simply present.
  // ---- Colour theme: the church's own colours, shared by every computer and login of this church.
  // Owner/admin choose; everyone else sees which one is in use. Applied the moment it is picked.
  const currentBrand = cs.brandColor ?? DEFAULT_BRAND;
  // ---- Theme of the year (shown in large type on Home): the year, the theme, and its scripture.
  const thisYear = new Date().getFullYear();
  const yearThemeCard = h('div', { class: 'card', id: 'year-theme-card' }, h('b', {}, 'Theme of the year'),
    h('p', { class: 'hint' }, canManageChurch ? 'The church’s theme for the year. It is shown in large type on everyone’s Home screen during that year, and from December of the year before.' : 'The church’s theme for the year, as shown on Home. The super admin or an admin can change it.'),
    canManageChurch ? h('form', { onsubmit: async (e) => { e.preventDefault(); const f = e.target;
      const yearTheme = f.elements.yearTheme.value.replace(/\s+/g, ' ').trim();
      try {
        await repo.save('settings', { ...cs, id: 'church', yearTheme: yearTheme || undefined, yearThemeYear: Number(f.elements.yearThemeYear.value) || thisYear, yearThemeVerse: f.elements.yearThemeVerse.value.trim() || undefined });
        toast(yearTheme ? 'Theme of the year saved — it now shows on Home' : 'Theme of the year removed'); rerender();
      } catch (ex) { toast(ex.message, 'err'); }
    } },
      h('div', { class: 'row' },
        field('Year', h('select', { name: 'yearThemeYear' }, opts([thisYear - 1, thisYear, thisYear + 1].map(String), String(cs.yearThemeYear ?? thisYear)))),
        field('Scripture (optional)', h('input', { name: 'yearThemeVerse', value: cs.yearThemeVerse ?? '', placeholder: 'e.g. Isaiah 43:19' }))),
      field('Theme', h('textarea', { name: 'yearTheme', rows: 2, maxlength: 160, placeholder: 'e.g. A Year of Divine Elevation' }, cs.yearTheme ?? ''), 'Leave it empty to stop showing a theme.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save theme')))
      : cs.yearTheme ? h('p', {}, h('b', {}, cs.yearTheme), cs.yearThemeVerse && ` — ${cs.yearThemeVerse}`) : h('p', { class: 'hint' }, 'No theme set yet.'));
  const brandCard = h('div', { class: 'card', id: 'brand-card' }, h('b', {}, 'Colour theme'),
    h('p', { class: 'hint' }, canManageChurch
      ? 'Choose the colours for your church. Everyone who signs in to this church sees the same colours, in both light and dark mode.'
      : 'The colours your church uses. The super admin or an admin can change them.'),
    h('div', { class: 'brand-picker' }, BRANDS.map((b) => h('button', { type: 'button', class: `brand-swatch ${b.id === currentBrand ? 'on' : ''}`, disabled: !canManageChurch, 'aria-pressed': String(b.id === currentBrand),
      onclick: async () => {
        if (b.id === (cs.brandColor ?? DEFAULT_BRAND)) return;
        try { await repo.save('settings', { ...cs, id: 'church', brandColor: b.id }); await withColourFade(async () => { applyBrand(b.id); await rerender(); }); toast(`Colours changed to ${b.name}`); }
        catch (ex) { toast(ex.message, 'err'); }
      } }, h('span', { class: 'brand-dots' }, b.swatch.map((c) => h('i', { style: `background:${c}` }))), b.name))));

  // Start times now belong to each weekly service (Services tab); only the grace period stays here.
  const serviceTimesForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    const grace = Number(serviceTimesForm.elements.grace.value);
    try {
      await repo.save('settings', { ...cs, id: 'church', lateGraceMinutes: Number.isFinite(grace) && grace >= 0 ? Math.round(grace) : 30 });
      toast('Grace period saved'); rerender();
    } catch (ex) { toast(ex.message, 'err'); }
  } },
    h('p', { class: 'hint' }, 'The clock-in device only records when someone scanned — it cannot tell who is late. Each weekly service has its own start time (Services tab), and anyone whose first scan is later than the start time plus this grace period is marked Late.'),
    h('div', { class: 'row' }, field('Grace period (minutes)', h('input', { name: 'grace', type: 'number', min: 0, max: 180, value: cs.lateGraceMinutes ?? 30, style: 'max-width:140px' }), 'Scanning up to this long after the start time still counts as on time.')),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save grace period'),
      typeof go === 'function' && h('button', { type: 'button', class: 'btn ghost', onclick: () => go('services') }, icon('clock', { size: 14 }), 'Set service times in Services')));

  // ---- Clock-in device, offline edition: the PC asks the device for new scans itself, over the church's
  // own network (no internet needed), and files them as attendance. The password is kept on this PC and
  // never shown again; leaving the field blank keeps the saved one.
  const clockinCard = isLocalEdition && canManageChurch && clockinCardFor();
  function clockinCardFor() {
    const statusLine = h('p', { class: 'hint' }, 'Checking…');
    const result = h('p', { class: 'hint' });
    const finder = h('div', {});
    const form = h('form', { onsubmit: async (e) => { e.preventDefault();
      try { await repo.clockinConfig(read(true)); toast('Clock-in device saved'); form.elements.password.value = ''; await refresh(); } catch (ex) { toast(ex.message, 'err'); }
    } },
      h('div', { class: 'row' },
        field('Device address', h('input', { name: 'host', placeholder: '192.168.1.50', autocomplete: 'off' }), 'Shown on the device\'s screen, or use "Find my device" below.'),
        field('Device username', h('input', { name: 'username', autocomplete: 'off' })),
        field('Device password', h('input', { name: 'password', type: 'password', autocomplete: 'new-password' }), 'The login for the device\'s own web page. Leave blank to keep the saved one.')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'enabled' }), ' Collect attendance from this device automatically'),
      h('p', { class: 'actions' },
        h('button', { class: 'btn' }, 'Save'),
        h('button', { type: 'button', class: 'btn ghost', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true; result.textContent = 'Trying the device…';
          try { const r = await repo.clockinTest(read(false)); result.textContent = r.ok ? `Connected. ${r.scansLastHour} scan${r.scansLastHour === 1 ? '' : 's'} in the last hour.` : r.error; result.className = `hint ${r.ok ? '' : 'err'}`; }
          catch (ex) { result.textContent = ex.message; result.className = 'hint err'; }
          finally { b.disabled = false; }
        } }, 'Test connection'),
        h('button', { type: 'button', class: 'btn ghost', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true; finder.replaceChildren(h('p', { class: 'hint' }, 'Looking on this network… this takes about 10 seconds.'));
          try {
            const { devices } = await repo.clockinFind();
            finder.replaceChildren(devices.length
              ? h('div', {}, h('p', { class: 'hint' }, 'Found on this network — pick the clock-in device:'), ...devices.map((d) => h('button', { type: 'button', class: 'btn ghost sm', style: 'margin:2px', onclick: () => { form.elements.host.value = d.ip; toast(`Address ${d.ip} filled in — now enter the password and Save.`); } }, `${d.ip}${d.realm ? ` (${d.realm})` : ''}`)))
              : h('p', { class: 'hint' }, 'Nothing that looks like a clock-in device answered. Check that it is switched on and on the same Wi-Fi/cable network as this computer.'));
          } catch (ex) { finder.replaceChildren(h('p', { class: 'hint err' }, ex.message)); }
          finally { b.disabled = false; }
        } }, 'Find my device'),
        h('button', { type: 'button', class: 'btn ghost', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try {
            const { users } = await repo.clockinEnrolled();
            const rows = [['Name', 'Device ID', 'Phone', 'Email', 'Gender', 'Status', 'Birthday', 'Household'], ...users.map((u) => [u.name ?? '', u.deviceUserId ?? '', '', '', '', '', '', ''])];
            download(`clock-in-device-users-${today()}.csv`, toCSV(rows), 'text/csv');
            toast(`Downloaded ${users.length} enrolled ${users.length === 1 ? 'person' : 'people'} — fill in the rest, then upload it under Members.`);
          } catch (ex) { toast(ex.message, 'err'); }
          finally { b.disabled = false; }
        } }, icon('download', { size: 15 }), 'List people enrolled on the device'),
        h('button', { type: 'button', class: 'btn ghost', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try { await repo.clockinPoll(); await sync(); toast('Checked the device'); await refresh(); } catch (ex) { toast(ex.message, 'err'); }
          finally { b.disabled = false; }
        } }, 'Check for new scans now')),
      result, finder);
    function read(withEnabled) {
      const el = form.elements;
      return { host: el.host.value, username: el.username.value, password: el.password.value, ...(withEnabled && { enabled: el.enabled.checked }) };
    }
    async function refresh() {
      try {
        const st = await repo.clockinStatus();
        const el = form.elements;
        if (document.activeElement !== el.host) el.host.value = st.host ?? '';
        if (document.activeElement !== el.username) el.username.value = st.username ?? '';
        el.enabled.checked = !!st.enabled;
        const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m === 1 ? '1 minute ago' : m < 90 ? `${m} minutes ago` : new Date(t).toLocaleString(); };
        statusLine.className = `hint ${st.enabled && st.lastError ? 'err' : ''}`;
        statusLine.textContent = !st.configured ? 'Not set up yet.'
          : !st.enabled ? 'Saved, but switched off.'
          : st.lastError ? `Not working: ${st.lastError}`
          : st.lastOk ? `Working. Last checked ${ago(st.lastOk)}${st.lastRecordedAt ? `; last attendance recorded ${ago(st.lastRecordedAt)}` : ''}.`
          : 'Switched on; waiting for the first check…';
        const extra = [];
        if (st.enabled && st.unmatched?.length) extra.push(`These device numbers are not linked to a member yet: ${st.unmatched.join(', ')}. Add each under Members → open a member → Edit → "Clock-in device ID".`);
        if (st.enabled && st.skippedDays?.length) extra.push(`No service or ministry meeting is set for ${st.skippedDays.join(', ')}, so those scans were not recorded. Set "Meets on" on the ministry.`);
        extraLine.textContent = extra.join(' ');
      } catch (ex) { statusLine.textContent = ex.message; }
    }
    const extraLine = h('p', { class: 'hint' });
    refresh();
    return h('div', { class: 'card', id: 'clockin-card' }, h('b', { class: 'card-title-ico' }, icon('fingerprint', { size: 17 }), 'Clock-in device'),
      h('p', { class: 'hint' }, 'The church computer and the clock-in device only need to be on the same network (Wi-Fi or cable). This computer then collects attendance from the device by itself every 30 seconds, and marks people late using the service times above. No internet and no USB stick needed. Each member needs their "Clock-in device ID" set to match their number on the device.'),
      statusLine, extraLine, form);
  }

  // ---- SMS (Arkesel): owner/admin only. The API key is never sent back to the client once
  // saved (server/src/app.js's GET /sms/config only ever returns whether it's configured and
  // the sender ID), so changing the sender ID later means re-entering the API key too.
  const smsForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    try {
      const r = await repo.saveSmsConfig(val(smsForm, 'apiKey'), val(smsForm, 'senderId'));
      toast(r.configured ? 'SMS sender saved' : 'SMS sender removed'); rerender();
    } catch (ex) { toast(ex.message, 'err'); }
  } },
    h('p', { class: 'hint' }, smsConfig?.configured
      ? `Configured — sender ID "${smsConfig.senderId}". To change either field, re-enter your Arkesel API key (it's never shown back here for security).`
      : 'Get an API key from your Arkesel dashboard (sms.arkesel.com) and a registered sender ID, then enter them here to let Notices text members.'),
    h('div', { class: 'row' },
      field('Arkesel API key', h('input', { name: 'apiKey', type: 'password', autocomplete: 'off', placeholder: smsConfig?.configured ? 'Leave blank to keep the current key' : 'Paste your Arkesel API key' })),
      field('Sender ID', h('input', { name: 'senderId', value: smsConfig?.senderId ?? '', maxlength: 11, placeholder: 'e.g. GraceChapel' }), '3–11 letters/numbers, as registered with Arkesel.')),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save SMS settings'),
      smsConfig?.configured && h('button', { type: 'button', class: 'btn del', onclick: async () => {
        if (await confirmDialog('Remove the SMS sender configuration? Notices will no longer be able to text members.', 'Remove')) { try { await repo.saveSmsConfig('', ''); toast('SMS sender removed'); rerender(); } catch (ex) { toast(ex.message, 'err'); } }
      } }, 'Remove')));

  // ---- Paystack (online giving): owner/admin only. Each church connects its OWN Paystack
  // account, so a gift lands straight in that church's own balance — this app never touches the
  // money. The secret key is never sent back once saved, same as the Arkesel API key above.
  const givingLink = `${location.origin}/give.html?t=${user.tenantId}`;
  const paystackForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    try {
      const r = await repo.savePaystackConfig(val(paystackForm, 'secretKey'), val(paystackForm, 'publicKey'));
      toast(r.configured ? 'Online giving connected' : 'Online giving disconnected'); rerender();
    } catch (ex) { toast(ex.message, 'err'); }
  } },
    h('p', { class: 'hint' }, paystackConfig?.configured
      ? `Connected${paystackConfig.testMode ? ' — test mode keys (switch to live keys when you\'re ready to accept real payments)' : ' — live'}. To change either field, re-enter your Paystack secret key (it's never shown back here for security).`
      : "Create a free account at paystack.com, then copy your API keys from Settings > API Keys & Webhooks (use the test keys first) and paste them here to let members give online by mobile money or card."),
    h('div', { class: 'row' },
      field('Paystack secret key', h('input', { name: 'secretKey', type: 'password', autocomplete: 'off', placeholder: paystackConfig?.configured ? 'Leave blank to keep the current key' : 'sk_test_… or sk_live_…' })),
      field('Paystack public key', h('input', { name: 'publicKey', value: paystackConfig?.configured ? paystackConfig.publicKey : '', placeholder: 'pk_test_… or pk_live_…' }))),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save giving settings'),
      paystackConfig?.configured && h('button', { type: 'button', class: 'btn del', onclick: async () => {
        if (await confirmDialog('Disconnect Paystack? Your giving link will stop accepting payments until you reconnect it.', 'Disconnect')) { try { await repo.savePaystackConfig('', ''); toast('Online giving disconnected'); rerender(); } catch (ex) { toast(ex.message, 'err'); } }
      } }, 'Disconnect')),
    paystackConfig?.configured && h('div', {}, h('p', { class: 'hint' }, 'Share this link with your members so they can give online — post it in Notices, WhatsApp, or your church bulletin:'),
      h('div', { class: 'row' }, h('input', { readonly: true, value: givingLink, onclick: (e) => e.target.select() }),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { await navigator.clipboard?.writeText(givingLink); toast('Link copied'); } }, icon('download', { size: 13 }), 'Copy link'))));

  // ---- WhatsApp (broadcast + check-in-by-reply): owner/admin only. Each church connects its OWN
  // WhatsApp Business API access — from Meta directly, or through a BSP such as Arkesel — the
  // same "bring your own account" pattern as SMS/Paystack above. The access token is never sent
  // back once saved. A member who replies "IN" to the church's WhatsApp number is automatically
  // marked present on today's attendance (server/src/app.js's POST /whatsapp/webhook) — nothing
  // to set up for that beyond connecting the account below.
  const whatsappForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    try {
      const r = await repo.saveWhatsappConfig({
        phoneNumberId: val(whatsappForm, 'phoneNumberId'), accessToken: val(whatsappForm, 'accessToken'),
        baseUrl: val(whatsappForm, 'baseUrl'), templateName: val(whatsappForm, 'templateName'),
        templateLang: val(whatsappForm, 'templateLang'), checkinService: val(whatsappForm, 'checkinService'),
      });
      toast(r.configured ? 'WhatsApp connected' : 'WhatsApp disconnected'); rerender();
    } catch (ex) { toast(ex.message, 'err'); }
  } },
    h('p', { class: 'hint' }, whatsappConfig?.configured
      ? "Connected. To change the phone number or reconnect, re-enter your access token (it's never shown back here for security)."
      : 'Set up a WhatsApp Business API connection — from Meta directly (developers.facebook.com, after Business Verification) or through a provider like Arkesel — then paste the phone number ID and access token here.'),
    h('div', { class: 'row' },
      field('WhatsApp phone number ID', h('input', { name: 'phoneNumberId', value: whatsappConfig?.configured ? whatsappConfig.phoneNumberId : '', placeholder: 'e.g. 109876543210987' })),
      field('Access token', h('input', { name: 'accessToken', type: 'password', autocomplete: 'off', placeholder: whatsappConfig?.configured ? 'Leave blank to keep the current token' : 'Paste your access token' }))),
    h('div', { class: 'row' },
      field('Notice template name', h('input', { name: 'templateName', value: whatsappConfig?.templateName ?? '', placeholder: 'e.g. church_notice' }), 'The one Meta-approved template (with a single {{1}} body variable) a broadcast notice is sent through.'),
      field('Template language code', h('input', { name: 'templateLang', value: whatsappConfig?.templateLang ?? 'en_US', placeholder: 'en_US' })),
      field('Default check-in service name', h('input', { name: 'checkinService', value: whatsappConfig?.checkinService ?? '', placeholder: 'Sunday service' }), 'Used when a member texts "IN" and no attendance record exists yet for today.')),
    h('details', {}, h('summary', {}, 'Advanced: custom API base URL'),
      field('Base URL', h('input', { name: 'baseUrl', value: whatsappConfig?.baseUrl ?? '', placeholder: 'Default: https://graph.facebook.com/v20.0' }), "Only change this if your provider (e.g. a BSP other than Meta directly) gave you a different address to send through.")),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save WhatsApp settings'),
      whatsappConfig?.configured && h('button', { type: 'button', class: 'btn del', onclick: async () => {
        if (await confirmDialog('Disconnect WhatsApp? Broadcasts and check-in-by-reply will stop working until you reconnect it.', 'Disconnect')) { try { await repo.saveWhatsappConfig({}); toast('WhatsApp disconnected'); rerender(); } catch (ex) { toast(ex.message, 'err'); } }
      } }, 'Disconnect')),
    whatsappConfig?.configured && h('p', { class: 'hint' }, 'Members can also text "IN" to your WhatsApp number to check themselves into today\'s attendance — no setup needed beyond this.'));

  // ---- QR self-check-in: nothing to "connect" — no third-party account is involved at all, the
  // QR code just encodes a link to this church's own public check-in page (app/checkin.html) with
  // this church's tenantId baked in. Display it on a screen or print it at the entrance; a member
  // scans it with their own phone's camera (no app to install), enters their phone number, and is
  // marked present on today's whole-church attendance the same way a WhatsApp "IN" reply is.
  const checkinLink = `${location.origin}/checkin.html?t=${user.tenantId}`;
  const qrCanvas = canViewCheckin && h('canvas', { class: 'checkin-qr', 'aria-label': 'Check-in QR code' });
  const checkinForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    try { await repo.saveCheckinConfig(val(checkinForm, 'serviceName')); toast('Check-in settings saved'); rerender(); } catch (ex) { toast(ex.message, 'err'); }
  } },
    field('Default check-in service name', h('input', { name: 'serviceName', value: checkinConfig?.serviceName ?? '', placeholder: 'Sunday service' }),
      "Used when a member scans the code and no attendance record exists yet for today — falls back to your WhatsApp check-in service name, then \"Sunday service\", if left blank."),
    h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Save')));
  if (qrCanvas) renderQrToCanvas(qrCanvas, checkinLink, { moduleSize: 6 });

  // ---- Help & Support: everyone can see this (no role check) -- an about blurb, a short FAQ
  // (native <details>/<summary>, the same disclosure pattern already used above for WhatsApp's
  // "Advanced" field and elsewhere in the app), and two direct contact buttons. Placed right
  // before the Danger zone so it's the last "normal" card on the page, not mixed in among the
  // admin-only integration cards above it.
  const helpFaqs = (isLocalEdition ? [
    ["Does it work without an internet connection?", "Yes \u2014 this copy of The ChurchFlow keeps everything on this computer and never needs the internet for records, attendance, finance or reports. Only optional extras that send things out (text messages, online giving) need a connection."],
    ["Where are our records kept?", "Only on this computer. That is why Settings \u2192 Backups makes a dated copy every day, and why a second copy on a USB drive is worth setting up."],
    ["Is my church's data safe?", "Only people with a staff login can open it, and nothing is sent anywhere. Giving and finance records are append-only, so a posted entry can never be silently edited or deleted \u2014 corrections are made with new entries. Keep your backups up to date."],
    ["How do I get help or report a problem?", "Use the buttons below to email or WhatsApp us directly, any time."],
  ] : [
    ["Does it work without an internet connection?", "Yes \u2014 every screen works fully offline on each device. Anything you enter is saved immediately on that device and syncs automatically the next time it's back online."],
    ["Is my church's data safe?", "Each church's data is kept completely separate, and only your own staff accounts can sign in to it. Giving and finance records are append-only, so a posted entry can never be silently edited or deleted \u2014 corrections are always recorded as new, linked entries."],
    ["How do updates work?", "The desktop app checks for updates automatically while it's open and connected to the internet, and lets you install them with one click."],
    ["How do I get help or report a problem?", "Use the buttons below to email or WhatsApp us directly, any time."],
  ]);
  // ---- Backups (offline edition): dated copies of everything on this computer, a daily one made
  // automatically, an optional second copy on a USB / external drive, and a way to put one back.
  // The records live only on this PC, so these copies are the church's only safety net.
  // Offline edition, owner only: the one-time code that gets the owner back in after a forgotten
  // password (there is no email to send a reset link to). Making a new one needs the current password.
  function recoveryCard() {
    const open = () => {
      const pw = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
      const err = h('div', { class: 'err', role: 'alert' });
      const body = h('div', {});
      const form = h('form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try {
          const r = await repo.newRecoveryCode(pw.value);
          body.replaceChildren(h('p', {}, 'Here is your new recovery code. The old one no longer works. Write it down and keep it somewhere safe that is not on this computer.'),
            h('div', { class: 'recovery-code selectable' }, r.recoveryCode),
            h('p', { class: 'actions noprint' },
              h('button', { type: 'button', class: 'btn ghost', onclick: () => printPage({ classes: ['printing-modal'] }) }, icon('print', { size: 15 }), 'Print'),
              h('button', { class: 'btn', onclick: () => m.close() }, 'Done')));
        } catch (ex) { err.textContent = ex.message; }
      } }, h('p', {}, 'Enter your password to create a new recovery code. It replaces the one you have now.'),
        h('label', {}, 'Your password'), pw, err, h('p', { class: 'actions' }, h('button', { class: 'btn' }, 'Create new code')));
      body.append(form);
      const m = modal('New recovery code', body); pw.focus();
    };
    return h('div', { class: 'card' }, h('b', {}, 'Recovery code'),
      h('p', { class: 'hint' }, 'If you forget your password, the recovery code saved when the church was set up lets you choose a new one. Lost it? Make a new one here.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: open }, 'Create a new recovery code')));
  }
  const backupCard = backupInfo && backupCardFor(backupInfo);
  function backupCardFor(info) {
    const when = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    const size = (b) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
    const lastOk = info.files[0];
    const problems = (info.last?.results ?? []).filter((r) => !r.ok);
    const stale = !lastOk || Date.now() - lastOk.modified > 3 * 86_400_000;
    const DAY = 86_400_000;
    const driveDays = info.lastOnDrive ? Math.floor((Date.now() - info.lastOnDrive) / DAY) : null;
    // The USB copy is what survives a broken or stolen computer, so it gets its own warning.
    const driveNote = !info.extraDir
      ? 'You have no copy on a USB drive yet. If this computer breaks or is stolen, the records go with it. Plug in a USB drive and turn it on below.'
      : driveDays === null ? 'The USB drive is set up but has no backup yet. Press “Back up now” with the drive plugged in.'
      : driveDays >= 7 ? `The last copy on the USB drive is ${driveDays} days old. Plug the drive in and press “Back up now”.` : null;
    const onMac = String(info.defaultDir ?? '').startsWith('/'); // backup folders on a Mac look like /Users/..., on Windows C:\...
    const examplePath = onMac ? '/Volumes/USB DRIVE/ChurchFlow Backups' : 'E:\\ChurchFlow Backups';
    const driveName = (d) => (onMac ? d.replace(/^\/Volumes\//, '').replace(/\/$/, '') : d.replace('\\', ''));
    const driveInput = h('input', { name: 'extraDir', value: info.extraDir ?? '', placeholder: `e.g. ${examplePath}`, list: 'backup-drives', autocomplete: 'off', style: 'min-width:260px' });
    const driveList = h('datalist', { id: 'backup-drives' }, info.drives.map((d) => h('option', { value: `${d}ChurchFlow Backups` })));
    const run = async (btn) => {
      btn.disabled = true; const label = btn.textContent; btn.textContent = 'Backing up…';
      try {
        const r = await repo.runBackup();
        const bad = r.results.filter((x) => !x.ok);
        if (bad.length) toast(bad.map((x) => x.error).join(' '), 'err'); else toast(`Backed up to ${r.results.length === 2 ? 'this computer and the USB drive' : 'this computer'}.`);
        rerender();
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; btn.textContent = label; }
    };
    const restore = async (f) => {
      const ok = await confirmDialog(`Put the church's records back to how they were on ${when(f.modified)}? Everything entered since then will be replaced. A copy of today's records is saved first, so this can be undone.`, 'Restore this backup');
      if (!ok) return;
      toast('Restoring… please wait a moment.');
      try {
        await repo.restoreBackup(f.path);
        if (!(await repo.waitForServer())) return toast('The restore is taking long. Close and reopen The ChurchFlow to finish.', 'err');
        await repo.resync(); toast('Restored. Your records are back as of that backup.'); rerender();
      } catch (e) { toast(e.message, 'err'); }
    };
    return h('div', { class: 'card' }, h('b', { class: 'card-title-ico' }, icon('shield', { size: 17 }), 'Backups — protect your records'),
      h('p', { class: 'hint' }, 'All of your church\'s records are kept on this computer only. A backup is a dated copy of everything. One is made automatically every day while the app is open — keep a second copy on a USB drive so a broken computer never means lost records.'),
      h('p', {}, lastOk ? `Last backup: ${when(lastOk.modified)}` : 'No backup yet.'),
      (stale || problems.length > 0) && h('p', { class: 'err', role: 'alert' }, problems.length
        ? problems.map((p) => p.error).join(' ')
        : lastOk ? 'The last backup is more than 3 days old. Press “Back up now”.' : 'Press “Back up now” to make the first one.'),
      driveNote && h('p', { class: 'err', role: 'alert' }, driveNote),
      h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: (e) => run(e.currentTarget) }, icon('download', { size: 15 }), 'Back up now')),
      h('p', { class: 'hint' }, `Copies on this computer are kept in: ${info.defaultDir}`),
      h('form', { onsubmit: async (e) => { e.preventDefault();
        try { await repo.setBackupDrive(driveInput.value.trim()); toast(driveInput.value.trim() ? 'USB drive copy turned on.' : 'USB drive copy turned off.'); rerender(); } catch (ex) { toast(ex.message, 'err'); } } },
        field('Second copy on a USB / external drive (optional)', h('div', { class: 'input-with-btn' }, driveInput, driveList,
          h('button', { class: 'btn ghost' }, info.extraDir ? 'Save' : 'Turn on')),
          info.drives.length ? `Drives found: ${info.drives.map(driveName).join(', ')}` : `Plug in the USB drive, then type its folder, e.g. ${examplePath}.`),
        info.drives.length > 0 && !info.extraDir && h('p', { class: 'actions' }, ...info.drives.map((d) =>
          h('button', { type: 'button', class: 'btn sm', onclick: () => { driveInput.value = `${d}ChurchFlow Backups`; driveInput.form.requestSubmit(); } }, `Use drive ${driveName(d)}`)))),
      info.files.length > 0 && h('div', { class: 'saved-backups' }, h('b', {}, 'Saved backups'),
        info.files.slice(0, 10).map((f) => h('div', { class: 'feed' },
          h('span', { class: 'hint' }, `${when(f.modified)} · ${f.kind === 'drive' ? 'USB drive' : 'This computer'} · ${size(f.size)}`),
          ' ', h('button', { class: 'btn ghost sm', onclick: () => restore(f) }, 'Restore')),
        ),
        info.files.length > 10 && h('p', { class: 'hint' }, `+ ${info.files.length - 10} older`)),
      h('p', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => openRestore({ repo, onDone: () => { repo.resync().finally(rerender); } }) }, 'Restore from a backup on another drive…')));
  }

  const helpCard = h('div', { class: 'card', id: 'help-card' }, h('b', {}, 'Help & Support'),
    h('p', { class: 'hint' }, `The ChurchFlow v${APP_VERSION} \u00b7 by Joey Studios`),
    ...helpFaqs.map(([q, a]) => h('details', {}, h('summary', {}, q), h('p', { class: 'hint' }, a))),
    h('p', { class: 'actions' },
      h('a', { class: 'btn ghost', href: 'mailto:joelmensah40@gmail.com' }, icon('chat', { size: 15 }), 'Email support'),
      h('a', { class: 'btn ghost', href: 'https://wa.me/233547580808', target: '_blank', rel: 'noopener' }, icon('phone', { size: 15 }), 'WhatsApp support')));

  // ---- Factory reset: owner/admin only, and deliberately the very last, most visually distinct
  // thing on the page (see '.card.danger-zone' in style.css) -- wipes every member, household,
  // attendance record, transaction, ministry, and setting this church has ever saved, but keeps
  // this login and every other staff login working, so there's something to sign back into
  // afterwards. See server/src/app.js's POST /account/factory-reset for exactly what "wipe"
  // means (a real tombstone-based delete, not a local-only one) -- every other signed-in device
  // picks this up on its own next sync, same as any other delete.
  const resetForm = canManageChurch && h('form', { onsubmit: async (e) => { e.preventDefault();
    const typedName = val(resetForm, 'churchName');
    if (typedName !== (church ?? '')) return toast("That doesn't match your church's name exactly.", 'err');
    if (!(await confirmDialog(`This permanently deletes every member, attendance record, transaction, and everything else "${church}" has ever saved -- on every device, the next time each one syncs. Staff logins are kept, so you can sign back in to an empty church afterwards. This cannot be undone.`, 'Delete everything'))) return;
    const btn = resetForm.querySelector('button[type=submit]'); if (btn) btn.disabled = true;
    try {
      await repo.factoryReset(val(resetForm, 'password'), typedName);
      toast('Church data wiped -- starting fresh.');
      rerender();
    } catch (ex) { toast(ex.message, 'err'); }
    finally { if (btn) btn.disabled = false; }
  } },
    h('p', { class: 'hint' }, `Type your church's name exactly ("${church ?? ''}") and enter your password to permanently wipe every member, household, attendance record, transaction, ministry, and setting this church has ever saved. Staff logins are kept -- there's just nothing left in them afterwards. This cannot be undone.`),
    h('div', { class: 'row' },
      field('Church name', h('input', { name: 'churchName', placeholder: church ?? '', autocomplete: 'off' })),
      field('Your password', h('input', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' }))),
    h('p', { class: 'actions' }, h('button', { type: 'submit', class: 'btn danger' }, 'Delete all church data')));

  // Settings is long, so it is split into sections with a tab strip, like the pages of a program's
  // Options window. Every section is built (so links such as the status bar's backup warning can find
  // their card) and the tabs only show one at a time; revealInSettings() in ui.js opens the right one.
  const sections = [
    ['account', 'My account', [
    h('div', { class: 'card', id: 'my-profile' }, h('b', {}, 'My profile'), profile),
    h('div', { class: 'card', id: 'my-password' }, h('b', {}, 'Password'), pw),
    h('div', { class: 'card' }, h('b', {}, 'Appearance'),
      h('p', { class: 'hint' }, 'Only affects this device/browser — everyone signed in here chooses their own.'), themeTabs),
    isLocalEdition && user.role === 'owner' && recoveryCard(),
    ]],
    ['church', 'Church', [
    licenceCard,
    churchCard,
    yearThemeCard,
    brandCard,
    canManageChurch && h('div', { class: 'card' }, h('b', {}, 'Lateness'), serviceTimesForm),
    clockinCard,
    // Texts, online giving, WhatsApp, the phone check-in link and the clock-in device all need internet or a
    // public web address, which the one-PC offline edition does not have -- so it doesn't show them.
    !isLocalEdition && canManageChurch && h('div', { class: 'card' }, h('b', {}, 'SMS (Arkesel)'), smsForm),
    !isLocalEdition && canManageChurch && h('div', { class: 'card' }, h('b', {}, 'Online giving (Paystack)'), paystackForm),
    !isLocalEdition && canManageChurch && h('div', { class: 'card' }, h('b', {}, 'WhatsApp (broadcast + check-in)'), whatsappForm),
    !isLocalEdition && canViewCheckin && h('div', { class: 'card' }, h('b', {}, 'QR check-in'),
      h('p', { class: 'hint' }, 'Display this on a screen or print it at the entrance — a member scans it with their own phone camera, enters their phone number, and is marked present for today. No account to connect, nothing to install.'),
      h('div', { class: 'checkin-qr-row' }, qrCanvas,
        h('div', { class: 'checkin-qr-actions' },
          h('div', { class: 'row' }, h('input', { readonly: true, value: checkinLink, onclick: (e) => e.target.select() }),
            h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { await navigator.clipboard?.writeText(checkinLink); toast('Link copied'); } }, icon('download', { size: 13 }), 'Copy link')),
          h('button', { type: 'button', class: 'btn ghost sm', onclick: () => download('check-in-qr-code.svg', qrToSvgString(checkinLink, { moduleSize: 10 }), 'image/svg+xml') }, icon('print', { size: 13 }), 'Download for printing (SVG)'))),
      canManageChurch && checkinForm),
    canManageChurch && go && h('div', { class: 'card' }, h('b', {}, 'Staff & leaders'),
      h('p', { class: 'hint' }, 'Create logins for other office staff and ministry leaders, change roles, reset passwords, or deactivate an account.'),
      h('p', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: () => go('staff') }, icon('staff', { size: 15 }), 'Manage staff & leaders'))),
    ]],
    ['data', isLocalEdition ? 'Backups & data' : 'Data & devices', [
    backupCard && h('div', { id: 'backup-card' }, backupCard),
    !isLocalEdition && h('div', { class: 'card' }, h('b', {}, 'Sync & backup'), h('p', { class: 'hint' }, `Last synced: ${last ? new Date(last).toLocaleString() : 'never'} · ${pending} change${pending === 1 ? '' : 's'} waiting`),
      h('p', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => { await sync(); toast('Sync finished'); } }, 'Sync now'),
        h('button', { class: 'btn ghost', onclick: async () => download(`church-backup-${today()}.json`, await repo.backup(), 'application/json') }, icon('download', { size: 15 }), 'Download backup (JSON)'),
        h('button', { class: 'btn ghost', onclick: async () => { if (!isLocalEdition && !navigator.onLine) return toast('You need to be online.', 'err');
          if (await confirmDialog('Re-download all data from the server? Use this if something looks out of date.', 'Re-download')) { try { await repo.resync(); toast('Data refreshed'); rerender(); } catch (e) { toast(e.message, 'err'); } } } }, icon('sync', { size: 15 }), 'Re-download data'))),
    !isLocalEdition && h('div', { class: 'card' }, h('b', { class: 'card-title-ico' }, icon('fingerprint', { size: 17 }), 'Clock-in device'),
      h('p', { class: 'hint' }, 'Pull the list of people already enrolled on the Hikvision face/fingerprint clock-in terminal, as a spreadsheet you can open in Excel — review and fill in the rest (phone, status, household…), then upload it under Members → "Upload member spreadsheet" to actually create or update those member records. This only works when this app is running on a computer on the same network as the device (see README, "Hikvision clock-in integration").'),
      h('p', { class: 'actions' }, h('button', { class: 'btn ghost', onclick: async (e) => {
        const btn = e.currentTarget; btn.disabled = true;
        try {
          const r = await fetch('/api/device/pull-users', { method: 'POST' });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || `Could not reach the device (HTTP ${r.status}).`);
          const rows = [['Name', 'Device ID', 'Phone', 'Email', 'Gender', 'Status', 'Birthday', 'Household'],
            ...data.users.map((u) => [u.name ?? '', u.deviceUserId ?? '', '', '', '', '', '', ''])];
          download(`clock-in-device-users-${today()}.csv`, toCSV(rows), 'text/csv');
          toast(`Downloaded ${data.users.length} enrolled ${data.users.length === 1 ? 'person' : 'people'} as a spreadsheet — open it in Excel, fill in the rest, then upload it under Members.`);
        } catch (ex) { toast(ex.message, 'err'); }
        finally { btn.disabled = false; }
      } }, icon('download', { size: 15 }), 'Pull enrolled users from device'))),
    canManageChurch && h('div', { class: 'card danger-zone' }, h('b', {}, 'Danger zone'), resetForm),
    ]],
    ['help', 'Help', [
    helpCard,
    ]],
  ].map(([key, label, cards]) => [key, label, cards.filter(Boolean)]).filter(([, , cards]) => cards.length);
  if (!sections.some(([k]) => k === activeSection)) activeSection = sections[0][0];
  const tabBtns = sections.map(([key, label]) => h('button', { type: 'button', 'data-tab': key, class: key === activeSection ? 'on' : '', onclick: () => showSection(key) }, label));
  const panels = sections.map(([key, , cards]) => h('div', { 'data-sec': key, hidden: key !== activeSection }, ...cards));
  function showSection(key) {
    activeSection = key;
    tabBtns.forEach((b) => b.classList.toggle('on', b.dataset.tab === key));
    panels.forEach((p) => { p.hidden = p.dataset.sec !== key; });
  }
  return h('div', {}, h('h2', {}, 'Settings'),
    h('div', { class: 'card' }, h('b', {}, church ?? 'Your church'), h('p', { class: 'hint' }, `${user.name} · ${user.email} · ${roleLabel(user.role)}`)),
    // My profile and Password come right after the church summary, ahead of church-wide/admin
    // settings — this is where the top bar's account badge jumps to (see main.js), so it's the
    // signed-in person's own settings, not something they have to scroll past the rest to find.
    sections.length > 1 && h('div', { class: 'tabs settings-tabs' }, ...tabBtns),
    ...panels);
}
