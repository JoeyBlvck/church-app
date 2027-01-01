// Local stores. Same interface for the browser (IndexedDB) and tests (memory).
// Record shape: { collection, id, data, updatedAt, deleted, dirty, seq, rejected? }
// `seq` is the server-assigned version this device last saw for the record (0 = never
// synced / brand new). Pushes are optimistic-concurrency writes keyed on it, not on clocks.

export function memoryStore() {
  const recs = new Map(), meta = new Map();
  const k = (c, i) => `${c}/${i}`;
  return {
    async get(c, id) { return recs.get(k(c, id)); },
    async put(rec) { recs.set(k(rec.collection, rec.id), { ...rec }); },
    // A page of records from the server, kept unless the local copy has an edit waiting to be sent.
    async putPulled(list) { let n = 0; for (const r of list) { if (recs.get(k(r.collection, r.id))?.dirty) continue; recs.set(k(r.collection, r.id), { ...r }); n++; } return n; },
    async all(c) { return [...recs.values()].filter((r) => r.collection === c); },
    async dirty() { return [...recs.values()].filter((r) => r.dirty); },
    async dirtyCount() { return [...recs.values()].filter((r) => r.dirty).length; },
    async getMeta(key) { return meta.get(key); },
    async setMeta(key, v) { meta.set(key, v); },
    async deleteMeta(key) { meta.delete(key); },
    async clear() { recs.clear(); meta.clear(); },
    async wipeData() { recs.clear(); meta.delete('cursor'); meta.delete('lastSync'); },
    async everything() { return [...recs.values()]; },
  };
}

// Records with an edit waiting to be sent are found through the 'dirty' index, not by reading every
// record: with years of records (hundreds of thousands, over 100 MB) that read took seconds, and it
// ran on every screen and every save. An index only lists records whose key is a number or string,
// so a waiting record is stored with dirty: 1 and a sent one with dirty: false (left out of the
// index). Everywhere else `dirty` is only ever tested as true/false, so 1 works the same as true.
const norm = (rec) => ({ ...rec, dirty: rec.dirty ? 1 : false });

export function idbStore(name = 'church') {
  const open = new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 2);
    r.onupgradeneeded = (e) => {
      const db = r.result;
      if (e.oldVersion < 1) {
        const s = db.createObjectStore('records', { keyPath: ['collection', 'id'] });
        s.createIndex('collection', 'collection');
        db.createObjectStore('meta');
      }
      if (e.oldVersion < 2) {
        // Version 2: the 'dirty' index. Records already waiting (dirty: true) become dirty: 1 so the
        // index lists them; nothing waiting is lost in the upgrade.
        const s = r.transaction.objectStore('records');
        s.createIndex('dirty', 'dirty');
        if (e.oldVersion >= 1) {
          s.openCursor().onsuccess = (ev) => {
            const c = ev.target.result;
            if (!c) return;
            if (c.value.dirty === true) c.update({ ...c.value, dirty: 1 });
            c.continue();
          };
        }
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  // Each collection, once read, is kept in memory and updated by every write made through this
  // store, so moving between screens no longer reads (and copies) every record from disk each time:
  // with years of data that read was seconds per screen. `ver` guards a read that overlaps a write
  // to the same collection (the read might miss it): such a read is used once but not kept. Another
  // browser tab writing the same store (the hosted app open twice) tells this one to forget that
  // collection, so it is read fresh next time.
  const cache = new Map(), ver = new Map();
  const bump = (c) => ver.set(c, (ver.get(c) ?? 0) + 1);
  const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`store:${name}`) : null;
  const wrote = (recs) => {
    const cols = new Set();
    for (const r of recs) { cols.add(r.collection); bump(r.collection); cache.get(r.collection)?.set(r.id, r); }
    chan?.postMessage([...cols]);
  };
  const forgetAll = () => { for (const c of cache.keys()) bump(c); cache.clear(); chan?.postMessage(null); };
  if (chan) chan.onmessage = (e) => { if (e.data == null) { for (const c of cache.keys()) bump(c); cache.clear(); return; } for (const c of e.data) { cache.delete(c); bump(c); } };
  const run = async (store, mode, fn) => {
    const db = await open;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  return {
    get: (c, id) => cache.has(c) ? Promise.resolve(cache.get(c).get(id)) : run('records', 'readonly', (s) => s.get([c, id])),
    put: async (rec) => { const r = norm(rec); await run('records', 'readwrite', (s) => s.put(r)); wrote([r]); },
    // A whole page of records from the server in ONE transaction (not one per record: with years of
    // records a first download was hundreds of thousands of transactions, minutes on a slow laptop).
    // A record whose local copy has an edit waiting to be sent is left alone, as before.
    putPulled: async (list) => {
      const db = await open;
      return new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite'), s = tx.objectStore('records');
        const kept = [];
        for (const r of list) { const g = s.get([r.collection, r.id]); g.onsuccess = () => { if (g.result?.dirty) return; const x = norm(r); s.put(x); kept.push(x); }; }
        tx.oncomplete = () => { wrote(kept); resolve(kept.length); };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },
    all: async (c) => {
      if (cache.has(c)) return [...cache.get(c).values()];
      const v = ver.get(c) ?? 0;
      const list = await run('records', 'readonly', (s) => s.index('collection').getAll(c));
      if ((ver.get(c) ?? 0) === v) cache.set(c, new Map(list.map((r) => [r.id, r])));
      return list;
    },
    dirty: () => run('records', 'readonly', (s) => s.index('dirty').getAll()),
    dirtyCount: () => run('records', 'readonly', (s) => s.index('dirty').count()),
    getMeta: (k) => run('meta', 'readonly', (s) => s.get(k)),
    setMeta: (k, v) => run('meta', 'readwrite', (s) => s.put(v, k)),
    deleteMeta: (k) => run('meta', 'readwrite', (s) => s.delete(k)),
    wipeData: async () => { forgetAll(); await run('records', 'readwrite', (s) => s.clear()); forgetAll(); await run('meta', 'readwrite', (s) => { s.delete('cursor'); s.delete('lastSync'); }); },
    everything: () => run('records', 'readonly', (s) => s.getAll()),
    clear: async () => { forgetAll(); await run('records', 'readwrite', (s) => s.clear()); forgetAll(); await run('meta', 'readwrite', (s) => s.clear()); },
  };
}
