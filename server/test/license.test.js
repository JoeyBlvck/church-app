import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createLicense, signKey, readKey } from '../src/license.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ type: 'spki', format: 'pem' }), priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
const key = (church, until, plan = 'pilot', email = 'j@x.org') => signKey({ v: 1, c: church, e: email, p: plan, u: until, i: '2027-01-01' }, priv);
const DAY = 86_400_000;

async function setup(nowRef) {
  const db = openDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lic-'));
  const license = createLicense({ db, dataDir, publicKeyPem: pub, now: () => nowRef.t });
  const server = createApp(db, { secret: 't', license, localEdition: true });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, token) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { server, call, license };
}
const push = (call, token) => call('POST', '/sync/push', { changes: [{ collection: 'members', id: `m${Math.random()}`, data: { name: 'A' }, updatedAt: 1 }] }, token);

test('keys: a made-up or edited key is refused; the real one reads back', () => {
  const k = key('Love Assemblies of God', '2027-12-31');
  assert.equal(readKey(k, pub).until, '2027-12-31');
  assert.equal(readKey(`${k.slice(0, -3)}abc`, pub), null);           // signature broken
  const [a, body, sig] = k.split('.');
  const edited = Buffer.from(JSON.stringify({ v: 1, c: 'Love Assemblies of God', p: 'pilot', u: '2099-12-31' })).toString('base64url');
  assert.equal(readKey(`${a}.${edited}.${sig}`, pub), null);          // date changed by hand
  assert.equal(readKey(k.replace(/(.{20})/g, '$1\n '), pub)?.church, 'Love Assemblies of God'); // pasted with line breaks
});

test('trial, then a key for this church, reminder, and read-only after it ends', async () => {
  const clock = { t: Date.parse('2027-01-01T10:00:00') };
  const { server, call } = await setup(clock);
  const o = (await call('POST', '/auth/register-church', { churchName: 'Love Assemblies of God', name: 'Joel', email: 'j@x.org', password: 'password1' })).body;
  let st = (await call('GET', '/license', null, o.token)).body;
  assert.equal(st.state, 'trial'); assert.equal(st.daysLeft, 31); assert.equal(st.canWrite, true);
  assert.equal((await push(call, o.token)).status, 200);
  clock.t += 35 * DAY;                                                 // trial over
  st = (await call('GET', '/license', null, o.token)).body;
  assert.equal(st.state, 'trial-over'); assert.equal(st.canWrite, false);
  assert.equal((await push(call, o.token)).status, 402);               // nothing new saved
  assert.equal((await call('GET', '/sync/pull?since=0', null, o.token)).status, 200); // still readable
  // wrong church, ended key, bad key
  assert.match((await call('POST', '/license/activate', { key: key('Bethel Chapel', '2027-12-31') }, o.token)).body.error, /different|not for/i);
  assert.equal((await call('POST', '/license/activate', { key: key('Love Assemblies of God', '2027-01-10') }, o.token)).status, 400);
  assert.equal((await call('POST', '/license/activate', { key: 'CF1.abc.def' }, o.token)).status, 400);
  // right church, but made for another super admin email
  assert.match((await call('POST', '/license/activate', { key: key('Love Assemblies of God', '2027-12-31', 'pilot', 'someone@else.org') }, o.token)).body.error, /super admin/);
  // a key without an email is not accepted
  assert.equal((await call('POST', '/license/activate', { key: signKey({ v: 1, c: 'Love Assemblies of God', p: 'pilot', u: '2027-12-31' }, priv) }, o.token)).status, 400);
  // the real key
  const ok = await call('POST', '/license/activate', { key: key('love assemblies of god', '2027-12-31', 'pilot', 'J@X.org') }, o.token);
  assert.equal(ok.status, 200); assert.equal(ok.body.state, 'active'); assert.equal(ok.body.until, '2027-12-31');
  assert.equal((await push(call, o.token)).status, 200);
  clock.t = Date.parse('2027-12-10T09:00:00');                         // 21 days to go: reminder
  st = (await call('GET', '/license', null, o.token)).body; assert.equal(st.remind, true); assert.equal(st.daysLeft, 22);
  clock.t = Date.parse('2028-01-01T08:00:00');                         // ended
  st = (await call('GET', '/license', null, o.token)).body; assert.equal(st.state, 'ended'); assert.equal((await push(call, o.token)).status, 402);
  clock.t = Date.parse('2027-06-01T08:00:00');                         // clock turned back: still ended
  assert.equal((await call('GET', '/license', null, o.token)).body.canWrite, false);
  // only the super admin / admin may enter a key
  await call('POST', '/users', { name: 'S', email: 's@x.org', password: 'password1', role: 'secretary' }, o.token);
  const sec = (await call('POST', '/auth/login', { email: 's@x.org', password: 'password1' })).body;
  assert.equal((await call('POST', '/license/activate', { key: key('Love Assemblies of God', '2028-12-31') }, sec.token)).status, 403);
  server.close();
});

test('an unlimited key ("never") does not end, even after a licence has run out', async () => {
  const clock = { t: Date.parse('2027-01-01T10:00:00') };
  const { server, call } = await setup(clock);
  const o = (await call('POST', '/auth/register-church', { churchName: 'Love Assemblies of God', name: 'Joel', email: 'j@x.org', password: 'password1' })).body;
  assert.equal(readKey(key('Love Assemblies of God', 'never', 'full'), pub).unlimited, true);
  assert.equal(readKey(key('Love Assemblies of God', 'forever'), pub), null);       // only "never" or a date
  clock.t += 40 * DAY;                                                             // trial over
  const ok = await call('POST', '/license/activate', { key: key('Love Assemblies of God', 'never', 'full') }, o.token);
  assert.equal(ok.status, 200); assert.equal(ok.body.state, 'active'); assert.equal(ok.body.unlimited, true); assert.equal(ok.body.until, null);
  clock.t = Date.parse('2060-01-01T10:00:00');
  const st = (await call('GET', '/license', null, o.token)).body;
  assert.equal(st.canWrite, true); assert.equal(st.remind, false);
  assert.equal((await push(call, o.token)).status, 200);
  server.close();
});
