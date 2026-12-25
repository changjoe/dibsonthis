// Receives what a browser saved at the app's old address (see handoff/).
// localStorage is per domain, so the old address sends it here in the URL
// fragment, which browsers never send to a server: #/move/<payload>
const isHex = (v) => typeof v === 'string' && /^[0-9a-f]+$/.test(v);
const isId = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);
const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');

// Returns the hash to continue to. Bad input is skipped, never thrown.
export function receiveHandoff(payload, store) {
  let data;
  try {
    const bytes = Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return '#/'; }
  if (!data || typeof data !== 'object') return '#/';
  const lists = (Array.isArray(data.lists) ? data.lists : [])
    .filter((l) => l && isId(l.list_id) && isHex(l.admin_key) && isHex(l.share_id))
    .map((l) => ({
      list_id: l.list_id, admin_key: l.admin_key, share_id: l.share_id, title: str(l.title), occasion: str(l.occasion),
      ...(/^\d{4}-\d\d-\d\d$/.test(l.delete_on) && { delete_on: l.delete_on }), spoilers: l.spoilers === true,
    }));
  const claims = Object.entries(data.claims && typeof data.claims === 'object' ? data.claims : {})
    .filter(([id, tok]) => isId(id) && isHex(tok));
  store.importMoved({ lists, claims });
  return /^#\/(list|manage)\//.test(data.to) ? data.to : '#/';
}
