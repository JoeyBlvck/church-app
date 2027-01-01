#!/usr/bin/env node
// The ChurchFlow licence key generator -- for Joey Studios only.
//
//   node churchflow-keygen.mjs      asks for the church, its super admin's email, the last day and the plan
//   node churchflow-keygen.mjs "Love Assemblies of God" joel@love.org 2027-12-31 pilot
//
// The church name and the super admin's email must be exactly as they are in the church's app (the
// email the super admin signs in with, chosen when the app was set up): the key only works there.
//   node churchflow-keygen.mjs init                     once: makes the key pair (see below)
//
// The private key lives in ~/ChurchFlow Keys/churchflow-private-key.pem and must never be shared, put in
// the app's code, or lost: every key the app accepts is signed with it. Keep a copy somewhere safe (a USB
// stick in a drawer, a private cloud folder). The public key is built into the app
// (server/src/license.js); `init` writes it there when run from the app's folder.
//
// Each key made is added to ~/ChurchFlow Keys/issued-keys.csv, saved as a text file to send on WhatsApp,
// and (on a Mac) copied to the clipboard.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME_DIR = path.join(os.homedir(), 'ChurchFlow Keys');
const PRIVATE = path.join(HOME_DIR, 'churchflow-private-key.pem');
const PUBLIC = path.join(HOME_DIR, 'churchflow-public-key.pem');
const LOG = path.join(HOME_DIR, 'issued-keys.csv');
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function init() {
  if (fs.existsSync(PRIVATE)) { console.log(`A key pair already exists in ${HOME_DIR}. Not making a new one (that would stop every key already given out).`); return writePublicIntoApp(fs.readFileSync(PUBLIC, 'utf8')); }
  fs.mkdirSync(HOME_DIR, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(PRIVATE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(PUBLIC, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`Made the key pair in ${HOME_DIR}.\nKEEP churchflow-private-key.pem SAFE AND PRIVATE, and keep a backup copy of it.`);
  writePublicIntoApp(fs.readFileSync(PUBLIC, 'utf8'));
}

function writePublicIntoApp(pem) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, '..', 'server', 'src', 'license.js');
  if (!fs.existsSync(file)) return console.log('(Run init from the app\'s tools folder to write the public key into the app.)');
  const src = fs.readFileSync(file, 'utf8');
  const next = src.replace(/export const PUBLIC_KEY_PEM = `[^`]*`;/, `export const PUBLIC_KEY_PEM = \`${pem.trim()}\`;`);
  fs.writeFileSync(file, next);
  console.log(`Wrote the public key into ${file}.`);
}

function makeKey(church, email, until, plan) {
  if (!fs.existsSync(PRIVATE)) throw new Error(`No private key in ${HOME_DIR}. Run: node churchflow-keygen.mjs init`);
  if (!church?.trim()) throw new Error('Type the church\'s name exactly as it is in the app (Settings shows it).');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email ?? '')) throw new Error('Type the email the church\'s super admin signs in with, like pastor@church.org.');
  // "never" (or "unlimited") makes a key with no last day.
  if (/^(never|unlimited)$/i.test(String(until ?? '').trim())) until = 'never';
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(until ?? '') || Number.isNaN(Date.parse(until))) throw new Error('The last day must be written like 2027-12-31, or "never" for an unlimited key.');
  const p = plan === 'full' ? 'full' : 'pilot';
  const issued = new Date().toISOString().slice(0, 10);
  const payload = { v: 1, c: church.trim(), e: email.trim().toLowerCase(), p, u: until, i: issued, n: b64url(crypto.randomBytes(4)) };
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(fs.readFileSync(PRIVATE, 'utf8')));
  const key = `CF1.${body}.${b64url(sig)}`;
  // keep a record, and a file to send
  if (!fs.existsSync(LOG)) fs.writeFileSync(LOG, 'issued,church,super admin email,plan,valid until,key\n');
  fs.appendFileSync(LOG, `${issued},"${church.trim().replace(/"/g, '""')}",${email.trim().toLowerCase()},${p},${until},${key}\n`);
  const keysDir = path.join(HOME_DIR, 'keys'); fs.mkdirSync(keysDir, { recursive: true });
  const txt = path.join(keysDir, `${church.trim().replace(/[^\w -]+/g, '').replace(/\s+/g, ' ')} - ${until === 'never' ? `${p} unlimited` : `${p} until ${until}`}.txt`);
  fs.writeFileSync(txt, `The ChurchFlow licence key for ${church.trim()} (super admin: ${email.trim().toLowerCase()})\n${p === 'full' ? 'Full licence' : 'Pilot licence'}, ${until === 'never' ? 'unlimited (no end date)' : `valid until ${until}`}\n\nIn The ChurchFlow: Settings > Church > Licence > paste the key > Save key.\n\n${key}\n\nJoey Studios · 0547580808\n`);
  try { if (process.platform === 'darwin') execSync('pbcopy', { input: key }); } catch { /* no clipboard: fine */ }
  return { key, txt };
}

const args = process.argv.slice(2);
try {
  if (args[0] === 'init') init();
  else {
    let [church, email, until, plan] = args;
    if (!church) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const nextYear = new Date(); nextYear.setFullYear(nextYear.getFullYear() + 1); nextYear.setDate(nextYear.getDate() - 1);
      church = await rl.question('Church name (exactly as in the app): ');
      email = (await rl.question('Super admin\'s email (the one they sign in with): ')).trim();
      until = (await rl.question(`Last day it works (or "never" for unlimited) [${nextYear.toISOString().slice(0, 10)}]: `)).trim() || nextYear.toISOString().slice(0, 10);
      plan = (await rl.question('Plan, pilot or full [pilot]: ')).trim().toLowerCase() || 'pilot';
      rl.close();
    }
    const { key, txt } = makeKey(church, email, until, plan);
    console.log(`\nLicence key for ${church.trim()}, super admin ${email.trim().toLowerCase()} (${plan === 'full' ? 'full' : 'pilot'}, ${/^(never|unlimited)$/i.test(until) ? 'unlimited' : `until ${until}`}):\n\n${key}\n`);
    console.log(`Saved to: ${txt}${process.platform === 'darwin' ? '\nAlso copied: paste it into WhatsApp.' : ''}`);
  }
} catch (e) { console.error(`\n${e.message}`); process.exit(1); }
