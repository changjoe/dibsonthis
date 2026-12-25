// The old address's page (handoff/handoff.js) and the app's receiver, end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createStore } from '../web/js/store.js';
import { receiveHandoff } from '../web/js/handoff.js';

const BACKEND = 'supabase:example.supabase.co';
const L1 = '11111111-1111-1111-1111-111111111111', L2 = '22222222-2222-2222-2222-222222222222';
const ITEM = '33333333-3333-3333-3333-333333333333';
const list = (id, title) => ({ list_id: id, admin_key: 'ab12', share_id: 'cd34', title, occasion: 'birthday', delete_on: '2027-04-01' });

function memStorage() {
  const s = {};
  Object.defineProperties(s, {
    getItem: { value: (k) => (Object.hasOwn(s, k) ? s[k] : null) },
    setItem: { value: (k, v) => { s[k] = String(v); } },
  });
  return s;
}
const source = fs.readFileSync(new URL('../handoff/handoff.js', import.meta.url), 'utf8');
// down: how many times the new site fails to answer first.
async function openOldLink(localStorage, hash, down = 0) {
  const wait = { hidden: true };
  const to = await new Promise((resolve) => {
    vm.runInNewContext(source, {
      localStorage, TextEncoder, btoa, location: { hash, replace: resolve }, document: { getElementById: () => wait },
      setTimeout: (fn) => setImmediate(fn), fetch: async () => { if (down-- > 0) throw new TypeError('no certificate yet'); },
    });
  });
  return Object.assign(new URL(to), { waited: !wait.hidden });
}
const receive = (url, store) => receiveHandoff(url.hash.slice('#/move/'.length), store);

test('old links bring saved lists and dibs along, once', async () => {
  const oldSite = memStorage();
  globalThis.localStorage = oldSite;
  const old = createStore(BACKEND);
  old.rememberList(list(L1, 'Joe’s 40th 🎂'));
  old.rememberList(list(L2, 'Old copy'));
  old.setShowSpoilers(L1, true);
  old.saveClaim(ITEM, 'ef56');

  const url = await openOldLink(oldSite, '#/list/cd34');
  assert.equal(url.origin, 'https://dibsonthis.com');
  assert.ok(url.hash.startsWith('#/move/'));

  globalThis.localStorage = memStorage();
  const store = createStore(BACKEND);
  store.rememberList(list(L2, 'Newer copy'));
  assert.equal(receive(url, store), '#/list/cd34');
  assert.deepEqual(store.myLists().map((l) => l.title), ['Newer copy', 'Joe’s 40th 🎂']);
  assert.equal(store.showSpoilers(L1), true);
  assert.equal(store.claimToken(ITEM), 'ef56');

  // Forgotten lists and released dibs stay gone when an old link is opened again.
  store.forgetList(L1); store.dropClaim(ITEM);
  receive(url, store);
  assert.deepEqual(store.myLists().map((l) => l.list_id), [L2]);
  assert.equal(store.claimToken(ITEM), null);
});

test('a browser with nothing saved keeps the plain link', async () => {
  assert.equal((await openOldLink(memStorage(), '#/list/cd34')).href, 'https://dibsonthis.com/#/list/cd34');
  assert.equal((await openOldLink(memStorage(), '')).href, 'https://dibsonthis.com/');
});

test('the old page waits until the new site answers', async () => {
  assert.equal((await openOldLink(memStorage(), '#/list/cd34')).waited, false);
  const url = await openOldLink(memStorage(), '#/list/cd34', 2);
  assert.equal(url.waited, true);
  assert.equal(url.href, 'https://dibsonthis.com/#/list/cd34');
});

test('bad payloads are ignored', () => {
  globalThis.localStorage = memStorage();
  const store = createStore(BACKEND);
  const enc = (o) => btoa(JSON.stringify(o));
  for (const p of ['%%%', enc(null), enc([]), enc({ lists: [null, { list_id: 'x' }], claims: { x: 'y', [ITEM]: 5 }, to: 'https://evil.example' })]) {
    assert.equal(receiveHandoff(p, store), '#/');
  }
  assert.deepEqual(store.myLists(), []);
  assert.equal(store.claimToken(ITEM), null);
});
