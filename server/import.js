// Load a Supabase/Postgres export (supabase/export.sql) into the self-hosted
// SQLite database. Ids and key hashes are kept, so links keep working: only
// the host part of the URL changes.
//
//   DATA_DIR=./data node server/import.js export.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './procedures.js';
import { deleteOn } from '../web/js/retention.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
if (!file) { console.error('usage: node server/import.js export.json'); process.exit(1); }
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
if (data.format !== 'wishlist-export-v1') { console.error('Not a wishlist export (missing format: wishlist-export-v1)'); process.exit(1); }

const dataDir = process.env.DATA_DIR || path.join(HERE, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'wishlist.db'));
const ts = (v) => (v == null ? null : new Date(v).toISOString());

db.exec('begin');
try {
  const L = db.prepare(`insert or replace into lists (id, share_id, admin_key_hash, title, occasion, event_date, owner_name, description, created_at, updated_at, delete_on)
                        values (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const l of data.lists) {
    L.run(l.id, l.share_id, l.admin_key_hash, l.title, l.occasion, l.event_date ?? null, l.owner_name ?? null,
      l.description ?? null, ts(l.created_at), ts(l.updated_at),
      l.delete_on ?? deleteOn({ createdAt: l.created_at, eventDate: l.event_date ?? null }));
  }
  const I = db.prepare(`insert or replace into items (id, list_id, position, name, url, image, notes, claimed_at, claim_token_hash, created_at, updated_at)
                        values (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const i of data.items) {
    I.run(i.id, i.list_id, i.position, i.name, i.url ?? null, i.image ?? null, i.notes ?? null,
      ts(i.claimed_at), i.claim_token_hash ?? null, ts(i.created_at), ts(i.updated_at));
  }
  const C = db.prepare(`insert or replace into comments (id, item_id, list_id, body, is_owner, created_at) values (?,?,?,?,?,?)`);
  for (const c of data.comments) C.run(c.id, c.item_id, c.list_id, c.body, c.is_owner ? 1 : 0, ts(c.created_at));
  db.exec('commit');
} catch (e) {
  db.exec('rollback');
  throw e;
}
console.log(`Imported ${data.lists.length} lists, ${data.items.length} items, ${data.comments.length} comments into ${dataDir}`);
