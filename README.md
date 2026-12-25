# Dibs on This

*Make a list. Share a link. Call dibs.*

Occasion wishlists (birthday, Christmas, wedding…) with a separate page for friends and family.

Live at **https://dibsonthis.com/**. Links to its old address, swiz.io/wishlist, forward there.

- **Creator** makes a list, adds items (name, purchase link, drag-and-drop picture, notes such as size or colour), reorders them, and shares one link.
- **Friends and family** open that link, tap **“Call dibs”** to claim an item (others see it’s taken, not by whom), release their own dibs, and ask **anonymous questions** on an item. The creator can reply.
- **No spoilers.** The creator doesn’t see what’s been claimed unless they switch on “Show which items have dibs”. Previewing their own share page from the same device also hides claims.
- **No accounts.** Access works by capability links (details below).

It’s a static front end (plain ES modules, no build step) with a **swappable storage layer**:

| Backend | Use it for | Setup | Shared between people? |
|---|---|---|---|
| `local` | Trying it out | none | No, data stays in that browser |
| `supabase` | **GitHub Pages hosting** | free Supabase project + one SQL file | Yes |
| `server` | **Self-hosting later** | `npm start` or Docker (Node + built-in SQLite, zero npm deps) | Yes |

```
web/                  static front end (this folder is what GitHub Pages serves)
  config.js           picks the backend
  js/api.js           storage-agnostic API used by the UI
  js/backends/        local.js (localStorage), rpc.js (Supabase + self-hosted)
  js/views/           home, manage (creator), share (friends), item form
handoff/              page for the app's old address: forwards links and saved lists to dibsonthis.com
supabase/schema.sql   tables + RLS + RPC functions (the whole Supabase API)
supabase/export.sql   export for moving to self-hosting
server/               self-hosted server: procedures.js (SQLite), server.js (HTTP), import.js
test/                 contract tests run against every backend, plus a UI smoke test
```

---

## 1. Try it locally (2 minutes)

Needs Node.js 22.13 or newer (`node --version`).

```bash
npm start            # self-hosted mode: http://localhost:8080, data in ./data
```

Or open the front end alone in demo mode (`backend: 'local'`): `npm run dev`, then http://localhost:5173. Any static server works; opening `index.html` as a `file://` URL won't, because browsers block ES modules there.

---

## 2. Host on GitHub Pages with Supabase

GitHub Pages only serves static files, but claims and questions have to be shared by everyone who opens the list. So the shared state lives in Supabase (hosted Postgres with an HTTP API). The page talks to it straight from the browser.

### 2a. Create the Supabase backend

1. Create a free account and a new project at https://supabase.com (any region near you; save the database password somewhere safe).
   On the project settings screen, keep **Enable Data API** on, because the app calls the API. **Automatically expose new tables** and **automatic RLS** can be on or off: the schema turns on RLS and sets its own grants either way.
2. In the project, open **SQL Editor**, paste the whole of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**. It’s safe to run again after you pull a newer version.
3. Open **Project Settings → API Keys** (older dashboards: **Settings → API**) and copy:
   - the **Project URL**, like `https://abcdefghijkl.supabase.co`
   - the **publishable** key (`sb_publishable_…`), or the legacy **anon** key (`eyJ…`)

   Never use the `service_role` or **secret** key in the front end.

Free-tier notes (from Supabase’s pricing page, Dec 2026, so check for changes): 500 MB database per project, 2 active free projects, and **free projects pause after 1 week of inactivity**. A paused project stops the share page working until you restore it from the dashboard. For a list in active use around an occasion that’s rarely a problem, but it’s the main reason to self-host for anything long-lived. Supabase also says legacy `anon` keys are deprecated in early 2027, so prefer the publishable key.

### 2b. Point the front end at it

Edit [`web/config.js`](web/config.js):

