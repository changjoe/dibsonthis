// UI smoke test: runs the real front-end modules inside jsdom against a live
// self-hosted server. Needs jsdom: npm install, then npm run test:ui
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const repo = path.resolve(process.argv[2] || path.join(path.dirname(new URL(import.meta.url).pathname), '..'));
const { createServer } = await import(path.join(repo, 'server/server.js'));
const server = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wlui-')), rateLimitPerMin: 1000 });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const html = fs.readFileSync(path.join(repo, 'web/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: `${base}/`, pretendToBeVisual: true });
const w = dom.window;
const errors = [];
w.addEventListener('error', (e) => errors.push(e.error || e.message));
process.on('unhandledRejection', (e) => errors.push(e));
let confirmAnswer = true;
w.confirm = () => confirmAnswer;
w.scrollTo = () => {};
for (const k of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'Node', 'HTMLElement', 'Event', 'FileReader', 'Image', 'confirm', 'history']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
}
Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true });
w.WISHLIST_CONFIG = { backend: 'server', serverUrl: base };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => w.document.querySelector(s);
const $$ = (s) => [...w.document.querySelectorAll(s)];
const text = () => $('#app').textContent;
// No stray false/null/undefined rendered as text (from `cond && h(...)`).
const assertNoStrayText = (where) => {
  for (const n of $('#app').childNodes) {
    if (n.nodeType === 3 && /^(false|null|undefined)$/.test(n.textContent.trim())) {
      throw new Error(`stray "${n.textContent.trim()}" text on ${where}`);
    }
  }
};
async function until(fn, msg, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await sleep(20); }
  throw new Error(`timeout: ${msg}\n--- page ---\n${text().slice(0, 800)}`);
}
const go = async (hash) => { w.location.hash = hash; await sleep(10); };
const fill = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
const submit = (form) => form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
const button = (label) => $$('button, a.btn').find((b) => b.textContent.trim() === label);

await import(path.join(repo, 'web/js/app.js'));
await until(() => text().includes('Start a new list'), 'home renders');
assertNoStrayText('home');

assert.equal(w.document.title, 'Dibs on This');
assert.ok(text().includes('Make a list. Share a link. Call dibs.'), 'tagline');
assert.ok(button('Make a list'), 'create button');

// Create a list. The form explains automatic deletion and updates it with the date.
const form = $('form');
assert.match($('.retention').textContent, /deleted automatically on .* 3 months after it’s created/);
fill(form.querySelector('[name=title]'), 'Joe’s Birthday');
form.querySelector('[name=occasion]').value = 'birthday';
fill(form.querySelector('[name=owner_name]'), 'Joe');
fill(form.querySelector('[name=event_date]'), '2027-03-01');
assert.match($('.retention').textContent, /deleted automatically on .*April 1, 2027, a month after its date/);
fill(form.querySelector('[name=creator_email]'), 'not-an-email');
submit(form);
await sleep(50);
assert.equal(w.location.hash, '', 'bad email blocks creation');
assert.match($('#toasts').textContent, /email address looks wrong/);
fill(form.querySelector('[name=creator_email]'), 'joe@example.com');
submit(form);
await until(() => w.location.hash.startsWith('#/manage/'), 'navigates to manage');
await until(() => text().includes('Share with friends'), 'manage renders');
assertNoStrayText('manage (fresh)');
// The creator link comes first, with an email button prefilled for the address given.
assert.ok($('.creator-link.fresh'), 'fresh creator link card');
assert.equal($('#app').firstElementChild, $('.creator-link'));
const mail = button('Email it to joe@example.com');
assert.ok(mail, 'email button');
const href = mail.getAttribute('href');
assert.ok(href.startsWith('mailto:joe%40example.com?subject='));
assert.ok(decodeURIComponent(href).includes(w.location.href), 'mail body has the creator link');
assert.ok(decodeURIComponent(href).includes('deleted automatically on'), 'mail body has the deletion date');
assert.equal($('input[aria-label="Creator link"]').value, w.location.href);
assert.ok(text().includes('deleted automatically on') && text().includes('a month after its date'));
button('I’ve saved it').click();
await until(() => !$('.creator-link.fresh') && $('.creator-link'), 'creator link card stays, not highlighted');
assertNoStrayText('manage');
assert.ok(button('Email it to myself'));
assert.equal($('#app').dataset.occasion, 'birthday');
const manageHash = w.location.hash;

