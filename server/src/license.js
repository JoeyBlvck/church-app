// Licence keys for the offline edition (one church on one computer).
//
// A key is made by Joey Studios' key generator (tools/churchflow-keygen.mjs) with a private key that
// never leaves Joel's own computer. It carries the church's name, the plan (pilot or full) and the last
// day it is valid, signed with Ed25519. This server checks the signature with the matching PUBLIC key
// below -- no internet needed -- so a key cannot be made up or edited (changing the date breaks the
// signature), and a key made for one church does not work for another: it must match both the church's
// name and the email its super admin signs in with (the one chosen when the app was set up).
//
// Without a key a new installation runs as a 30-day trial. Thirty days before a key (or the trial)
// ends, admins see a reminder; after it ends the church can still open, print, export and back up
// everything, but nothing new is saved until a new key is entered (Settings -> Licence).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Written by `node tools/churchflow-keygen.mjs init` (the matching private key stays with Joey Studios).
export const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEACeAtDnRWdoO4eUvLGTQZYysry3zDFNXzkfWFCr+klg0=
-----END PUBLIC KEY-----`;

export const TRIAL_DAYS = 30;
export const REMIND_DAYS = 30;
const DAY = 86_400_000;
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
// "Love Assemblies of God" and "love assemblies of god " are the same church.
export const sameChurch = (a, b) => String(a ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === String(b ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Used by the key generator: payload -> "CF1.<payload>.<signature>".
export function signKey(payload, privateKeyPem) {
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(privateKeyPem));
  return `CF1.${body}.${b64url(sig)}`;
}

// The key's contents when its signature is good, otherwise null. Spaces and line breaks (from pasting
// it out of a WhatsApp message) are ignored.
export function readKey(key, publicKeyPem = PUBLIC_KEY_PEM) {
  const k = String(key ?? '').replace(/\s+/g, '');
  const m = /^CF1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(k);
  if (!m) return null;
  try {
    if (!crypto.verify(null, Buffer.from(m[1]), crypto.createPublicKey(publicKeyPem), unb64url(m[2]))) return null;
    const p = JSON.parse(unb64url(m[1]).toString('utf8'));
    // u is the last day the key works, or "never" for a key with no end (unlimited).
    if (p?.v !== 1 || !p.c || !(p.u === 'never' || /^\d{4}-\d{2}-\d{2}$/.test(p.u ?? ''))) return null;
    const unlimited = p.u === 'never';
    return { church: p.c, email: p.e ? String(p.e).toLowerCase() : null, plan: p.p === 'full' ? 'full' : 'pilot', until: unlimited ? null : p.u, unlimited, issued: p.i ?? null, key: k };
  } catch { return null; }
}

export function createLicense({ db, dataDir, publicKeyPem = PUBLIC_KEY_PEM, now = () => Date.now() }) {
  const file = path.join(dataDir, 'licence.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (s) => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(s, null, 2)); fs.renameSync(tmp, file); };
  const churchName = () => db.prepare('SELECT name FROM tenants LIMIT 1').get()?.name ?? null;
  const ownerEmail = () => db.prepare("SELECT email FROM users WHERE role = 'owner' LIMIT 1").get()?.email?.toLowerCase() ?? null;
  // Why a key does not belong to this computer's church, or null when it does.
  const mismatch = (lic) => {
    const name = churchName();
    if (name && !sameChurch(lic.church, name)) return `That key was made for “${lic.church}”, not for ${name}. Ask Joey Studios for a key for this church.`;
    if (!lic.email) return 'That key has no super admin email in it. Ask Joey Studios for a new key.';
    const owner = ownerEmail();
    if (owner && lic.email !== owner) return `That key was made for the super admin ${lic.email}, but this church's super admin signs in as ${owner}. Ask Joey Studios for a key with ${owner}.`;
    return null;
  };

  // The date used for "has it ended": never earlier than the latest date this computer has already
  // reached, so turning the computer's clock back does not bring an ended licence back to life.
  function today() {
    const s = read();
    const t = now();
    if (!s.trialStart || !s.seen || t > s.seen + 3_600_000) write({ ...s, trialStart: s.trialStart ?? t, seen: Math.max(t, s.seen ?? 0) }); // at most hourly
    return Math.max(t, s.seen ?? 0);
  }

  function status() {
    const t = today(), s = read(), name = churchName();
    if (!name) return { state: 'setup', canWrite: true }; // no church yet: the first-run setup screen
    const lic = s.key ? readKey(s.key, publicKeyPem) : null;
    const valid = lic && !mismatch(lic) ? lic : null;
    if (valid?.unlimited) return { state: 'active', canWrite: true, remind: false, church: name, plan: valid.plan, until: null, unlimited: true, daysLeft: null };
    const endDay = valid ? valid.until : isoDay((s.trialStart ?? t) + TRIAL_DAYS * DAY);
    // A key is good to the end of its last day.
    const daysLeft = Math.ceil((new Date(`${endDay}T23:59:59`).getTime() - t) / DAY);
    const ended = daysLeft <= 0;
    return {
      state: valid ? (ended ? 'ended' : 'active') : (ended ? 'trial-over' : 'trial'),
      canWrite: !ended,
      remind: !ended && daysLeft <= REMIND_DAYS,
      church: name, plan: valid?.plan ?? 'trial', until: endDay, daysLeft: Math.max(0, daysLeft),
      ...(s.key && !valid && { badKey: lic ? mismatch(lic) : 'The saved key is not valid.' }),
    };
  }

  // Check a key and keep it. Throws with a plain message when it cannot be used.
  function activate(key) {
    const lic = readKey(key, publicKeyPem);
    if (!lic) throw new Error('That licence key is not valid. Check that it was copied completely, with nothing missing.');
    const why = mismatch(lic);
    if (why) throw new Error(why);
    const t = today();
    if (!lic.unlimited && new Date(`${lic.until}T23:59:59`).getTime() <= t) throw new Error(`That key ended on ${lic.until}. Ask Joey Studios for a new one.`);
    write({ ...read(), key: lic.key, activatedAt: t });
    return status();
  }

  return { status, activate, canWrite: () => status().canWrite };
}
