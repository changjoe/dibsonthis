// One behavioural contract, run against every storage backend:
//   local    - the in-browser backend (with an in-memory localStorage)
//   server   - the self-hosted Node/SQLite server, over HTTP, via the real browser RPC client
//   postgres - supabase/schema.sql in a real Postgres, if PG_TEST_DSN is set
//              (called through psql, mimicking PostgREST's named-argument RPC)
//
//   node --test test/
//   PG_TEST_DSN="host=/tmp/pg port=5544 user=postgres" node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApi } from '../web/js/api.js';
import { createLocalBackend } from '../web/js/backends/local.js';
import { createServerBackend } from '../web/js/backends/rpc.js';
import { createServer } from '../server/server.js';
import { openDb } from '../server/procedures.js';
import { deleteOn, addDays, utcToday } from '../web/js/retention.js';

class MemStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
}

// psql-backed stand-in for PostgREST: call fn with p_-prefixed named args.
function pgBackend(dsn) {
  const lit = (v) => {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return `array[${v.map(lit).join(',')}]::uuid[]`;
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  return {
    id: 'pg', shared: true,
    async call(fn, args = {}) {
      const params = Object.entries(args).map(([k, v]) => `p_${k} => ${lit(v)}`).join(', ');
      try {
        const out = execFileSync('psql', [dsn, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c',
          `set role anon; select public.${fn}(${params})::text`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return JSON.parse(out.trim().split("\n").pop());
      } catch (e) {
        const m = /ERROR:\s+(.*)/.exec(String(e.stderr || ''));
        const err = new Error(m ? m[1].trim() : 'psql_failed'); err.code = err.message; throw err;
      }
    },
    uploadImage: async () => null, resolveImage: (s) => s,
  };
}

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function contract(t, api, { expire } = {}) {
  const rejects = async (p, code) => assert.rejects(p, (e) => { assert.equal(e.code || e.message, code); return true; });

  const created = await api.createList({ title: '  Joe’s 40th ', occasion: 'birthday', event_date: '2027-03-01', owner_name: 'Joe' });
  assert.match(created.admin_key, /^[0-9a-f]{48}$/);
  assert.match(created.share_id, /^[0-9a-f]{16}$/);
  const ctx = { listId: created.list_id, adminKey: created.admin_key };
  const bad = { listId: created.list_id, adminKey: 'nope' };

  await rejects(api.createList({ title: '   ' }), 'title_required');
  await rejects(api.getAdminList(bad), 'forbidden');

  let doc = await api.getAdminList(ctx);
  assert.equal(doc.list.title, 'Joe’s 40th');
  assert.equal(doc.list.event_date, '2027-03-01');
  assert.equal(doc.list.id, created.list_id);
  assert.deepEqual(doc.items, []);
  // Automatic deletion: a month after the list's date.
  assert.equal(doc.list.delete_on, '2027-04-01');
  assert.ok(doc.list.created_at);

  const a = await api.saveItem(ctx, { name: 'Headphones', url: 'https://example.com/hp', image: PNG_1PX, notes: 'Black' });
  const b = await api.saveItem(ctx, { name: 'Socks', notes: 'Size L' });
  const c = await api.saveItem(ctx, { name: 'Book' });
  assert.equal(a.claimed, false);
  await rejects(api.saveItem(ctx, { name: '' }), 'name_required');
  // Non-http(s) links are refused (pg reports it as a CHECK violation).
  await assert.rejects(api.saveItem(ctx, { name: 'x', url: 'javascript:alert(1)' }));
  await assert.rejects(api.saveItem(bad, { name: 'x' }));

  await api.saveItem(ctx, { id: b.id, name: 'Wool socks', notes: 'Size L' });
  await api.reorderItems(ctx, [c.id, a.id, b.id]);
  doc = await api.getAdminList(ctx);
  assert.deepEqual(doc.items.map((i) => i.name), ['Book', 'Headphones', 'Wool socks']);
  assert.equal(doc.items[1].image, PNG_1PX);

  // Friends see the list without the admin id.
  let pub = await api.getSharedList(created.share_id);
  assert.equal(pub.list.title, 'Joe’s 40th');
  assert.equal(pub.list.id, undefined);
  assert.equal(pub.items.length, 3);
  await rejects(api.getSharedList('0000000000000000'), 'not_found');
  assert.equal(pub.list.delete_on, '2027-04-01', 'friends see when the list goes away');
  assert.equal(pub.list.created_at, undefined);

  // Claiming is exclusive and only the claimer can undo it.
  const tok1 = 'a'.repeat(32), tok2 = 'b'.repeat(32);
  await api.claimItem(created.share_id, a.id, tok1);
  await rejects(api.claimItem(created.share_id, a.id, tok2), 'already_claimed');
  await rejects(api.unclaimItem(created.share_id, a.id, tok2), 'not_your_claim');
  pub = await api.getSharedList(created.share_id);
  assert.equal(pub.items.find((i) => i.id === a.id).claimed, true);
  assert.ok(!JSON.stringify(pub).includes(tok1), 'claim token must never be returned');
  await api.unclaimItem(created.share_id, a.id, tok1);
  pub = await api.getSharedList(created.share_id);
  assert.equal(pub.items.find((i) => i.id === a.id).claimed, false);
  await api.claimItem(created.share_id, a.id, tok2);

  // Concurrent claims: exactly one wins.
  const race = await Promise.allSettled([1, 2, 3, 4].map((n) => api.claimItem(created.share_id, c.id, String(n).repeat(20))));
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);

  // Anonymous questions + owner replies + moderation.
  const q1 = await api.addComment(created.share_id, b.id, 'Which colour?');
  assert.equal(q1.is_owner, false);
  await rejects(api.addComment(created.share_id, b.id, '  '), 'body_required');
  const r1 = await api.replyComment(ctx, b.id, 'Grey please');
  assert.equal(r1.is_owner, true);
  await rejects(api.replyComment(bad, b.id, 'x'), 'forbidden');
  pub = await api.getSharedList(created.share_id);
  assert.deepEqual(pub.items.find((i) => i.id === b.id).comments.map((x) => [x.body, x.is_owner]),
    [['Which colour?', false], ['Grey please', true]]);
  await api.deleteComment(ctx, q1.id);
  doc = await api.getAdminList(ctx);
  assert.equal(doc.items.find((i) => i.id === b.id).comments.length, 1);
  assert.equal(doc.items.find((i) => i.id === a.id).claimed, true);

  // List edits and deletes.
  doc = await api.updateList(ctx, { title: 'Xmas 2027', occasion: 'christmas', event_date: null });
  assert.equal(doc.list.title, 'Xmas 2027');
  assert.equal(doc.list.event_date, null);
  // No date: 3 months after creation (from the original creation time).
  assert.equal(doc.list.delete_on, deleteOn({ createdAt: doc.list.created_at, eventDate: null }));
  // A past date can't make the list disappear at once: never sooner than tomorrow.
  doc = await api.updateList(ctx, { title: 'Xmas 2027', occasion: 'christmas', event_date: '2020-01-01' });
  assert.equal(doc.list.delete_on, addDays(utcToday(), 1));
  doc = await api.updateList(ctx, { title: 'Xmas 2027', occasion: 'christmas', event_date: null });
  await api.deleteItem(ctx, c.id);
  assert.equal((await api.getAdminList(ctx)).items.length, 2);
  await api.deleteList(ctx);
  await rejects(api.getSharedList(created.share_id), 'not_found');

  // An expired list stops opening for friends and the creator.
  if (expire) {
    const old = await api.createList({ title: 'Old list' });
    const oldCtx = { listId: old.list_id, adminKey: old.admin_key };
    await api.getSharedList(old.share_id);
    await expire(old.list_id);
    await rejects(api.getSharedList(old.share_id), 'not_found');
    await assert.rejects(api.getAdminList(oldCtx), (e) => ['not_found', 'forbidden'].includes(e.code || e.message));
    await assert.rejects(api.claimItem(old.share_id, '00000000-0000-0000-0000-000000000000', 'x'.repeat(20)));
  }
}

test('local backend', async (t) => {
  const storage = new MemStorage();
  await contract(t, createApi(createLocalBackend({ storage })), {
    expire: async (id) => {
      const db = JSON.parse(storage.getItem('wishlist:localdb:v1'));
      db.lists[id].delete_on = utcToday();
      storage.setItem('wishlist:localdb:v1', JSON.stringify(db));
    },
  });
});

test('self-hosted server backend (HTTP)', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-'));
  const server = createServer({ dataDir, rateLimitPerMin: 1000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((r) => server.close(r)));
  const api = createApi(createServerBackend({ serverUrl: base }));
  const side = openDb(path.join(dataDir, 'wishlist.db'));
  t.after(() => side.close());
  await contract(t, api, {
    expire: async (id) => { side.prepare('update lists set delete_on = ? where id = ?').run(utcToday(), id); },
  });
  // The purge removes expired lists (and their uploads) for good.
  assert.ok(server.purgeExpired() >= 1);
  assert.equal(side.prepare('select count(*) n from lists where delete_on <= ?').get(utcToday()).n, 0);

  // Server-only bits: upload endpoint, config.js, static files, path traversal, rate limiting.
  const l = await api.createList({ title: 'Uploads' });
  const png = Buffer.from(PNG_1PX.split(',')[1], 'base64');
  let res = await fetch(`${base}/api/upload`, { method: 'POST', body: png,
    headers: { 'Content-Type': 'image/png', 'X-List-Id': l.list_id, 'X-Admin-Key': 'wrong' } });
  assert.equal(res.status, 403);
  res = await fetch(`${base}/api/upload`, { method: 'POST', body: Buffer.from('<svg onload=alert(1)>'),
    headers: { 'X-List-Id': l.list_id, 'X-Admin-Key': l.admin_key } });
  assert.equal(res.status, 400);
  res = await fetch(`${base}/api/upload`, { method: 'POST', body: png,
    headers: { 'X-List-Id': l.list_id, 'X-Admin-Key': l.admin_key } });
  const { url } = await res.json();
  assert.match(url, /^\/uploads\/[0-9a-f-]{36}\.png$/);
  const ctx = { listId: l.list_id, adminKey: l.admin_key };
  const it = await api.saveItem(ctx, { name: 'Pic', image: url });
  assert.equal((await fetch(base + url)).status, 200);
  await api.deleteItem(ctx, it.id);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await fetch(base + url)).status, 404, 'upload is removed with its item');

  assert.match(await (await fetch(`${base}/config.js`)).text(), /backend: "server"/);
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/..%2fserver/server.js`)).status, 403);
  assert.equal((await fetch(`${base}/api/rpc/_assertAdmin`, { method: 'POST', body: '{}' })).status, 404);
});

test('server rate-limits anonymous writes', async (t) => {
  const server = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wl-')), rateLimitPerMin: 3 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const api = createApi(createServerBackend({ serverUrl: `http://127.0.0.1:${server.address().port}` }));
  for (let i = 0; i < 3; i++) await api.createList({ title: `L${i}` });
  await assert.rejects(api.createList({ title: 'L4' }), (e) => e.code === 'rate_limited');
});