```js
window.WISHLIST_CONFIG = {
  backend: 'supabase',
  supabaseUrl: 'https://abcdefghijkl.supabase.co',
  supabaseKey: 'sb_publishable_…',
  serverUrl: '',
};
```

It’s fine to commit this key. It’s designed to be public, and on its own it can’t read or change any table (see Security below).

### 2c. Publish on GitHub Pages

1. Create a new GitHub repository. A **public** repo works on any plan; private repos need a paid plan for Pages.
2. Push this folder:
   ```bash
   git remote add origin git@github.com:<you>/<repo>.git
   git push -u origin main
   ```
3. In the repo, open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. The included workflow (`.github/workflows/pages.yml`) runs the tests, then publishes `web/`. After it finishes, the site is at `https://<you>.github.io/<repo>/`.

All routing is in the URL fragment (`#/…`), so no 404 fallback is needed, and the app works from a sub-path.

### Serving it under your own domain (for example `dibsonthis.com`)

1. Verify the domain under your profile's **Settings → Pages**, using the TXT record GitHub shows. Keep the record.
2. At your DNS provider, remove any parking records and point the apex at GitHub Pages: A records `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153` and, for IPv6, AAAA records `2606:50c0:8000::153` to `2606:50c0:8003::153`. Add a `www` CNAME to `<you>.github.io`.
3. In this repo's **Settings → Pages**, set **Custom domain** to the bare domain.
4. Once GitHub has issued the certificate, tick **Enforce HTTPS**.

