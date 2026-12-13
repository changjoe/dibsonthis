// Per-device state in localStorage: the creator's lists (with their admin keys),
// claim tokens for items this browser claimed, and UI preferences.
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full/blocked */ } };

export function createStore(backendId) {
  const MINE = `wishlist:mine:${backendId}`;
  const CLAIMS = `wishlist:claims:${backendId}`;
  return {
    myLists: () => read(MINE, []),
    rememberList(entry) {
      const lists = read(MINE, []).filter((l) => l.list_id !== entry.list_id);
      lists.unshift({ ...entry, saved_at: new Date().toISOString() });
      write(MINE, lists);
    },
    forgetList(listId) { write(MINE, read(MINE, []).filter((l) => l.list_id !== listId)); },

    claimToken: (itemId) => read(CLAIMS, {})[itemId] || null,
    newClaimToken() {
      const b = new Uint8Array(16); crypto.getRandomValues(b);
      return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    },
    saveClaim(itemId, tok) { const c = read(CLAIMS, {}); c[itemId] = tok; write(CLAIMS, c); },
    dropClaim(itemId) { const c = read(CLAIMS, {}); delete c[itemId]; write(CLAIMS, c); },

    showSpoilers: (listId) => read(`wishlist:spoilers:${listId}`, false),
    setShowSpoilers: (listId, v) => write(`wishlist:spoilers:${listId}`, !!v),
  };
}
