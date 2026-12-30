import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

async function setup(t) {
  const server = createApp(openDb(), { secret: 't' });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  };
  const owner = (await call('POST', '/auth/register-church', { churchName: 'Grace', name: 'Pastor', email: 'p@x.org', password: 'password1' })).body;
  const mk = async (name, email, role) => { const r = await call('POST', '/users', { name, email, password: 'password1', role }, owner.token); assert.equal(r.status, 200); return r.body.id; };
  const login = async (email, password = 'password1') => call('POST', '/auth/login', { email, password });
  return { call, owner, mk, login };
}

test('staff edit: name and email can change; the new email is the login; duplicates refused', async (t) => {
  const { call, owner, mk, login } = await setup(t);
  const esi = await mk('Esi', 'esi@x.org', 'secretary');
  await mk('Kofi', 'kofi@x.org', 'treasurer');
  let r = await call('POST', '/users/update', { id: esi, name: 'Esi Mensah', email: 'ESI.MENSAH@x.org' }, owner.token);
  assert.equal(r.status, 200);
  const staff = (await call('GET', '/users', null, owner.token)).body;
  const e = staff.find((s) => s.id === esi);
  assert.equal(e.name, 'Esi Mensah'); assert.equal(e.email, 'esi.mensah@x.org'); assert.equal(e.role, 'secretary'); assert.equal(e.active, 1);
  assert.equal((await login('esi.mensah@x.org')).status, 200);
  assert.equal((await login('esi@x.org')).status, 401);
  r = await call('POST', '/users/update', { id: esi, email: 'kofi@x.org' }, owner.token);
  assert.equal(r.status, 409);
  r = await call('POST', '/users/update', { id: esi, name: '  ' }, owner.token);
  assert.equal(r.status, 400);
  // switching off keeps the account but stops sign-in; leaving `active` out keeps it as it is
  await call('POST', '/users/update', { id: esi, active: false }, owner.token);
  assert.equal((await login('esi.mensah@x.org')).status, 401);
  await call('POST', '/users/update', { id: esi, name: 'Esi M.' }, owner.token);
  assert.equal((await call('GET', '/users', null, owner.token)).body.find((s) => s.id === esi).active, 0, 'an edit without "active" must not switch the account back on');
});

test('staff delete: removes the login; never the super admin or yourself; only owner/admin', async (t) => {
  const { call, owner, mk, login } = await setup(t);
  const esi = await mk('Esi', 'esi@x.org', 'secretary');
  const ama = await mk('Ama', 'ama@x.org', 'admin');
  const amaTok = (await login('ama@x.org')).body.token;
  const esiTok = (await login('esi@x.org')).body.token;
  assert.equal((await call('POST', '/users/delete', { id: ama }, esiTok)).status, 403, 'a secretary cannot delete logins');
  assert.equal((await call('POST', '/users/delete', { id: owner.user.id }, amaTok)).status, 403, 'nobody deletes the super admin');
  assert.equal((await call('POST', '/users/delete', { id: ama }, amaTok)).status, 400, 'nobody deletes their own login');
  assert.equal((await call('POST', '/users/update', { id: ama, role: 'secretary' }, amaTok)).status, 400, 'nobody changes their own role');
  assert.equal((await call('POST', '/users/delete', { id: esi }, amaTok)).status, 200);
  assert.equal((await login('esi@x.org')).status, 401);
  assert.equal((await call('GET', '/me', null, esiTok)).status, 401, 'a deleted login is signed out straight away');
  assert.ok(!(await call('GET', '/users', null, owner.token)).body.some((s) => s.id === esi));
  // the email can be used again for a new login
  assert.equal((await call('POST', '/users', { name: 'Esi', email: 'esi@x.org', password: 'password1', role: 'secretary' }, owner.token)).status, 200);
});
