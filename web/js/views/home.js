import { h, toastError, occasionLabel } from '../ui.js';
import { listDetailsForm } from './manage.js';

export function renderHome(root, { api, store }) {
  delete root.dataset.occasion;
  document.title = 'Wishlist';
  const mine = store.myLists();
  root.replaceChildren(
    h('div', { class: 'hero' },
      h('h1', {}, 'Make a wishlist for any occasion'),
      h('p', { class: 'muted' }, 'Add what you’d love to get, then send one link to friends and family. They can mark what they’re buying and ask questions anonymously, and you won’t see what’s been claimed.')),
    !api.backend.shared && h('p', { class: 'notice small' },
      'Demo mode: lists are saved only in this browser. To share lists with others, connect Supabase or the self-hosted server (see README).'),
    mine.length > 0 && h('section', { class: 'card' },
      h('h2', {}, 'Your lists on this device'),
      h('ul', { class: 'list-links' }, mine.map((l) => h('li', {},
        h('span', {}, occasionLabel(l.occasion).split(' ')[0]),
        h('a', { href: `#/manage/${l.list_id}/${l.admin_key}` }, l.title),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'link', title: 'Only removes it from this device; the list itself stays.', onclick: () => {
          if (!confirm(`Remove “${l.title}” from this device? The list itself isn’t deleted, and you can reopen it with its manage link.`)) return;
          store.forgetList(l.list_id); renderHome(root, { api, store });
        } }, 'Forget'))))),
    h('section', { class: 'card' },
      h('h2', {}, 'Start a new list'),
      listDetailsForm({
        submitLabel: 'Create list',
        onSubmit: async (f) => {
          try {
            const r = await api.createList(f);
            store.rememberList({ list_id: r.list_id, admin_key: r.admin_key, share_id: r.share_id, title: f.title.trim(), occasion: f.occasion });
            location.hash = `#/manage/${r.list_id}/${r.admin_key}`;
          } catch (err) { toastError(err); }
        },
      })));
  return () => {};
}