If the app already has users at another address, see [Moving to a new domain](#moving-to-a-new-domain) first.

No app or Supabase change is needed: paths are relative, share links are built from the current address, and the Supabase API accepts any origin.

---

## 3. Self-host later

The self-hosted server serves the same front end and implements the same API over SQLite. The front end needs no changes: the server serves its own `config.js` with `backend: 'server'`.

### Plain Node

```bash
PORT=8080 DATA_DIR=/var/lib/wishlist npm start
```

| Env var | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `DATA_DIR` | `./data` | `wishlist.db` (SQLite, WAL mode) and `uploads/` (images) |
| `TRUST_PROXY` | `0` | Set `1` behind a reverse proxy so rate limits use `X-Forwarded-For` |
| `RATE_LIMIT_PER_MIN` | `30` | Per-IP limit for anonymous writes (create list, claim, unclaim, comment) |

`node:sqlite` is built into Node 22.13+ (it prints an “experimental” warning, which the npm script hides), so there are no native modules to compile and no `npm install` for production.

### Docker

```bash
docker compose up -d --build     # http://localhost:8080, data in the wishlist-data volume
```

CI builds this image on every push and checks that it serves the app and the API.

Put it behind HTTPS (Caddy, nginx, or a Cloudflare Tunnel), and set `TRUST_PROXY=1`. HTTPS matters because the manage links act as passwords.

**Backups:** `sqlite3 data/wishlist.db ".backup backup.db"` plus a copy of `data/uploads/`.

**Hybrid:** you can keep the front end on GitHub Pages and run only the API yourself. Set `backend: 'server', serverUrl: 'https://wishlist.example.com'` in `web/config.js`. You’d need to add CORS headers to `server.js` for that, because it serves only same-origin requests as shipped.

### Moving from Supabase to self-hosting

Ids, admin-key hashes and claim-token hashes are copied as-is, so every manage link, share link and claim keeps working. Only the domain in the link changes.

1. In Supabase, open **Connect** (or **Project Settings → Database**) and copy the connection string (`postgresql://…`).
2. Export and import:
   ```bash
   psql "postgresql://…" -X -At -f supabase/export.sql > export.json
   DATA_DIR=./data npm run import -- export.json
   ```
3. Start the server and send people the new domain. Replace `https://<you>.github.io/<repo>/` with your domain in old links, and keep the `#/…` part.

Images uploaded in Supabase mode are stored inline (see below), so they come along in the export.

---

## Design notes

### Why Supabase for the GitHub Pages phase

I compared Supabase and Firebase. Supabase won for three reasons:

- **It’s Postgres.** The data model is three relational tables, and the same schema maps 1:1 onto SQLite for self-hosting. A Firestore document model would need a rewrite to move off.
- **Its RPC surface is exactly the API.** PostgREST exposes `public` functions as `POST /rest/v1/rpc/<fn>` with named JSON args. The self-hosted server implements the same convention (`POST /api/rpc/<fn>`, same `p_*` arg names, same error codes), so `web/js/backends/rpc.js` serves both with only a different base URL. The storage boundary is a list of 13 procedures, not an ORM.
- **Authorization lives with the data.** Postgres functions enforce it, so a static front end with a public key is safe.

### Access model (no accounts)

Each list has two capabilities:

- **`admin_key`**: 192 bits of randomness, returned once at creation. Only `sha256(admin_key)` is stored. The creator link (called the manage link in the code) is `#/manage/<list_id>/<admin_key>`. Because it sits in the URL fragment, it’s never sent to any server or written to access logs. Every creator procedure takes `(list_id, admin_key)` and compares the hash.
- **`share_id`**: 64 random bits. Anyone with it can read the list, claim, and comment. They can never edit.

The creator’s device keeps its lists in `localStorage` (the home page lists them). To manage a list from another device, open the creator link there. Losing it means losing edit access, because there’s no recovery without accounts. So right after a list is created, the creator page opens with a highlighted “Save your creator link” card: copy, share, or **Email it to myself**. The create form has an optional email field for that button. The email goes into a `mailto:` link that opens the creator’s own mail app with the links filled in. It’s kept only in `sessionStorage` for that tab and never sent to the backend, so no email service or account is needed. (Sending the email automatically would need a mail provider, such as an Edge Function plus Resend, which this design avoids.)

### Automatic deletion

Every list has a `delete_on` day (UTC), shown on the create form, the creator page and the friends’ page:

- **List has a date:** one month after the date.
- **No date:** three months after the list was created.
- Never sooner than tomorrow, so entering a past date can’t delete a list immediately. Editing the date recomputes it.

The rule lives in `web/js/retention.js` (browser, in-browser backend, self-hosted server) and `_wl_delete_on` in `supabase/schema.sql`; the contract tests check both agree. From its `delete_on` day a list stops opening for everyone. It is then purged with its items, comments and images:

- **Supabase:** `schema.sql` enables `pg_cron` and schedules `wishlist-purge-expired` daily at 09:17 UTC. Check it with `select * from cron.job;`.
- **Plain Postgres without pg_cron:** run `select public._wl_purge_expired();` from your own scheduler. Expired lists are already hidden until then.
- **Self-hosted server:** purges at start-up and hourly, deleting uploaded image files too.
- **Demo (local) mode:** purged when the page loads.

### Claims

`claim_item` is a single guarded `UPDATE … WHERE claimed_at IS NULL`, so concurrent claims resolve to exactly one winner (tested). The claimer’s browser generates a random token. Only its hash is stored, and only that browser can undo the claim. Claim tokens never leave the API in responses.

**Spoilers:** the creator API returns claim status, and the UI hides it by default behind a per-list toggle. That’s a UI choice, not a security boundary: a creator who wants to peek can. If you want it enforced, drop `claimed` from the `p_admin` branch of `_wl_doc` and from `procedures.js#doc`.

### Anonymous questions

Questions carry no identity. The creator can reply (marked as the owner) and delete any comment, for moderation. Friends see a hint that the owner reads questions, so keep surprises vague.

### Moving to a new domain

Browsers keep saved lists and claim tokens per domain. When the app moves, the page in `handoff/` goes at the old address (a copy is in `wishlist/` in the changjoe.github.io repo, which serves swiz.io). It sends old links on, with this browser's saved lists and claim tokens in the URL fragment (`#/move/…`). `web/js/handoff.js` checks them, saves each one once, and opens the page the link was for.

### Images

Dropped, pasted or picked files are downscaled and re-encoded in the browser (canvas → WebP, JPEG fallback for older Safari) before upload. That also strips EXIF, including GPS. Images dragged from another web page arrive as an `https://` URL and are stored as a link.

| Backend | Where images go | Size budget |
|---|---|---|
| `supabase` | inline `data:` URL in `items.image`, written through the same capability-checked `save_item` RPC | ~350 KB each, with a 1.5 MB DB CHECK |
| `server` | file on disk via `POST /api/upload` (admin key required, magic-byte sniffed); deleted with its item | 1.5 MB after compression, 5 MB raw cap |
| `local` | inline in `localStorage` | ~200 KB each, ~5 MB browser quota total |

I chose inline storage for Supabase on purpose. Supabase Storage would need either a bucket that anyone holding the public key can write to, or an Edge Function to mint signed upload URLs. Inline keeps one authorization path and one table to export. The cost is payload size, because `get_*_list` returns images inline: a 30-item list with pictures is roughly 3 to 6 MB per load, and the share page polls every 20 seconds. That’s fine for family-sized lists. If it becomes a problem, the next step is to return image ids and fetch images lazily, or move to Storage with signed URLs.

### Security

- **Supabase:** RLS is enabled on all tables with **no policies**, and table privileges are revoked from `anon` and `authenticated`, so the public key can’t `select` or `insert` anything directly. The only surface is the `SECURITY DEFINER` functions (with a fixed `search_path`), and the internal `_wl_*` helpers have `EXECUTE` revoked. The API functions are granted to `anon` and `authenticated` explicitly, so they don't depend on Postgres' default `EXECUTE` grant or the project's auto-expose setting. The tests assert that the `anon` role gets `permission denied` on tables and helpers.
- **Input:** links must be `http(s)`, images must be `https`, `data:image/…` or this server’s `/uploads/…`, and lengths are capped. All of this is enforced in the database or server, not only the UI.
- **Output:** the UI builds the DOM with `textContent` only (no `innerHTML`). The page ships a CSP (`script-src 'self'`, no inline script or style). External links open with `rel="noopener noreferrer"`, and images load with `referrerpolicy="no-referrer"`.
- **Abuse:** the self-hosted server rate-limits anonymous writes per IP, and both backends cap items per list (500) and comments per item (200). Supabase has no per-IP limiting in this design. Anyone with a share link could spam comments, and the creator can delete them. If that matters, add rate limiting in front of the API or self-host.

### Live updates

Polling: the share page polls every 20 seconds and the creator page every 30 seconds, plus on tab focus, and never while you’re typing. Supabase Realtime isn’t used, because it needs row-level `SELECT` policies, which this design avoids.

---

## Tests

```bash
npm test                                   # local + self-hosted server backends
PG_TEST_DSN="host=… user=postgres" npm test # also runs schema.sql in a real Postgres, and the export/import path
npm install && npm run test:ui             # UI smoke test in jsdom against a live server
```

One behavioural contract (create, edit, reorder, claim race, undo, questions, replies, moderation, delete) runs against every backend. For Postgres it calls the functions as the `anon` role with named args, which mirrors PostgREST’s RPC call. A real Supabase project isn’t part of the tests.

GitHub Actions (`.github/workflows/pages.yml`) runs all of it on every push and pull request, with a Postgres 16 service container, then builds the Docker image and checks it. A push to `main` deploys to Pages only when everything passes.

## Extending

- **New backend** (e.g. Cloudflare D1/Workers, Firebase): implement `call(fn, args)`, `uploadImage(ctx, file)` and `resolveImage(src)`, and add it to `createBackend` in `web/js/api.js`. `test/contract.test.mjs` tells you whether it behaves the same.
- **New field** (e.g. price, priority): add a column in `schema.sql` and `procedures.js`, then add it to `save_item`, `_wl_doc` and the item form.
