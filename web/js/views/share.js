// Friends & family view: see the list, claim ("Call dibs") or un-claim ("Release dibs")
// items, and ask anonymous questions. No accounts; this browser keeps a
// random token per claim so only the person who claimed can undo it.
import { h, toast, toastError, busy, safeHref, safeImg, listHeader, timeAgo, poll, formatDate, mount } from '../ui.js';
import { messageFor } from '../errors.js';

export async function renderShare(root, { api, store, shareId }) {
  let doc;
  let hideClaimed = false;
  const drafts = new Map();
  const open = new Set(); // items whose question box is open

  try {
    doc = await api.getSharedList(shareId);
  } catch (err) {
    root.replaceChildren(h('div', { class: 'card error-box' }, h('h1', {}, "Can't open this list"), h('p', {}, messageFor(err))));
    return () => {};
  }
  document.title = `${doc.list.title} · Dibs on This`;
  const owner = doc.list.owner_name || 'The list owner';
  // The creator previewing their own list (from this device) doesn't see claims
  // unless they opted into spoilers on the manage page.
  const ownEntry = store.myLists().find((l) => l.share_id === shareId);
  const ownerPreview = !!ownEntry && !store.showSpoilers(ownEntry.list_id);

  const refresh = async () => {
    try {
      const next = await api.getSharedList(shareId);
      if (JSON.stringify(next) !== JSON.stringify(doc)) { doc = next; render(); }
    } catch { /* keep showing what we have */ }
  };

  const claimArea = (item) => {
    if (ownerPreview) return h('button', { type: 'button', class: 'primary', disabled: true }, 'Call dibs');
    const mine = store.claimToken(item.id);
    if (item.claimed && mine) {
      return h('div', { class: 'actions' },
        h('span', { class: 'status ok' }, '✓ You called dibs'),
        h('button', { type: 'button', class: 'link', onclick: (e) => busy(e.currentTarget, async () => {
          try { await api.unclaimItem(shareId, item.id, mine); store.dropClaim(item.id); item.claimed = false; render(); toast('Dibs released'); }
          catch (err) { toastError(err); await refresh(); }
        }) }, 'Release dibs'));
    }
    if (item.claimed) return h('span', { class: 'status' }, 'Dibs taken');
    return h('button', { type: 'button', class: 'primary', onclick: (e) => busy(e.currentTarget, async () => {
      if (!confirm(`Call dibs on “${item.name}”? Others will see that dibs are taken, but not by whom.`)) return;
      const tok = store.newClaimToken();
      try {
        await api.claimItem(shareId, item.id, tok);
        store.saveClaim(item.id, tok); item.claimed = true; render(); toast('You called dibs. Thank you!');
      } catch (err) { toastError(err); await refresh(); }
    }) }, 'Call dibs');
  };

  const questions = (item) => {
    const box = h('textarea', { placeholder: `Ask ${owner === 'The list owner' ? 'the list owner' : owner} about this item…`, maxlength: 1000 }, drafts.get(item.id) || '');
    box.addEventListener('input', () => drafts.set(item.id, box.value));
    const send = h('button', { type: 'submit' }, 'Send');
    const form = h('form', { class: 'comment-form' }, box, send);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!box.value.trim()) return;
      busy(send, async () => {
        try {
          const c = await api.addComment(shareId, item.id, box.value);
          item.comments.push(c); drafts.delete(item.id); render(); toast('Question sent anonymously');
        } catch (err) { toastError(err); }
      });
    });
    const isOpen = open.has(item.id) || item.comments.length > 0;
    return h('div', { class: 'comments' },
      item.comments.map((c) => h('div', { class: `comment${c.is_owner ? ' owner' : ''}` },
        h('div', { class: 'who' }, c.is_owner ? owner : 'Anonymous', h('span', {}, timeAgo(c.created_at))),
        h('div', { class: 'body' }, c.body))),
      isOpen
        ? h('div', {}, form, h('p', { class: 'muted small' }, `Your name isn’t shown. ${owner} can read questions, so keep surprises vague.`))
        : h('button', { type: 'button', class: 'link', onclick: () => { open.add(item.id); render(); root.querySelector(`[data-id="${item.id}"] textarea`)?.focus(); } }, 'Ask a question anonymously'));
  };

  const itemCard = (item) => {
    const img = safeImg(api.resolveImage(item.image));
    const href = safeHref(item.url);
    const dim = !ownerPreview && item.claimed && !store.claimToken(item.id);
    return h('article', { class: `card item${dim ? ' claimed' : ''}`, dataset: { id: item.id } },
      img ? h('img', { class: 'thumb', src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })
          : h('div', { class: 'thumb placeholder', 'aria-hidden': 'true' }, '🎁'),
      h('div', {},
        h('h3', {}, item.name),
        href && h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'View or buy at ', new URL(href).hostname.replace(/^www\./, ''), ' ↗'),
        item.notes && h('p', { class: 'notes' }, item.notes),
        h('div', { class: 'gap-small' }, claimArea(item)),
        questions(item)));
  };

  function render() {
    root.dataset.occasion = doc.list.occasion;
    const total = doc.items.length;
    const taken = ownerPreview ? 0 : doc.items.filter((i) => i.claimed).length;
    const hide = h('input', { type: 'checkbox', checked: hideClaimed });
    hide.addEventListener('change', () => { hideClaimed = hide.checked; render(); });
    const visible = doc.items.filter((i) => ownerPreview || !hideClaimed || !i.claimed || store.claimToken(i.id));
    mount(root,
      ownerPreview && h('div', { class: 'notice small' },
        'This is your list as friends see it. Dibs are hidden from you. ',
        h('a', { href: `#/manage/${ownEntry.list_id}/${ownEntry.admin_key}` }, 'Back to editing')),
      listHeader(doc.list),
      !ownerPreview && h('div', { class: 'notice small' },
        `Picking something? Tap “Call dibs” so nobody else buys it too. ${owner} won’t see which items have dibs.`),
      h('div', { class: 'actions gap-below' },
        h('span', { class: 'muted' }, ownerPreview ? `${total} item${total === 1 ? '' : 's'}` : `${total} item${total === 1 ? '' : 's'} · ${taken} with dibs taken`),
        h('span', { class: 'spacer' }),
        !ownerPreview && h('label', { class: 'switch' }, hide, 'Hide items with dibs taken')),
      visible.length
        ? h('div', { class: 'items' }, visible.map(itemCard))
        : h('div', { class: 'empty card' }, total ? 'Dibs taken on everything!' : 'Nothing on this list yet. Check back soon.'),
      doc.list.delete_on && h('p', { class: 'muted small center gap' }, `This list will be removed on ${formatDate(doc.list.delete_on)}.`));
  }

  render();
  return poll(refresh, 20000);
}
