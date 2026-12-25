// Runs at the app's old address. Forwards old links to the new one and takes
// along this browser's saved lists and dibs (web/js/handoff.js receives them).
// Nothing is deleted here, and the new site imports each entry only once.
(function () {
  const NEW_SITE = 'https://dibsonthis.com/';
  let url = NEW_SITE + location.hash;
  try {
    const parse = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
    const keys = Object.keys(localStorage);
    const lists = keys.filter((k) => k.startsWith('wishlist:mine:supabase:')).flatMap((k) => parse(k, []))
      .map((l) => ({ ...l, spoilers: parse(`wishlist:spoilers:${l.list_id}`, false) }));
    const claims = Object.assign({}, ...keys.filter((k) => k.startsWith('wishlist:claims:supabase:')).map((k) => parse(k, {})));
    if (lists.length || Object.keys(claims).length) {
      const bytes = new TextEncoder().encode(JSON.stringify({ to: location.hash, lists, claims }));
      const b64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
      url = `${NEW_SITE}#/move/${b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    }
  } catch { /* storage blocked: still forward the link */ }
  // Wait until the new site answers over HTTPS (its certificate can take a
  // while right after the switch), so nobody lands on a browser error.
  const go = () => fetch(NEW_SITE, { mode: 'no-cors', cache: 'no-store' }).then(() => location.replace(url), () => {
    document.getElementById('wait').hidden = false;
    setTimeout(go, 15000);
  });
  go();
})();
