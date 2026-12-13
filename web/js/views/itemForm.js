// Add/edit form for a wishlist item: name, purchase link, image (drag & drop,
// click to browse, or paste), notes.
import { h, safeImg, toastError, busy } from '../ui.js';
import { messageFor } from '../errors.js';

export function itemForm({ api, ctx, item = null, onSave, onCancel }) {
  let image = item?.image || null; // stored value (data URL, https URL or /uploads/..)
  let pendingFile = null;          // a dropped file not uploaded yet
  let previewUrl = null;

  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const zone = h('div', { class: 'dropzone', tabindex: '0', role: 'button', 'aria-label': 'Add an image' });

  const renderZone = () => {
    zone.replaceChildren();
    const src = previewUrl || safeImg(api.resolveImage(image));
    if (src) {
      zone.append(
        h('img', { src, alt: 'Item image', referrerpolicy: 'no-referrer' }),
        h('button', { type: 'button', class: 'link remove', onclick: (e) => {
          e.stopPropagation(); setFile(null); image = null; renderZone();
        } }, 'Remove'));
    } else {
      zone.append(h('span', {}, 'Drop an image here, paste one, or click to choose'));
    }
  };
  const setFile = (file) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    pendingFile = file;
    previewUrl = file ? URL.createObjectURL(file) : null;
  };
  const acceptFile = (file) => {
    if (!file || !/^image\//.test(file.type)) { toastError(new Error('bad_image')); return; }
    setFile(file); renderZone();
  };

  zone.addEventListener('click', () => fileInput.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  fileInput.addEventListener('change', () => acceptFile(fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); }));
  ['dragleave', 'dragend'].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove('over')));
  zone.addEventListener('drop', (e) => {
    e.preventDefault(); zone.classList.remove('over');
    const file = [...(e.dataTransfer.files || [])].find((f) => /^image\//.test(f.type));
    if (file) return acceptFile(file);
    // An image dragged from another web page arrives as a URL: keep it as a link.
    const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n')[0].trim();
    if (/^https:\/\//i.test(url)) { setFile(null); image = url; renderZone(); }
    else toastError(new Error('bad_image'));
  });

  const name = h('input', { type: 'text', name: 'name', required: true, maxlength: 300, placeholder: 'e.g. Noise-cancelling headphones', value: item?.name || '' });
  const url = h('input', { type: 'url', name: 'url', maxlength: 2000, placeholder: 'https://…', value: item?.url || '' });
  const notes = h('textarea', { name: 'notes', maxlength: 2000, placeholder: 'Size, colour, model, “any brand is fine”…' }, item?.notes || '');
  const save = h('button', { type: 'submit', class: 'primary' }, item ? 'Save changes' : 'Add to list');

  const form = h('form', { class: 'card item-form', novalidate: true },
    h('h2', {}, item ? 'Edit item' : 'Add an item'),
    h('label', {}, 'Item name', name),
    h('label', {}, 'Link to buy it ', h('span', { class: 'hint' }, '(optional)'), url),
    h('label', {}, 'Picture ', h('span', { class: 'hint' }, '(optional)'), zone, fileInput),
    h('label', {}, 'Notes ', h('span', { class: 'hint' }, '(size, preferences…)'), notes),
    h('div', { class: 'actions' }, save, onCancel && h('button', { type: 'button', onclick: onCancel }, 'Cancel')));

  form.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => /^image\//.test(f.type));
    if (file) { e.preventDefault(); acceptFile(file); }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const link = url.value.trim();
    if (!name.value.trim()) { name.focus(); return toastError(new Error('name_required')); }
    if (link && !/^https?:\/\//i.test(link)) { url.focus(); return toastError(new Error('bad_url')); }
    busy(save, async () => {
      try {
        if (pendingFile) {
          save.textContent = 'Uploading picture…';
          image = await api.uploadImage(ctx, pendingFile);
          setFile(null);
        }
        const saved = await api.saveItem(ctx, { id: item?.id, name: name.value, url: link, image, notes: notes.value });
        await onSave(saved);
      } catch (err) {
        toastError(err);
        save.textContent = item ? 'Save changes' : 'Add to list';
      }
    });
  });

  renderZone();
  form.focusFirst = () => name.focus();
  return form;
}

export { messageFor };
