// When a list is deleted automatically. One rule, shared by the browser, the
// in-browser backend and the self-hosted server; supabase/schema.sql
// (_wl_delete_on) implements the same rule in SQL.
//
//   * list has a date:  one month after that date
//   * no date:          three months after the list was created
//   * never sooner than tomorrow (so setting a past date can't delete a list at once)
//
// Dates are calendar days in UTC ("YYYY-MM-DD"). A list stops opening on its
// delete_on day and is purged soon after.
export const MONTHS_AFTER_DATE = 1;
export const MONTHS_WITHOUT_DATE = 3;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const ymd = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

// Same as Postgres `date + interval 'n months'`: clamps to the end of the month.
export function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return ymd(ny, nm + 1, Math.min(d, last));
}
export function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}
export const utcToday = (now = new Date()) => now.toISOString().slice(0, 10);

export function deleteOn({ createdAt, eventDate, now = new Date() }) {
  const base = eventDate
    ? addMonths(eventDate, MONTHS_AFTER_DATE)
    : addMonths(new Date(createdAt ?? now).toISOString().slice(0, 10), MONTHS_WITHOUT_DATE);
  const floor = addDays(utcToday(now), 1);
  return base > floor ? base : floor;
}
export const isExpired = (day, now = new Date()) => !day || day <= utcToday(now);
