export class ApiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const MESSAGES = {
  forbidden: "This creator link isn't valid. Check you copied the whole link.",
  not_found: "This list or item doesn't exist any more. Lists are deleted automatically a while after their date.",
  already_claimed: 'Someone else just called dibs on this one.',
  not_your_claim: 'Dibs on this item were called from a different browser, so they can only be released there.',
  title_required: 'Give the list a name.',
  name_required: 'Give the item a name.',
  body_required: 'Write something first.',
  bad_url: 'Links need to start with http:// or https://.',
  bad_image: "That image couldn't be used. Try a JPG, PNG, WebP or GIF.",
  bad_date: 'That date looks wrong.',
  too_many_items: 'This list has reached 500 items.',
  too_many_comments: 'This item has too many questions already.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  payload_too_large: 'That image is too large.',
  network: "Couldn't reach the server. Check your connection.",
  config_missing: 'The app is not configured yet. See README: config.js.',
  bad_email: 'That email address looks wrong.',
  storage_full: "This browser's storage is full. Remove some images or use a smaller one.",
};

export function messageFor(err) {
  const code = err && (err.code || err.message);
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (code && /_too_long$/.test(code)) return 'That text is too long.';
  if (code && /invalid input syntax for type uuid/.test(code)) return MESSAGES.not_found;
  return 'Something went wrong. Please try again.';
}
