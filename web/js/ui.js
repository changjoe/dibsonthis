// Tiny DOM helpers. All user-supplied text goes through textContent and every
// URL through safeHref/safeImg, so stored content can't inject markup.
import { messageFor } from './errors.js';
import { deleteOn, MONTHS_AFTER_DATE, MONTHS_WITHOUT_DATE } from './retention.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Replace an element's content, skipping false/null/undefined children
// (so `cond && h(...)` can be passed directly, as with h()).
export function mount(root, ...children) {
  root.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

export function safeHref(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

export function safeImg(src) {
  if (!src) return null;
  if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(src)) return src;
  if (src.startsWith('/uploads/')) return src;
  try {
    const u = new URL(src, location.href);
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.origin === location.origin) ? u.href : null;
  } catch { return null; }
}

export function toast(msg, { error = false, ms = 3500 } = {}) {
  const el = h('div', { class: `toast${error ? ' error' : ''}` }, msg);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), ms);
}
export const toastError = (err) => { console.error(err); toast(messageFor(err), { error: true, ms: 5000 }); };

// Disable a button while an async action runs.
export async function busy(button, fn) {
  const prev = button?.disabled;
  if (button) button.disabled = true;
  try { return await fn(); } finally { if (button) button.disabled = prev; }
}

export async function copyText(text, label = 'Link') {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} copied`);
  } catch {
    toast('Copy failed. Select the text and copy it manually.', { error: true });
  }
}

export const OCCASIONS = [
  ['birthday', '🎂 Birthday'], ['christmas', '🎄 Christmas'], ['hanukkah', '🕎 Hanukkah'],
  ['wedding', '💍 Wedding'], ['baby', '🍼 Baby shower'], ['anniversary', '💝 Anniversary'],
  ['graduation', '🎓 Graduation'], ['other', '🎁 Other'],
];
export const occasionLabel = (v) => (OCCASIONS.find(([k]) => k === v) || OCCASIONS.at(-1))[1];

export function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
}
export function countdown(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(y, m - 1, d) - today) / 86400000);
  if (days > 1) return `in ${days} days`;
  if (days === 1) return 'tomorrow';
  if (days === 0) return 'today!';
  return 'passed';
}
export function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function listHeader(list) {
  const who = list.owner_name ? `${list.owner_name}'s wishlist` : null;
  return h('div', { class: 'hero' },
    who && h('div', { class: 'muted' }, who),
    h('h1', {}, list.title),
    h('div', { class: 'meta' },
      h('span', { class: 'chip' }, occasionLabel(list.occasion)),
      list.event_date && h('span', { class: 'muted' }, `${formatDate(list.event_date)} · ${countdown(list.event_date)}`)),
    list.description && h('p', { class: 'description' }, list.description));
}

// Plain-words explanation of automatic deletion, for the create/edit form.
export function retentionText({ createdAt, eventDate }) {
  const on = formatDate(deleteOn({ createdAt, eventDate }));
  return eventDate
    ? `This list will be deleted automatically on ${on}, ${MONTHS_AFTER_DATE === 1 ? 'a month' : `${MONTHS_AFTER_DATE} months`} after its date.`
    : `This list will be deleted automatically on ${on}, ${MONTHS_WITHOUT_DATE} months after it’s created. Add a date and it’s deleted a month after that date instead.`;
}

// Re-render on an interval and when the tab regains focus, but never while the
// user is typing (so polling can't wipe a half-written comment).
export function poll(fn, ms) {
  let stopped = false;
  const tick = () => {
    if (stopped || document.hidden) return;
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    fn();
  };
  const id = setInterval(tick, ms);
  const onVis = () => !document.hidden && tick();
  document.addEventListener('visibilitychange', onVis);
  return () => { stopped = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
}
