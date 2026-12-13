// Creator view: edit list details, add/edit/delete/reorder items, share the
// friends link, answer anonymous questions. Claimed status is hidden unless
// the creator opts in ("spoilers"), so the surprise survives.
import { h, toast, toastError, busy, copyText, safeHref, safeImg, listHeader, OCCASIONS, timeAgo, poll } from '../ui.js';
import { itemForm } from './itemForm.js';
import { messageFor } from '../errors.js';

export function shareUrl(shareId) {
  return `${location.origin}${location.pathname}#/list/${shareId}`;
}
export function manageUrl(listId, key) {
  return `${location.origin}${location.pathname}#/manage/${listId}/${key}`;
}

export function listDetailsForm({ list = {}, submitLabel, onSubmit, onCancel }) {
  const occasion = h('select', { name: 'occasion' },
    OCCASIONS.map(([v, label]) => h('option', { value: v, selected: (list.occasion || 'birthday') === v }, label)));
  const title = h('input', { type: 'text', name: 'title', required: true, maxlength: 200, placeholder: 'e.g. My 40th birthday', value: list.title || '' });
  const date = h('input', { type: 'date', name: 'event_date', value: list.event_date || '' });
  const owner = h('input', { type: 'text', name: 'owner_name', maxlength: 100, placeholder: 'Shown to friends, e.g. Joe', value: list.owner_name || '' });
  const desc = h('textarea', { name: 'description', maxlength: 2000, placeholder: 'A note for friends and family (optional)' }, list.description || '');
  const submit = h('button', { type: 'submit', class: 'primary' }, submitLabel);
  const form = h('form', { novalidate: true },
    h('label', {}, 'List name', title),
    h('div', { class: 'row' }, h('label', {}, 'Occasion', occasion), h('label', {}, 'Date ', h('span', { class: 'hint' }, '(optional)'), date)),
    h('label', {}, 'Your name ', h('span', { class: 'hint' }, '(optional)'), owner),
    h('label', {}, 'Note to friends ', h('span', { class: 'hint' }, '(optional)'), desc),
    h('div', { class: 'actions' }, submit, onCancel && h('button', { type: 'button', onclick: onCancel }, 'Cancel')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!title.value.trim()) { title.focus(); return toastError(new Error('title_required')); }
    busy(submit, () => onSubmit({
      title: title.value, occasion: occasion.value, event_date: date.value || null,
      owner_name: owner.value, description: desc.value,
    }).catch(toastError));
  });
  return form;
}