test('postgres / supabase schema', { skip: !process.env.PG_TEST_DSN && 'set PG_TEST_DSN to run' }, async (t) => {
  const dsn = process.env.PG_TEST_DSN;
  // The public API role must not be able to touch tables directly.
  assert.throws(() => execFileSync('psql', [dsn, '-X', '-v', 'ON_ERROR_STOP=1', '-c', 'set role anon; select * from public.lists'],
    { stdio: 'pipe' }), /permission denied/);
  assert.throws(() => execFileSync('psql', [dsn, '-X', '-v', 'ON_ERROR_STOP=1', '-c', "set role anon; select public._wl_admin(gen_random_uuid(), 'x')"],
    { stdio: 'pipe' }), /permission denied/);
  const su = (sql) => execFileSync('psql', [dsn, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8' }).trim();
  await contract(t, createApi(pgBackend(dsn)), {
    expire: async (id) => { su(`update public.lists set delete_on = public._wl_today() where id = '${id}'`); },
  });
  assert.throws(() => execFileSync('psql', [dsn, '-X', '-v', 'ON_ERROR_STOP=1', '-c', 'set role anon; select public._wl_purge_expired()'],
    { stdio: 'pipe' }), /permission denied/);
  assert.ok(Number(su('select public._wl_purge_expired()')) >= 1);
  assert.equal(su('select count(*) from public.lists where delete_on <= public._wl_today()'), '0');
});

test('postgres export -> self-hosted import keeps links and claims working',
  { skip: !process.env.PG_TEST_DSN && 'set PG_TEST_DSN to run' }, async (t) => {
    const dsn = process.env.PG_TEST_DSN;
    const pg = createApi(pgBackend(dsn));
    const l = await pg.createList({ title: 'Move me', occasion: 'christmas', event_date: '2027-12-25', owner_name: 'Joe' });
    const ctx = { listId: l.list_id, adminKey: l.admin_key };
    const it = await pg.saveItem(ctx, { name: 'Scarf', image: PNG_1PX, url: 'https://example.com/s' });
    await pg.claimItem(l.share_id, it.id, 'z'.repeat(32));
    await pg.addComment(l.share_id, it.id, 'Colour?');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-mig-'));
    const exportFile = path.join(dir, 'export.json');
    fs.writeFileSync(exportFile, execFileSync('psql', [dsn, '-X', '-At', '-f', 'supabase/export.sql'], { encoding: 'utf8' }));
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/import.js', exportFile],
      { env: { ...process.env, DATA_DIR: path.join(dir, 'data') } });

    const server = createServer({ dataDir: path.join(dir, 'data') });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => server.close(r)));
    const api = createApi(createServerBackend({ serverUrl: `http://127.0.0.1:${server.address().port}` }));
    const doc = await api.getAdminList(ctx); // same manage link
    assert.equal(doc.list.title, 'Move me');
    assert.equal(doc.list.event_date, '2027-12-25');
    assert.equal(doc.list.delete_on, '2028-01-25');
    assert.equal(doc.items[0].image, PNG_1PX);
    assert.equal(doc.items[0].claimed, true);
    assert.equal(doc.items[0].comments[0].body, 'Colour?');
    await api.unclaimItem(l.share_id, it.id, 'z'.repeat(32)); // same claim token
    await pg.deleteList(ctx);
  });
