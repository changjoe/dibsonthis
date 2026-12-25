import { h, toastError, occasionLabel, mount } from '../ui.js';
import { listDetailsForm, markNewList } from './manage.js';
import { isExpired } from '../retention.js';

export function renderHome(root, { api, store }) {
  delete root.dataset.occasion;
  document.title = 'Dibs on This';
  // Lists past their deletion date are gone from the database too.
  for (const l of store.myLists()) if (l.delete_on && isExpired(l.delete_on)) store.forgetList(l.list_id);
  const mine = store.myLists();
  mount(root,
    h('div', { class: 'hero' },
      h('h1', {}, 'Make a list. Share a link. Call dibs.'),
      h('p', { class: 'muted' }, 'Add what you’d love to get for any occasion, then send one link to friends and family. They can call dibs on what they’re buying and ask questions anonymously, and you won’t see which items have dibs.'),
      h('p', { class: 'muted small' }, 'You get a private creator link to edit or delete your list later. Lists are deleted automatically a month after their date, or 3 months after they’re created if they have no date.')),
    !api.backend.shared && h('p', { class: 'notice small' },
      'Demo mode: lists are saved only in this browser. To share lists with others, connect Supabase or the self-hosted server (see README).'),
    mine.length > 0 && h('section', { class: 'card' },
      h('h2', {}, 'Your lists on this device'),
      h('ul', { class: 'list-links' }, mine.map((l) => h('li', {},
        h('span', {}, occasionLabel(l.occasion).split(' ')[0]),
        h('a', { href: `#/manage/${l.list_id}/${l.admin_key}` }, l.title),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'link', title: 'Only removes it from this device; the list itself stays.', onclick: () => {
          if (!confirm(`Remove “${l.title}” from this device? The list itself isn’t deleted, and you can reopen it with its creator link.`)) return;
          store.forgetList(l.list_id); renderHome(root, { api, store });
        } }, 'Forget'))))),
    h('section', { class: 'card' },
      h('h2', {}, 'Start a new list'),
      listDetailsForm({
        submitLabel: 'Make a list',
        askEmail: true,
        onSubmit: async ({ creator_email, ...f }) => {
          try {
            const r = await api.createList(f);
            store.rememberList({ list_id: r.list_id, admin_key: r.admin_key, share_id: r.share_id, title: f.title.trim(), occasion: f.occasion });
            markNewList(r.list_id, creator_email);
            location.hash = `#/manage/${r.list_id}/${r.admin_key}`;
          } catch (err) { toastError(err); }
        },
      })));
  return () => {};
}
