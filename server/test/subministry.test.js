import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

async function setup() {
  const server = createApp(openDb(), { secret: 't' });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  return { server, call };
}
const ch = (collection, id, data) => ({ collection, id, data, updatedAt: 1, deleted: false });

test('a main ministry\'s leader also sees and works in its sub-ministries', async () => {
  const { server, call } = await setup();
  const o = (await call('POST', '/auth/register-church', { churchName: 'A', name: 'a', email: 'a@x.org', password: 'password1' })).body;
  await call('POST', '/sync/push', { changes: [
    ch('ministries', 'women', { name: "Women's Ministry" }), ch('ministries', 'joy', { name: 'Joy', parentId: 'women' }),
    ch('ministries', 'choir', { name: 'Choir' }),
    ch('members', 'm1', { name: 'Ama', ministryIds: ['women'] }), ch('members', 'm2', { name: 'Efua', ministryIds: ['joy'] }),
    ch('members', 'm3', { name: 'Esi', ministryIds: ['choir'] }),
  ] }, o.token);
  await call('POST', '/users', { name: 'L', email: 'l@x.org', password: 'password1', role: 'leader', ministryIds: ['women'] }, o.token);
  const l = (await call('POST', '/auth/login', { email: 'l@x.org', password: 'password1' })).body;
  assert.deepEqual(l.user.ministryIds.sort(), ['joy', 'women']);
  const page = (await call('GET', '/sync/pull?since=0', null, l.token)).body;
  assert.deepEqual(page.changes.map((c) => c.id).sort(), ['joy', 'm1', 'm2', 'women']);
  assert.equal(page.scope, 'leader:joy,women');
  // she can take a Joy register, but not a Choir one
  const w = (await call('POST', '/sync/push', { changes: [ch('attendance', 'a1', { service: 'Joy meeting', ministryId: 'joy', presentIds: ['m2'] }),
    ch('attendance', 'a2', { service: 'Choir meeting', ministryId: 'choir', presentIds: ['m3'] })] }, l.token)).body;
  assert.deepEqual(w.results.map((r) => r.status), ['ok', 'forbidden']);
  // a sub-ministry added later is hers straight away, and the changed scope tells the app to start over
  await call('POST', '/sync/push', { changes: [ch('ministries', 'ys2', { name: 'YS2', parentId: 'women' })] }, o.token);
  assert.equal((await call('GET', '/sync/pull?since=0', null, l.token)).body.scope, 'leader:joy,women,ys2');
  // the staff list still shows only the ministry picked for her login
  const staff = (await call('GET', '/users', null, o.token)).body;
  assert.deepEqual(staff.find((u) => u.email === 'l@x.org').ministry_ids, ['women']);
  server.close();
});
