'use strict';
// Dates are ISO strings "YYYY-MM-DD". They sort as text and convert to day numbers for counts.
const { CseError } = require('./errors');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEFAULT_WINDOWS = [30, 60, 90];
const FAR_YEARS = 15;

const pad = (n, w = 2) => String(n).padStart(w, '0');
const iso = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const parts = (s) => s.split('-').map(Number);

function lastDay(y, m) {
  return [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30,
    31, 31, 30, 31, 30, 31][m - 1];
}

function valid(y, m, d) {
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m);
}

// Read YYYY-MM-DD. With allowMonth, YYYY-MM means the last day of that month.
function parseDate(text, allowMonth = false) {
  const s = String(text).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m && valid(+m[1], +m[2], +m[3])) return iso(+m[1], +m[2], +m[3]);
  m = allowMonth && !m ? /^(\d{4})-(\d{2})$/.exec(s) : null;
  if (m && valid(+m[1], +m[2], 1)) return iso(+m[1], +m[2], lastDay(+m[1], +m[2]));
  const want = allowMonth ? 'YYYY-MM-DD or YYYY-MM' : 'YYYY-MM-DD';
  throw new CseError('CSE004', `'${s}' is not a real calendar date. Write it as ${want}.`);
}

// Return an ISO date, or null for "none" (an item with no expiry).
function parseExpiry(value) {
  if (value == null || String(value).trim().toLowerCase() === 'none') return null;
  return parseDate(value, true);
}

function parseQty(value) {
  const s = String(value).trim();
  if (!/^\d+$/.test(s) || Number(s) <= 0) {
    throw new CseError('CSE005', `The quantity '${s}' must be a whole number greater than 0.`);
  }
  return Number(s);
}

function addYears(d, years) {
  const [y, m, day] = parts(d);
  return iso(y + years, m, Math.min(day, lastDay(y + years, m)));
}

function checkFar(expiry, today, confirm = false) {
  if (!confirm && expiry > addYears(today, FAR_YEARS)) {
    throw new CseError('CSE006', `The expiry date ${expiry} is more than ${FAR_YEARS} years away. ` +
      'Check for a typing error. Add --confirm-far if the date is right.');
  }
}

function dayNumber(d) {
  const [y, m, day] = parts(d);
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, day); // no 1900 offset for years below 100
  return Math.round(t.getTime() / 86400000);
}

const daysLeft = (expiry, today) => dayNumber(expiry) - dayNumber(today);
const isExpired = (expiry, today) => expiry != null && expiry < today;

// EXPIRED, TODAY, SOON<n> (smallest window that fits), OK, or NOEXP.
function state(expiry, today, windows = DEFAULT_WINDOWS) {
  if (expiry == null) return 'NOEXP';
  const n = daysLeft(expiry, today);
  if (n < 0) return 'EXPIRED';
  if (n === 0) return 'TODAY';
  const w = [...windows].sort((a, b) => a - b).find((x) => n <= x);
  return w === undefined ? 'OK' : `SOON${w}`;
}

const days = (n) => (n === 1 ? '1 day' : `${n} days`);

function daysText(expiry, today) {
  if (expiry == null) return 'no expiry';
  const n = daysLeft(expiry, today);
  if (n < 0) return `expired ${days(-n)} ago`;
  return n === 0 ? 'expires today' : `${days(n)} left`;
}

function fmtLong(d) {
  const [y, m, day] = parts(d);
  return `${MONTHS[m - 1]} ${pad(day)}, ${y}`;
}

// Short date. The year is left out when it is the current year.
function fmtDate(d, today) {
  if (d == null) return 'no expiry';
  const [y, m, day] = parts(d);
  const s = `${MONTHS[m - 1]} ${day}`;
  return y === parts(today)[0] ? s : `${s}, ${y}`;
}

function localToday() {
  const t = new Date();
  return iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

module.exports = {
  DEFAULT_WINDOWS, parseDate, parseExpiry, parseQty, addYears, checkFar, daysLeft, isExpired,
  state, daysText, fmtLong, fmtDate, localToday,
};
