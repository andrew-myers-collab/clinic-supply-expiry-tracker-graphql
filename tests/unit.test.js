'use strict';
// Unit tests for dates, FEFO order, the CSV reader, and the store.
const test = require('node:test');
const assert = require('node:assert/strict');
const dates = require('../src/dates');
const { planUse, sortFefo } = require('../src/fefo');
const { parseCsv, parseCold } = require('../src/csv');
const store = require('../src/store');

const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const T = '2026-06-01';

test('parseDate: full dates, month form, and bad dates', () => {
  assert.equal(dates.parseDate('2024-02-29'), '2024-02-29');
  assert.equal(dates.parseDate(' 2026-02 ', true), '2026-02-28');
  assert.equal(dates.parseDate('2000-02', true), '2000-02-29');
  assert.equal(dates.parseDate('1900-02', true), '1900-02-28');
  for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '0000-01-01', '26-01-01', '2026-1-1']) {
    assert.equal(code(() => dates.parseDate(bad, true)), 'CSE004', bad);
  }
  assert.equal(code(() => dates.parseDate('2026-06')), 'CSE004'); // month form needs allowMonth
});

test('parseExpiry: none in any letter case gives null', () => {
  assert.equal(dates.parseExpiry('NONE'), null);
  assert.equal(dates.parseExpiry(' none '), null);
});

test('parseQty: whole numbers above 0 only', () => {
  assert.equal(dates.parseQty(' 12 '), 12);
  for (const bad of ['0', '-3', '1.5', 'x', '']) assert.equal(code(() => dates.parseQty(bad)), 'CSE005');
});

test('state: groups by the smallest window that fits', () => {
  assert.equal(dates.state('2026-05-31', T), 'EXPIRED');
  assert.equal(dates.state(T, T), 'TODAY');
  assert.equal(dates.state('2026-07-01', T), 'SOON30');
  assert.equal(dates.state('2026-07-02', T), 'SOON60');
  assert.equal(dates.state('2026-08-30', T), 'SOON90');
  assert.equal(dates.state('2026-08-31', T), 'OK');
  assert.equal(dates.state(null, T), 'NOEXP');
  assert.equal(dates.state('2026-06-10', T, [45, 14]), 'SOON14');
});

test('day counts and text cross year ends and leap days', () => {
  assert.equal(dates.daysLeft('2029-01-31', T), 975);
  assert.equal(dates.daysLeft('0099-01-02', '0099-01-01'), 1);
  assert.equal(dates.daysText('2026-06-02', T), '1 day left');
  assert.equal(dates.daysText('2026-05-31', T), 'expired 1 day ago');
  assert.equal(dates.fmtDate('2026-06-01', T), 'Jun 1');
  assert.equal(dates.fmtDate('2027-06-01', T), 'Jun 1, 2027');
  assert.equal(dates.fmtLong('2026-06-01'), 'Jun 01, 2026');
});

test('checkFar: 15 years, Feb 29 becomes Feb 28', () => {
  assert.equal(dates.addYears('2028-02-29', 15), '2043-02-28');
  assert.equal(code(() => dates.checkFar('2043-03-01', '2028-02-29')), 'CSE006');
  assert.equal(code(() => dates.checkFar('2043-03-01', '2028-02-29', true)), null);
});

const lot = (lotId, expiry, qty, received = '2026-01-01', lotCode = '') =>
  ({ lotId, expiry, qty, received, lotCode });

test('FEFO: expiry, then received, then lot code, then id; no expiry last; empty lots out', () => {
  const lots = [lot(1, null, 5), lot(2, '2027-01-01', 5, '2026-02-01'), lot(3, '2027-01-01', 5),
    lot(4, '2026-07-01', 0), lot(5, '2027-01-01', 5, '2026-01-01', 'A'), lot(6, '2026-12-01', 5)];
  assert.deepEqual(sortFefo(lots).map((l) => l.lotId), [6, 3, 5, 2, 1]);
});

test('planUse: skips expired lots, takes nothing when short', () => {
  const lots = [lot(1, '2026-05-01', 10), lot(2, '2026-06-01', 4), lot(3, '2026-09-01', 10)];
  const ok = planUse(lots, 6, T);
  assert.deepEqual(ok.taken.map((t) => [t.lot.lotId, t.qty]), [[2, 4], [3, 2]]);
  assert.equal(ok.expiredSkipped, 1);
  const short = planUse(lots, 15, T);
  assert.deepEqual([short.short, short.usable, short.taken.length], [true, 14, 0]);
});

test('parseCsv: quotes, CRLF, blank lines, and line numbers', () => {
  const recs = parseCsv('a,b\r\n\r\n"x, ""y""",z\n"two\nlines",w\rlast,"q"');
  assert.deepEqual(recs, [
    { line: 1, cells: ['a', 'b'] }, { line: 2, cells: [] }, { line: 3, cells: ['x, "y"', 'z'] },
    { line: 5, cells: ['two\nlines', 'w'] }, { line: 6, cells: ['last', 'q'] }]);
  assert.equal(code(() => parseCsv('"open\n')), 'CSE014');
});

test('parseCold: yes/no words and CSE011', () => {
  assert.equal(parseCold(' Y '), true);
  assert.equal(parseCold(''), false);
  assert.equal(code(() => parseCold('maybe')), 'CSE011');
});

test('store: add merges by item, lot code, and expiry; names ignore case and spaces', () => {
  const s = store.empty();
  const a = store.addLot(s, T, { item: ' Gauze   pads ', expiry: '2027-02', qty: 4, lot: 'G1' });
  const b = store.addLot(s, T, { item: 'GAUZE PADS', expiry: '2027-02-28', qty: 6, lot: 'G1' });
  const c = store.addLot(s, T, { item: 'gauze pads', expiry: 'none', qty: 1, lot: 'G1' });
  assert.deepEqual([a.merged, b.merged, c.merged, a.lotId === b.lotId], [false, true, false, true]);
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].name, 'Gauze pads');
  assert.equal(s.lots[0].qty, 10);
});

test('store: adjust needs a reason and a whole number; a failing move changes nothing', () => {
  const s = store.empty();
  store.addLot(s, T, { item: 'Tape', expiry: '2027-01-01', qty: 5 });
  assert.equal(code(() => store.adjustLot(s, T, 1, 0, 'count')), 'CSE005');
  assert.equal(code(() => store.adjustLot(s, T, 1, 2, ' ')), 'CSE003');
  assert.equal(code(() => store.adjustLot(s, T, 1, -9, 'count')), 'CSE013');
  assert.equal(code(() => store.adjustLot(s, T, 7, 1, 'count')), 'CSE007');
  store.adjustLot(s, T, 1, -2, 'count');
  assert.deepEqual(store.totals(s), { moveTotal: 3, lotTotal: 3, bad: 0 });
  assert.deepEqual(s.moves.map((m) => m.kind), ['receive', 'adjust']);
});

test('store: totals find a lot that differs from its moves', () => {
  const s = store.empty();
  store.addLot(s, T, { item: 'Tape', expiry: '2027-01-01', qty: 5 });
  s.lots[0].qty = 7;
  assert.deepEqual(store.totals(s), { moveTotal: 5, lotTotal: 7, bad: 1 });
});
