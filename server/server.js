// Self-hosted wishlist server: serves the static front end and the RPC API
// over SQLite. Zero npm dependencies (Node >= 22.13 for node:sqlite).
//
//   PORT=8080 DATA_DIR=./data node server/server.js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, makeProcedures, ApiError, PUBLIC_WRITE_FNS } from './procedures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function createServer({
  dataDir = process.env.DATA_DIR || path.join(HERE, '..', 'data'),
  webDir = process.env.WEB_DIR || path.join(HERE, '..', 'web'),
  trustProxy = process.env.TRUST_PROXY === '1',
  rateLimitPerMin = Number(process.env.RATE_LIMIT_PER_MIN || 30),
} = {}) {
  const uploadDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const db = openDb(path.join(dataDir, 'wishlist.db'));

  const releaseImage = (img) => {
    const m = /^\/uploads\/([0-9a-f-]{36}\.(?:png|jpg|webp|gif))$/.exec(img || '');
    if (m) fs.rm(path.join(uploadDir, m[1]), { force: true }, () => {});
  };
  const procs = makeProcedures(db, { onImageReleased: releaseImage });

  // Fixed-window limiter for anonymous writes (claims, comments, list creation).
  const hits = new Map();
  const limited = (ip) => {
    const win = Math.floor(Date.now() / 60000);
    const k = `${ip}:${win}`;
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (hits.size > 10000) for (const key of hits.keys()) if (!key.endsWith(`:${win}`)) hits.delete(key);
    return n > rateLimitPerMin;
  };

  const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
    '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  };
  const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  };
  const json = (res, status, obj) =>
    send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });

  const readBody = (req, limit) => new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new ApiError('payload_too_large', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

  const clientIp = (req) =>
    (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';

  const sniffImage = (b) => {
    if (b.length > 8 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return 'png';
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
    if (b.length > 6 && b.toString('ascii', 0, 3) === 'GIF') return 'gif';
    return null;
  };

  const serveFile = (res, file, extraHeaders = {}) => {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size,
        ...extraHeaders,
      });
      fs.createReadStream(file).pipe(res);
    });
  };

  const handler = async (req, res) => {
    try {
      let p;
      try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(res, 400, 'Bad request'); }
      // --- RPC ---------------------------------------------------------------
      const rpc = /^\/api\/rpc\/([A-Za-z_]+)$/.exec(p);
      if (rpc) {
        if (req.method !== 'POST') return json(res, 405, { message: 'method_not_allowed' });
        const fn = rpc[1];
        if (fn.startsWith('_') || !Object.hasOwn(procs, fn)) return json(res, 404, { message: 'unknown_function' });
        if (PUBLIC_WRITE_FNS.has(fn) && limited(clientIp(req))) return json(res, 429, { message: 'rate_limited' });
        const raw = await readBody(req, 2_000_000);
        let body;
        try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw new ApiError('bad_json'); }
        // Accept PostgREST-style "p_" argument names (what the browser sends) or bare names.
        const args = {};
        for (const [k, v] of Object.entries(body || {})) args[k.startsWith('p_') ? k.slice(2) : k] = v;
        return json(res, 200, procs[fn](args));
      }

      // --- Image upload: raw body, admin key in headers ------------------------
      if (p === '/api/upload') {
        if (req.method !== 'POST') return json(res, 405, { message: 'method_not_allowed' });
        procs._assertAdmin(String(req.headers['x-list-id'] || ''), String(req.headers['x-admin-key'] || ''));
        const buf = await readBody(req, 5_000_000);
        const ext = sniffImage(buf);
        if (!ext) throw new ApiError('bad_image');
        const name = `${randomUUID()}.${ext}`;
        await fs.promises.writeFile(path.join(uploadDir, name), buf);
        return json(res, 200, { url: `/uploads/${name}` });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

      if (p === '/healthz') return json(res, 200, { ok: true });

      // Runtime config: the same front end, pointed at this server.
      if (p === '/config.js') {
        return send(res, 200, 'window.WISHLIST_CONFIG = { backend: "server", serverUrl: "" };\n', {
          'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store',
        });
      }

      const up = /^\/uploads\/([0-9a-f-]{36}\.(?:png|jpg|webp|gif))$/.exec(p);
      if (up) return serveFile(res, path.join(uploadDir, up[1]), { 'Cache-Control': 'public, max-age=31536000, immutable' });

      // --- Static front end ----------------------------------------------------
      const rel = p === '/' ? 'index.html' : p.slice(1);
      const file = path.resolve(webDir, rel);
      if (!file.startsWith(path.resolve(webDir) + path.sep)) return send(res, 403, 'Forbidden');
      return serveFile(res, file, { 'Cache-Control': 'no-cache' });
    } catch (e) {
      if (e instanceof ApiError) return json(res, e.status, { message: e.message });
      console.error(e);
      return json(res, 500, { message: 'server_error' });
    }
  };

  // Automatic deletion: purge expired lists at start-up and then hourly.
  const purge = () => {
    try { const n = procs._purgeExpired(); if (n) console.log(`Deleted ${n} expired list(s)`); }
    catch (e) { console.error('purge failed', e); }
  };
  purge();
  const purgeTimer = setInterval(purge, 3600_000);
  purgeTimer.unref();

  const server = http.createServer((req, res) => { handler(req, res); });
  server.purgeExpired = () => procs._purgeExpired();
  server.on('close', () => { clearInterval(purgeTimer); db.close(); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  createServer().listen(port, host, () => console.log(`Wishlist server on http://${host}:${port}`));
}
