// In-browser backend (localStorage). Zero setup, so the app works the moment
// it is deployed, but data lives only in this browser: friends on other
// devices can't see it. Good for trying the app out; switch to Supabase or the
// self-hosted server for real use. Same procedure names and error codes as the
// SQL backends, so it doubles as a reference implementation in tests.
import { ApiError } from '../errors.js';
import { compressImage, blobToDataUrl } from '../image.js';
import { deleteOn, isExpired } from '../retention.js';

const KEY = 'wishlist:localdb:v1';

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
function token(len) {
  const b = new Uint8Array(Math.ceil(len / 2));
  crypto.getRandomValues(b);
  return hex(b).slice(0, len);
}
const now = () => new Date().toISOString();
const nz = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const req = (v, field) => { const s = nz(v); if (!s) throw new ApiError(`${field}_required`); return s; };

export function createLocalBackend({ storage = globalThis.localStorage } = {}) {
  const load = () => {
    let db;
    try { db = JSON.parse(storage.getItem(KEY)) || { lists: {} }; } catch { db = { lists: {} }; }
    // Automatic deletion: drop lists past their delete_on day.
    let purged = false;
    for (const [id, l] of Object.entries(db.lists)) {
      if (!l.delete_on) { l.delete_on = deleteOn({ createdAt: l.created_at, eventDate: l.event_date }); purged = true; }
      if (isExpired(l.delete_on)) { delete db.lists[id]; purged = true; }
    }
    if (purged) { try { storage.setItem(KEY, JSON.stringify(db)); } catch { /* keep going read-only */ } }
    return db;
  };
  const save = (db) => {
    try { storage.setItem(KEY, JSON.stringify(db)); } catch { throw new ApiError('storage_full'); }
  };
  const admin = (db, id, key) => {
    const l = db.lists[id];
    if (!l || l.admin_key !== key) throw new ApiError('forbidden');
    return l;
  };
  const shared = (db, shareId) => {
    const l = Object.values(db.lists).find((x) => x.share_id === shareId);
    if (!l) throw new ApiError('not_found');
    return l;
  };
  const item = (l, id) => {
    const it = l.items.find((x) => x.id === id);
    if (!it) throw new ApiError('not_found');
    return it;
  };
  const pubItem = (i) => ({
    id: i.id, position: i.position, name: i.name, url: i.url, image: i.image, notes: i.notes,
    claimed: !!i.claimed_at, claimed_at: i.claimed_at || null,
    comments: i.comments.map((c) => ({ ...c })),
  });
  const doc = (l, isAdmin) => {
    const list = {
      share_id: l.share_id, title: l.title, occasion: l.occasion, event_date: l.event_date,
      owner_name: l.owner_name, description: l.description, updated_at: l.updated_at,
      delete_on: l.delete_on,
    };
    if (isAdmin) { list.id = l.id; list.created_at = l.created_at; }
    return { list, items: [...l.items].sort((a, b) => a.position - b.position).map(pubItem) };
  };
  const fields = (a) => ({
    title: req(a.title, 'title'), occasion: nz(a.occasion) || 'other', event_date: nz(a.event_date),
    owner_name: nz(a.owner_name), description: nz(a.description),
  });
  const checkUrl = (u) => { const s = nz(u); if (s && !/^https?:\/\//i.test(s)) throw new ApiError('bad_url'); return s; };

  const procs = {
    create_list(a) {
      const db = load();
      const id = crypto.randomUUID(), key = token(48), share = token(16), t = now();
      const f = fields(a);
      db.lists[id] = { id, share_id: share, admin_key: key, ...f, items: [], created_at: t, updated_at: t,
        delete_on: deleteOn({ createdAt: t, eventDate: f.event_date }) };
      save(db);
      return { list_id: id, share_id: share, admin_key: key };
    },
    get_admin_list(a) { return doc(admin(load(), a.list_id, a.admin_key), true); },
    update_list(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      const f = fields(a);
      Object.assign(l, f, { updated_at: now(), delete_on: deleteOn({ createdAt: l.created_at, eventDate: f.event_date }) }); save(db);
      return doc(l, true);
    },
    delete_list(a) {
      const db = load(); admin(db, a.list_id, a.admin_key);
      delete db.lists[a.list_id]; save(db);
      return { ok: true };
    },
    save_item(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      const f = { name: req(a.name, 'name'), url: checkUrl(a.url), image: nz(a.image), notes: nz(a.notes) };
      let it;
      if (!a.item_id) {
        if (l.items.length >= 500) throw new ApiError('too_many_items');
        it = { id: crypto.randomUUID(), position: l.items.reduce((m, x) => Math.max(m, x.position + 1), 0),
               ...f, claimed_at: null, claim_token: null, comments: [], created_at: now() };
        l.items.push(it);
      } else {
        it = item(l, a.item_id); Object.assign(it, f);
      }
      l.updated_at = now(); save(db);
      return { ...pubItem(it), comments: [] };
    },
    delete_item(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      item(l, a.item_id);
      l.items = l.items.filter((x) => x.id !== a.item_id); l.updated_at = now(); save(db);
      return { ok: true };
    },
    reorder_items(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      (a.item_ids || []).forEach((id, i) => { const it = l.items.find((x) => x.id === id); if (it) it.position = i; });
      l.updated_at = now(); save(db);
      return { ok: true };
    },
    reply_comment(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      const it = item(l, a.item_id);
      const c = { id: crypto.randomUUID(), body: req(a.body, 'body'), is_owner: true, created_at: now() };
      it.comments.push(c); save(db);
      return { ...c };
    },
    delete_comment(a) {
      const db = load(); const l = admin(db, a.list_id, a.admin_key);
      const it = l.items.find((x) => x.comments.some((c) => c.id === a.comment_id));
      if (!it) throw new ApiError('not_found');
      it.comments = it.comments.filter((c) => c.id !== a.comment_id); save(db);
      return { ok: true };
    },
    get_shared_list(a) { return doc(shared(load(), a.share_id), false); },
    claim_item(a) {
      const db = load(); const it = item(shared(db, a.share_id), a.item_id);
      if (typeof a.claim_token !== 'string' || a.claim_token.length < 16) throw new ApiError('bad_request');
      if (it.claimed_at) throw new ApiError('already_claimed');
      it.claimed_at = now(); it.claim_token = a.claim_token; save(db);
      return { ok: true };
    },
    unclaim_item(a) {
      const db = load(); const it = item(shared(db, a.share_id), a.item_id);
      if (!it.claimed_at || it.claim_token !== a.claim_token) throw new ApiError('not_your_claim');
      it.claimed_at = null; it.claim_token = null; save(db);
      return { ok: true };
    },
    add_comment(a) {
      const db = load(); const it = item(shared(db, a.share_id), a.item_id);
      if (it.comments.length >= 200) throw new ApiError('too_many_comments');
      const c = { id: crypto.randomUUID(), body: req(a.body, 'body'), is_owner: false, created_at: now() };
      it.comments.push(c); save(db);
      return { ...c };
    },
  };

  return {
    id: 'local',
    label: 'This browser only (demo)',
    shared: false,
    async call(fn, args = {}) {
      if (!Object.hasOwn(procs, fn)) throw new ApiError('unknown_function');
      return structuredClone(procs[fn](args));
    },
    async uploadImage(_ctx, file) {
      return blobToDataUrl(await compressImage(file, { maxDim: 800, maxBytes: 200_000 }));
    },
    resolveImage: (src) => src,
  };
}
