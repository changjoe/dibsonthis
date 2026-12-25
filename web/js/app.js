// Hash router. Secrets (the admin key) live in the URL fragment, which
// browsers never send to a server, so they don't end up in access logs.
//   #/                          home: create a list, see your lists
//   #/manage/<listId>/<key>     creator view
//   #/list/<shareId>            friends & family view
//   #/move/<payload>            saved lists and claims from the app's old address
import { createApi, createBackend } from './api.js';
import { createStore } from './store.js';
import { receiveHandoff } from './handoff.js';
import { h } from './ui.js';
import { messageFor } from './errors.js';
import { renderHome } from './views/home.js';
import { renderManage } from './views/manage.js';
import { renderShare } from './views/share.js';

const root = document.getElementById('app');
let api, store;
try {
  api = createApi(createBackend(window.WISHLIST_CONFIG || {}));
  store = createStore(api.backend.id);
} catch (err) {
  root.replaceChildren(h('div', { class: 'card error-box' }, h('h1', {}, 'Setup needed'), h('p', {}, messageFor(err)),
    h('p', { class: 'muted small' }, String(err.message))));
  throw err;
}

const badge = document.getElementById('mode-badge');
if (!api.backend.shared) { badge.hidden = false; badge.textContent = 'Demo: saved in this browser'; }

let cleanup = () => {};
let seq = 0;
async function route() {
  cleanup(); cleanup = () => {};
  const mySeq = ++seq;
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'move' && parts[1]) {
    location.replace(receiveHandoff(parts[1], store)); // fires hashchange; keeps the payload out of history
    return;
  }
  root.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  let stop;
  if (parts[0] === 'manage' && parts[1] && parts[2]) {
    stop = await renderManage(root, { api, store, listId: parts[1], adminKey: parts[2] });
  } else if (parts[0] === 'list' && parts[1]) {
    stop = await renderShare(root, { api, store, shareId: parts[1] });
  } else {
    stop = renderHome(root, { api, store });
  }
  if (mySeq === seq) cleanup = stop || (() => {}); else stop?.();
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
route();