// Add two items (form is open on an empty list).
for (const [name, link, notes] of [['Headphones', 'https://example.com/hp', 'Black, over-ear'], ['Wool socks', '', 'Size L']]) {
  await until(() => $('.item-form'), 'item form open');
  const f = $('.item-form');
  fill(f.querySelector('[name=name]'), name);
  fill(f.querySelector('[name=url]'), link);
  fill(f.querySelector('[name=notes]'), notes);
  submit(f);
  await until(() => $$('.item h3').some((h) => h.textContent === name), `item ${name} added`);
}
// Bad link is refused client-side.
fill($('.item-form [name=name]'), 'Bad');
fill($('.item-form [name=url]'), 'javascript:alert(1)');
submit($('.item-form'));
await sleep(100);
assert.ok(!$$('.item h3').some((h) => h.textContent === 'Bad'));
assert.match($('#toasts').textContent, /http/);
button('Cancel').click();

// Reorder with the arrow buttons.
$$('.item')[1].querySelector('[aria-label="Move up"]').click();
await until(() => $$('.item h3')[0].textContent === 'Wool socks', 'reordered');
assert.ok(!text().includes('Dibs taken'), 'no spoilers by default');

assert.ok(button('Share my list'), 'share button');
const shareLink = $('input[aria-label="Share link"]').value;
const shareHash = shareLink.slice(shareLink.indexOf('#'));

// Owner previewing their own share page doesn't see claims.
await go(shareHash);
await until(() => text().includes('as friends see it'), 'owner preview notice');
assertNoStrayText('owner preview');

// Become a friend: a different browser has no "mine" entries.
const mine = Object.keys(w.localStorage).filter((k) => k.startsWith('wishlist:mine'));
const saved = mine.map((k) => [k, w.localStorage.getItem(k)]);
mine.forEach((k) => w.localStorage.removeItem(k));
await go('#/');
await go(shareHash);
await until(() => text().includes('Call dibs'), 'friend view renders');
assertNoStrayText('friend view');
assert.ok(text().includes('This list will be removed on'), 'friends see the deletion date');
assert.ok(text().includes('Joe’s Birthday') && text().includes('Joe\'s wishlist'));
assert.ok(text().includes('0 with dibs taken'));
const hpCard = () => $$('.item').find((c) => c.querySelector('h3').textContent === 'Headphones');
hpCard().querySelector('button.primary').click();
await until(() => hpCard().textContent.includes('You called dibs'), 'claimed');
assert.ok(text().includes('1 with dibs taken'));
// Ask a question.
button('Ask a question anonymously').click();
await until(() => $('.comment-form textarea'), 'question box');
fill($('.comment-form textarea'), 'Which colour?');
submit($('.comment-form'));
await until(() => text().includes('Which colour?'), 'question posted');
// Undo, then re-claim.
button('Release dibs').click();
await until(() => hpCard().textContent.includes('Call dibs'), 'unclaimed');
hpCard().querySelector('button.primary').click();
await until(() => hpCard().textContent.includes('You called dibs'), 'claimed again');

// A second friend (no claim token) sees it as taken.
const claims = Object.keys(w.localStorage).filter((k) => k.startsWith('wishlist:claims'));
const savedClaims = claims.map((k) => [k, w.localStorage.getItem(k)]);
claims.forEach((k) => w.localStorage.removeItem(k));
await go('#/');
await go(shareHash);
await until(() => text().includes('Dibs taken'), 'second friend sees claim');
$$('.switch input')[0].click();
await until(() => !$$('.item h3').some((h) => h.textContent === 'Headphones'), 'hide claimed works');
savedClaims.forEach(([k, v]) => w.localStorage.setItem(k, v));

// Back to the creator: reply to the question, spoiler toggle.
saved.forEach(([k, v]) => w.localStorage.setItem(k, v));
await go(manageHash);
await until(() => text().includes('Which colour?'), 'creator sees question');
assert.ok(!text().includes('✓ Dibs taken'));
fill($('.comment-form textarea'), 'Black please');
submit($('.comment-form'));
await until(() => text().includes('Black please'), 'reply posted');
$$('.switch input').at(-1).click();
await until(() => text().includes('✓ Dibs taken'), 'spoilers shown when toggled');

// Edit list details.
button('Edit details').click();
await until(() => $('form [name=title]'), 'edit form');
fill($('form [name=title]'), 'Joe turns 40');
submit($('form'));
await until(() => $('h1')?.textContent === 'Joe turns 40', 'title updated');

// Home lists it; delete the list.
await go('#/');
await until(() => text().includes('Your lists on this device') && text().includes('Joe turns 40'), 'home lists my list');
assertNoStrayText('home with lists');
await go(manageHash);
await until(() => button('Delete list'), 'manage again');
button('Delete list').click();
await until(() => w.location.hash === '#/', 'back home after delete');
await go(shareHash);
await until(() => text().includes("Can't open this list"), 'deleted list is gone');

// Bad manage key.
await go(manageHash.replace(/[0-9a-f]{6}$/, '000000'));
await until(() => text().includes("Can't open this list"), 'bad key handled');

server.close();
if (errors.length) { console.error(errors); process.exit(1); }
console.log('UI smoke test passed');
process.exit(0);
