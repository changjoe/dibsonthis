// HTTP RPC backend. Speaks PostgREST's RPC convention
// (POST {base}/rpc/{fn} with a JSON body of p_-prefixed named args), which is
// exactly what Supabase exposes for supabase/schema.sql and what the
// self-hosted server in /server implements.
import { ApiError } from '../errors.js';
import { compressImage, blobToDataUrl } from '../image.js';

function makeCall(rpcBase, headers) {
  return async function call(fn, args = {}) {
    const body = {};
    for (const [k, v] of Object.entries(args)) body[`p_${k}`] = v === undefined ? null : v;
    let res;
    try {
      res = await fetch(`${rpcBase}/rpc/${fn}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ApiError('network');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) throw new ApiError((data && (data.message || data.error)) || `http_${res.status}`);
    return data;
  };
}

// Supabase / PostgREST. Images are compressed in the browser and stored inline
// (as a data URL) through the same capability-checked RPC, so no Storage bucket
// or extra policies are needed.
export function createSupabaseBackend({ supabaseUrl, supabaseKey }) {
  if (!supabaseUrl || !supabaseKey) throw new ApiError('config_missing');
  const headers = { apikey: supabaseKey };
  // Legacy anon keys are JWTs and also go in Authorization. New
  // "sb_publishable_..." keys are not JWTs and must only be sent as apikey.
  if (supabaseKey.startsWith('eyJ')) headers.Authorization = `Bearer ${supabaseKey}`;
  return {
    id: `supabase:${new URL(supabaseUrl).host}`,
    label: 'Supabase',
    shared: true,
    call: makeCall(`${supabaseUrl.replace(/\/+$/, '')}/rest/v1`, headers),
    async uploadImage(_ctx, file) {
      return blobToDataUrl(await compressImage(file, { maxDim: 1000, maxBytes: 350_000 }));
    },
    resolveImage: (src) => src,
  };
}

// Self-hosted server (server/server.js). Images go to its /api/upload endpoint
// and are served from disk.
export function createServerBackend({ serverUrl = '' }) {
  const base = serverUrl.replace(/\/+$/, '');
  return {
    id: `server:${base || 'same-origin'}`,
    label: 'Self-hosted server',
    shared: true,
    call: makeCall(`${base}/api`, {}),
    async uploadImage(ctx, file) {
      const blob = await compressImage(file, { maxDim: 1600, maxBytes: 1_500_000 });
      const res = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: { 'Content-Type': blob.type, 'X-List-Id': ctx.listId, 'X-Admin-Key': ctx.adminKey },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(data.message || `http_${res.status}`);
      return data.url; // stored as "/uploads/<id>.<ext>"; resolved for display below
    },
    resolveImage: (src) => (src && src.startsWith('/uploads/') ? `${base}${src}` : src),
  };
}