export async function renderManage(root, { api, store, listId, adminKey }) {
  const ctx = { listId, adminKey };
  let doc;
  let editingId = null;     // item being edited inline
  let editingList = false;
  let addOpen = false;
  let dragId = null;
  const drafts = new Map(); // reply drafts per item survive re-renders

  try {
    doc = await api.getAdminList(ctx);
  } catch (err) {
    root.replaceChildren(h('div', { class: 'card error-box' }, h('h1', {}, "Can't open this list"), h('p', {}, messageFor(err)),
      h('a', { href: '#/' }, 'Back to my lists')));
    return () => {};
  }
  store.rememberList({ list_id: listId, admin_key: adminKey, share_id: doc.list.share_id, title: doc.list.title, occasion: doc.list.occasion });
  document.title = `${doc.list.title} · Wishlist`;

  const refresh = async () => {
    if (editingId || editingList || addOpen) return; // don't wipe an open form
    try {
      const next = await api.getAdminList(ctx);
      if (JSON.stringify(next) !== JSON.stringify(doc)) { doc = next; render(); }
    } catch (err) { if (err.code === 'forbidden' || err.code === 'not_found') location.hash = '#/'; }
  };

  const shareBox = () => {
    const link = shareUrl(doc.list.share_id);
    const mine = manageUrl(listId, adminKey);
    const spoilers = h('input', { type: 'checkbox', checked: store.showSpoilers(listId) });
    spoilers.addEventListener('change', () => { store.setShowSpoilers(listId, spoilers.checked); render(); });
    return h('section', { class: 'card' },
      h('h2', {}, 'Share with friends and family'),
      h('p', { class: 'muted small' }, 'Anyone with this link can see the list, mark items as bought and ask anonymous questions. They can’t edit anything.'),
      h('div', { class: 'copy-row' },
        h('input', { type: 'text', readonly: true, value: link, 'aria-label': 'Share link', onfocus: (e) => e.target.select() }),
        h('button', { type: 'button', class: 'primary', onclick: () => copyText(link) }, 'Copy'),
        navigator.share && h('button', { type: 'button', onclick: () => navigator.share({ title: doc.list.title, url: link }).catch(() => {}) }, 'Share…')),
      h('details', {},
        h('summary', { class: 'small' }, 'Your private manage link'),
        h('p', { class: 'muted small' }, 'This link is the key to edit the list. Bookmark it or keep it somewhere safe to manage the list from another device. Don’t share it.'),
        h('div', { class: 'copy-row' },
          h('input', { type: 'text', readonly: true, value: mine, 'aria-label': 'Manage link', onfocus: (e) => e.target.select() }),
          h('button', { type: 'button', onclick: () => copyText(mine, 'Manage link') }, 'Copy'))),
      !api.backend.shared && h('p', { class: 'notice small' },
        'Demo mode: this list is saved only in this browser, so the share link works only here. Set up Supabase or the self-hosted server to share for real (see README).'),
      h('label', { class: 'switch' }, spoilers, 'Show which items have been claimed (spoilers!)'));
  };

  const comments = (item) => {
    const reply = h('textarea', { placeholder: 'Reply to the question…', maxlength: 1000, rows: 1 }, drafts.get(item.id) || '');
    reply.addEventListener('input', () => drafts.set(item.id, reply.value));
    const send = h('button', { type: 'submit' }, 'Reply');
    const form = h('form', { class: 'comment-form' }, reply, send);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!reply.value.trim()) return;
      busy(send, async () => {
        try {
          const c = await api.replyComment(ctx, item.id, reply.value);
          item.comments.push(c); drafts.delete(item.id); render();
        } catch (err) { toastError(err); }
      });
    });
    return h('div', { class: 'comments' },
      h('div', { class: 'small muted' }, item.comments.length ? `Questions (${item.comments.length})` : 'No questions yet'),
      item.comments.map((c) => h('div', { class: `comment${c.is_owner ? ' owner' : ''}` },
        h('div', { class: 'who' }, c.is_owner ? 'You' : 'Anonymous', h('span', {}, timeAgo(c.created_at)), h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'link', title: 'Delete', 'aria-label': 'Delete comment', onclick: async () => {
            if (!confirm('Delete this comment?')) return;
            try { await api.deleteComment(ctx, c.id); item.comments = item.comments.filter((x) => x.id !== c.id); render(); }
            catch (err) { toastError(err); }
          } }, '✕')),
        h('div', { class: 'body' }, c.body))),
      item.comments.length > 0 && form);
  };

  const move = async (index, delta) => {
    const j = index + delta;
    if (j < 0 || j >= doc.items.length) return;
    const items = [...doc.items];
    [items[index], items[j]] = [items[j], items[index]];
    await persistOrder(items);
  };
  const persistOrder = async (items) => {
    const prev = doc.items;
    doc.items = items.map((it, i) => ({ ...it, position: i }));
    render();
    try { await api.reorderItems(ctx, doc.items.map((i) => i.id)); }
    catch (err) { doc.items = prev; render(); toastError(err); }
  };

  const itemCard = (item, index) => {
    if (editingId === item.id) {
      return itemForm({ api, ctx, item, onCancel: () => { editingId = null; render(); },
        onSave: async () => { editingId = null; await refresh(); render(); toast('Saved'); } });
    }
    const showClaims = store.showSpoilers(listId);
    const img = safeImg(api.resolveImage(item.image));
    const href = safeHref(item.url);
    const card = h('article', { class: 'card item', draggable: 'true', dataset: { id: item.id } },
      img ? h('img', { class: 'thumb', src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
          : h('div', { class: 'thumb placeholder', 'aria-hidden': 'true' }, '🎁'),
      h('div', {},
        h('div', { class: 'actions' },
          h('h3', {}, item.name),
          showClaims && h('span', { class: `badge${item.claimed ? ' claimed' : ''}` }, item.claimed ? '✓ Claimed' : 'Not claimed yet'),
          h('span', { class: 'spacer' }),
          h('button', { type: 'button', class: 'handle', title: 'Drag to reorder', 'aria-hidden': 'true', tabindex: '-1' }, '⠿')),
        href && h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, new URL(href).hostname.replace(/^www\./, ''), ' ↗'),
        item.notes && h('p', { class: 'notes' }, item.notes),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'link', onclick: () => { editingId = item.id; render(); } }, 'Edit'),
          h('button', { type: 'button', class: 'link', 'aria-label': 'Move up', disabled: index === 0, onclick: () => move(index, -1) }, '↑'),
          h('button', { type: 'button', class: 'link', 'aria-label': 'Move down', disabled: index === doc.items.length - 1, onclick: () => move(index, 1) }, '↓'),
          h('button', { type: 'button', class: 'link danger', onclick: async () => {
            if (!confirm(`Remove “${item.name}” from the list?`)) return;
            try { await api.deleteItem(ctx, item.id); doc.items = doc.items.filter((x) => x.id !== item.id); render(); }
            catch (err) { toastError(err); }
          } }, 'Remove')),
        comments(item)));

    // Desktop drag-and-drop reordering (touch devices use the arrows).
    card.addEventListener('dragstart', (e) => {
      if (e.target !== card) return;
      dragId = item.id; card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-wishlist-item', item.id);
    });
    card.addEventListener('dragend', () => { dragId = null; card.classList.remove('dragging'); });
    card.addEventListener('dragover', (e) => {
      if (!dragId || dragId === item.id) return;
      e.preventDefault(); card.classList.add('drop-target');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', (e) => {
      card.classList.remove('drop-target');
      if (!dragId || dragId === item.id) return;
      e.preventDefault();
      const items = doc.items.filter((x) => x.id !== dragId);
      const moved = doc.items.find((x) => x.id === dragId);
      items.splice(items.findIndex((x) => x.id === item.id) + (index > doc.items.findIndex((x) => x.id === dragId) ? 1 : 0), 0, moved);
      persistOrder(items);
    });
    return card;
  };

  function render() {
    root.dataset.occasion = doc.list.occasion;
    const header = editingList
      ? h('section', { class: 'card' }, h('h2', {}, 'Edit list details'),
          listDetailsForm({ list: doc.list, submitLabel: 'Save', onCancel: () => { editingList = false; render(); },
            onSubmit: async (f) => {
              doc = await api.updateList(ctx, f); editingList = false;
              store.rememberList({ list_id: listId, admin_key: adminKey, share_id: doc.list.share_id, title: doc.list.title, occasion: doc.list.occasion });
              render(); toast('Saved');
            } }))
      : h('div', {}, listHeader(doc.list),
          h('div', { class: 'actions' },
            h('button', { type: 'button', onclick: () => { editingList = true; render(); } }, 'Edit details'),
            h('a', { class: 'btn', href: `#/list/${doc.list.share_id}` }, 'Preview friends’ page'),
            h('span', { class: 'spacer' }),
            h('button', { type: 'button', class: 'link danger', onclick: async () => {
              if (!confirm('Delete this whole list? Friends’ links will stop working. This can’t be undone.')) return;
              try { await api.deleteList(ctx); store.forgetList(listId); toast('List deleted'); location.hash = '#/'; }
              catch (err) { toastError(err); }
            } }, 'Delete list')));

    const add = addOpen
      ? itemForm({ api, ctx, onCancel: () => { addOpen = false; render(); },
          onSave: async (saved) => { doc.items.push(saved); render(); toast(`Added “${saved.name}”`); root.querySelector('.item-form input')?.focus(); } })
      : h('button', { type: 'button', class: 'primary', onclick: () => { addOpen = true; render(); root.querySelector('.item-form input')?.focus(); } }, '+ Add an item');

    root.replaceChildren(
      header,
      h('div', { class: 'gap' }),
      shareBox(),
      h('h2', {}, `Items (${doc.items.length})`),
      h('div', { class: 'gap-below' }, add),
      doc.items.length
        ? h('div', { class: 'items' }, doc.items.map(itemCard))
        : h('div', { class: 'empty card' }, 'No items yet. Add the first thing you’d love to get.'));
  }

  addOpen = doc.items.length === 0;
  render();
  return poll(refresh, 30000);
}
