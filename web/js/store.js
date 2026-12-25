// Per-device state in localStorage: the creator's lists (with their admin keys),
// claim tokens for items this browser claimed, and UI preferences.
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full/blocked */ } };

export function createStore(backendId) {
  const MINE = `wishlist:mine:${backendId}`;
  const CLAIMS = `wishlist:claims:${backendId}`;
  const MOVED = `wishlist:moved:${backendId}`;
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

    // Lists and claims handed over from the app's old address. Each is taken
    // once, so reopening an old link can't bring back a forgotten list or
    // released dibs. What's already saved here wins.
    importMoved({ lists, claims }) {
      const seen = new Set(read(MOVED, []));
      const mine = read(MINE, []);
      for (const { spoilers, ...l } of lists) {
        if (seen.has(l.list_id)) continue;
        seen.add(l.list_id);
        if (mine.some((m) => m.list_id === l.list_id)) continue;
        mine.push({ ...l, saved_at: new Date().toISOString() });
        if (spoilers) write(`wishlist:spoilers:${l.list_id}`, true);
      }
      const tokens = read(CLAIMS, {});
      for (const [id, tok] of claims) {
        if (!seen.has(id)) tokens[id] ??= tok;
        seen.add(id);
      }
      write(MINE, mine); write(CLAIMS, tokens); write(MOVED, [...seen]);
    },
  };
}
