// SQLite implementation of the wishlist RPC API.
// Mirrors supabase/schema.sql function-for-function, so the browser client
// talks to either backend through the same `call(fn, args)` contract.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deleteOn, utcToday } from '../web/js/retention.js';

export class ApiError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

const SCHEMA = `
pragma journal_mode = wal;
pragma foreign_keys = on;
create table if not exists lists (
  id text primary key, share_id text not null unique, admin_key_hash text not null,
  title text not null, occasion text not null default 'other', event_date text,
  owner_name text, description text,
  created_at text not null, updated_at text not null, delete_on text);
create table if not exists items (
  id text primary key, list_id text not null references lists(id) on delete cascade,
  position integer not null default 0, name text not null, url text, image text, notes text,
  claimed_at text, claim_token_hash text, created_at text not null, updated_at text not null);
create index if not exists items_list_idx on items(list_id, position);
create table if not exists comments (
  id text primary key, item_id text not null references items(id) on delete cascade,
  list_id text not null references lists(id) on delete cascade,
  body text not null, is_owner integer not null default 0, created_at text not null);
create index if not exists comments_item_idx on comments(item_id, created_at);
`;

const sha = (s) => createHash('sha256').update(String(s ?? ''), 'utf8').digest('hex');
const token = (hexLen) => randomBytes(Math.ceil(hexLen / 2)).toString('hex').slice(0, hexLen);
const now = () => new Date().toISOString();
const nz = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(v, max, field) {
  const s = nz(v);
  if (s && s.length > max) throw new ApiError(`${field}_too_long`);
  return s;
}
function req(v, max, field) {
  const s = str(v, max, field);
  if (!s) throw new ApiError(`${field}_required`);
  return s;
}
function uuid(v) {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ApiError('not_found', 404);
  return v.toLowerCase();
}
function date(v) {
  const s = nz(v);
  if (s && !DATE_RE.test(s)) throw new ApiError('bad_date');
  return s;
}
function httpUrl(v) {
  const s = str(v, 2000, 'url');
  if (s && !/^https?:\/\//i.test(s)) throw new ApiError('bad_url');
  return s;
}
// Images: an https URL, a small data URL, or a file this server stored (/uploads/...).
function image(v) {
  const s = nz(v);
  if (!s) return null;
  if (/^https:\/\//i.test(s) && s.length <= 2000) return s;
  if (/^\/uploads\/[0-9a-f-]{36}\.(png|jpg|webp|gif)$/.test(s)) return s;
  if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(s) && s.length <= 1_500_000) return s;
  throw new ApiError('bad_image');
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Databases from before automatic deletion: add and backfill delete_on.
  if (!db.prepare('pragma table_info(lists)').all().some((c) => c.name === 'delete_on')) {
    db.exec('alter table lists add column delete_on text');
  }
  const fill = db.prepare('update lists set delete_on = ? where id = ?');
  for (const l of db.prepare('select id, created_at, event_date from lists where delete_on is null').all()) {
    fill.run(deleteOn({ createdAt: l.created_at, eventDate: l.event_date }), l.id);
  }
  return db;
}

export function makeProcedures(db, { onImageReleased = () => {} } = {}) {
  const q = (sql) => db.prepare(sql);
  const tx = (fn) => {
    db.exec('begin immediate');
    try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; }
  };

  // A list past its delete_on day is treated as gone, even before the purge runs.
  const admin = (listId, key) => {
    const l = q('select * from lists where id = ? and admin_key_hash = ?').get(
      typeof listId === 'string' ? listId.toLowerCase() : '', sha(key));
    if (!l) throw new ApiError('forbidden', 403);
    if (l.delete_on <= utcToday()) throw new ApiError('not_found', 404);
    return l;
  };
  const shared = (shareId) => {
    const l = q('select * from lists where share_id = ? and delete_on > ?').get(String(shareId ?? ''), utcToday());
    if (!l) throw new ApiError('not_found', 404);
    return l;
  };
  const touch = (listId) => q('update lists set updated_at = ? where id = ?').run(now(), listId);
  const commentJson = (c) => ({ id: c.id, body: c.body, is_owner: !!c.is_owner, created_at: c.created_at });
  const itemJson = (i, comments = []) => ({
    id: i.id, position: i.position, name: i.name, url: i.url, image: i.image, notes: i.notes,
    claimed: i.claimed_at != null, claimed_at: i.claimed_at, comments,
  });
  const doc = (l, isAdmin) => {
    const items = q('select * from items where list_id = ? order by position, created_at').all(l.id);
    const comments = q('select * from comments where list_id = ? order by created_at, id').all(l.id);
    const byItem = new Map();
    for (const c of comments) {
      if (!byItem.has(c.item_id)) byItem.set(c.item_id, []);
      byItem.get(c.item_id).push(commentJson(c));
    }
    const list = {
      share_id: l.share_id, title: l.title, occasion: l.occasion, event_date: l.event_date,
      owner_name: l.owner_name, description: l.description, updated_at: l.updated_at,
      delete_on: l.delete_on,
    };
    if (isAdmin) { list.id = l.id; list.created_at = l.created_at; }
    return { list, items: items.map((i) => itemJson(i, byItem.get(i.id) || [])) };
  };
  const listFields = (a) => ({
    title: req(a.title, 200, 'title'),
    occasion: str(a.occasion, 40, 'occasion') || 'other',
    event_date: date(a.event_date),
    owner_name: str(a.owner_name, 100, 'owner_name'),
    description: str(a.description, 2000, 'description'),
  });

  return {
    create_list(a) {
      const f = listFields(a);
      const id = randomUUID(), key = token(48), share = token(16), t = now();
      q(`insert into lists (id, share_id, admin_key_hash, title, occasion, event_date, owner_name, description, created_at, updated_at, delete_on)
         values (?,?,?,?,?,?,?,?,?,?,?)`).run(id, share, sha(key), f.title, f.occasion, f.event_date, f.owner_name, f.description, t, t,
        deleteOn({ createdAt: t, eventDate: f.event_date }));
      return { list_id: id, share_id: share, admin_key: key };
    },
    get_admin_list(a) { return doc(admin(a.list_id, a.admin_key), true); },
    update_list(a) {
      const l = admin(a.list_id, a.admin_key);
      const f = listFields(a);
      q(`update lists set title=?, occasion=?, event_date=?, owner_name=?, description=?, updated_at=?, delete_on=? where id=?`)
        .run(f.title, f.occasion, f.event_date, f.owner_name, f.description, now(),
          deleteOn({ createdAt: l.created_at, eventDate: f.event_date }), l.id);
      return doc(admin(a.list_id, a.admin_key), true);
    },
    delete_list(a) {
      const l = admin(a.list_id, a.admin_key);
      const imgs = q('select image from items where list_id = ?').all(l.id).map((r) => r.image);
      q('delete from lists where id = ?').run(l.id);
      imgs.forEach(onImageReleased);
      return { ok: true };
    },
    save_item(a) {
      const l = admin(a.list_id, a.admin_key);
      const name = req(a.name, 300, 'name');
      const url = httpUrl(a.url), img = image(a.image), notes = str(a.notes, 2000, 'notes');
      const t = now();
      return tx(() => {
        let id;
        if (!a.item_id) {
          const { n } = q('select count(*) n from items where list_id = ?').get(l.id);
          if (n >= 500) throw new ApiError('too_many_items');
          const { p } = q('select coalesce(max(position) + 1, 0) p from items where list_id = ?').get(l.id);
          id = randomUUID();
          q(`insert into items (id, list_id, position, name, url, image, notes, created_at, updated_at)
             values (?,?,?,?,?,?,?,?,?)`).run(id, l.id, p, name, url, img, notes, t, t);
        } else {
          id = uuid(a.item_id);
          const old = q('select image from items where id = ? and list_id = ?').get(id, l.id);
          if (!old) throw new ApiError('not_found', 404);
          q('update items set name=?, url=?, image=?, notes=?, updated_at=? where id=?').run(name, url, img, notes, t, id);
          if (old.image && old.image !== img) onImageReleased(old.image);
        }
        touch(l.id);
        return itemJson(q('select * from items where id = ?').get(id));
      });
    },
    delete_item(a) {
      const l = admin(a.list_id, a.admin_key);
      const id = uuid(a.item_id);
      const old = q('select image from items where id = ? and list_id = ?').get(id, l.id);
      if (!old) throw new ApiError('not_found', 404);
      q('delete from items where id = ?').run(id);
      touch(l.id);
      if (old.image) onImageReleased(old.image);
      return { ok: true };
    },
    reorder_items(a) {
      const l = admin(a.list_id, a.admin_key);
      if (!Array.isArray(a.item_ids)) throw new ApiError('bad_request');
      tx(() => {
        const st = q('update items set position = ?, updated_at = ? where id = ? and list_id = ?');
        const t = now();
        a.item_ids.forEach((id, i) => st.run(i, t, String(id).toLowerCase(), l.id));
        touch(l.id);
      });
      return { ok: true };
    },
    reply_comment(a) {
      const l = admin(a.list_id, a.admin_key);
      const body = req(a.body, 1000, 'body');
      const itemId = uuid(a.item_id);
      if (!q('select 1 from items where id = ? and list_id = ?').get(itemId, l.id)) throw new ApiError('not_found', 404);
      const c = { id: randomUUID(), body, is_owner: 1, created_at: now() };
      q('insert into comments (id, item_id, list_id, body, is_owner, created_at) values (?,?,?,?,?,?)')
        .run(c.id, itemId, l.id, c.body, 1, c.created_at);
      return commentJson(c);
    },
    delete_comment(a) {
      const l = admin(a.list_id, a.admin_key);
      const r = q('delete from comments where id = ? and list_id = ?').run(uuid(a.comment_id), l.id);
      if (!r.changes) throw new ApiError('not_found', 404);
      return { ok: true };
    },

    get_shared_list(a) { return doc(shared(a.share_id), false); },
    claim_item(a) {
      const l = shared(a.share_id);
      if (typeof a.claim_token !== 'string' || a.claim_token.length < 16) throw new ApiError('bad_request');
      const id = uuid(a.item_id);
      // Single statement, guarded by "claimed_at is null": atomic under concurrency.
      const r = q('update items set claimed_at = ?, claim_token_hash = ? where id = ? and list_id = ? and claimed_at is null')
        .run(now(), sha(a.claim_token), id, l.id);
      if (!r.changes) {
        if (q('select 1 from items where id = ? and list_id = ?').get(id, l.id)) throw new ApiError('already_claimed', 409);
        throw new ApiError('not_found', 404);
      }
      return { ok: true };
    },
    unclaim_item(a) {
      const l = shared(a.share_id);
      const r = q('update items set claimed_at = null, claim_token_hash = null where id = ? and list_id = ? and claim_token_hash = ?')
        .run(uuid(a.item_id), l.id, sha(a.claim_token));
      if (!r.changes) throw new ApiError('not_your_claim', 403);
      return { ok: true };
    },
    add_comment(a) {
      const l = shared(a.share_id);
      const body = req(a.body, 1000, 'body');
      const itemId = uuid(a.item_id);
      if (!q('select 1 from items where id = ? and list_id = ?').get(itemId, l.id)) throw new ApiError('not_found', 404);
      if (q('select count(*) n from comments where item_id = ?').get(itemId).n >= 200) throw new ApiError('too_many_comments');
      const c = { id: randomUUID(), body, is_owner: 0, created_at: now() };
      q('insert into comments (id, item_id, list_id, body, is_owner, created_at) values (?,?,?,?,?,?)')
        .run(c.id, itemId, l.id, c.body, 0, c.created_at);
      return commentJson(c);
    },

    // Not part of the RPC surface (names starting with _ are never routed).
    _assertAdmin(listId, key) { admin(listId, key); },
    // Delete lists past their delete_on day, with their items, comments and uploaded images.
    _purgeExpired() {
      const ids = q('select id from lists where delete_on <= ?').all(utcToday()).map((r) => r.id);
      for (const id of ids) {
        const imgs = q('select image from items where list_id = ?').all(id).map((r) => r.image);
        q('delete from lists where id = ?').run(id);
        imgs.forEach(onImageReleased);
      }
      return ids.length;
    },
  };
}

export const PUBLIC_WRITE_FNS = new Set(['claim_item', 'unclaim_item', 'add_comment', 'create_list']);
