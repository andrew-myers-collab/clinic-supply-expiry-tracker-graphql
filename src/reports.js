'use strict';
// Reports. Each function returns rows and the text lines of the original tool. No writes here.
const { CseError } = require('./errors');
const { DEFAULT_WINDOWS, daysLeft, daysText, fmtDate, fmtLong, isExpired, state } = require('./dates');
const { cmp, sortFefo } = require('./fefo');
const { lots: allLots, totals } = require('./store');

const CLOSING = 'This list shows dates only. A supply lead decides what to do with each item.';

// Align every column but the last one with two spaces between columns.
function table(rows) {
  if (rows.length === 0) return [];
  const widths = rows[0].slice(0, -1).map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i < widths.length ? c.padEnd(widths[i]) : c))
    .join('  ').trimEnd());
}

const where = (l) => [`lot ${l.lotCode || '-'}`, `shelf ${l.shelf || '-'}`];

function lotRow(l, today) {
  return { lotId: l.lotId, item: l.name, lotCode: l.lotCode, shelf: l.shelf, qty: l.qty,
    expiry: l.expiry, daysLeft: l.expiry == null ? null : daysLeft(l.expiry, today), cold: l.cold };
}

function windowsOf(list) {
  const w = [...new Set(list)].sort((a, b) => a - b);
  if (w.length === 0 || w[0] <= 0) {
    throw new CseError('CSE005', `The windows '${list.join(',')}' must be whole numbers like 30,60,90.`);
  }
  return w;
}

// Groups EXPIRED, TODAY, SOON<w>, in that order. onlyExpired keeps the first group only.
function expiring(st, today, windowList = DEFAULT_WINDOWS, onlyExpired = false) {
  const windows = onlyExpired ? DEFAULT_WINDOWS : windowsOf(windowList);
  const order = onlyExpired ? ['EXPIRED'] : ['EXPIRED', 'TODAY', ...windows.map((w) => `SOON${w}`)];
  const lots = allLots(st).filter((l) => l.expiry != null);
  const rows = order.flatMap((group) => lots
    .filter((l) => state(l.expiry, today, windows) === group)
    .sort((a, b) => cmp(a.expiry, b.expiry) || cmp(a.name, b.name) || cmp(a.lotCode, b.lotCode))
    .map((l) => ({ group, ...lotRow(l, today) })));
  const expiredCount = rows.filter((r) => r.group === 'EXPIRED').length;
  const what = onlyExpired ? 'expired' : `expired or expiring within ${windows.at(-1)} days`;
  const lines = rows.length === 0 ? [`Nothing is ${what}.`] : table(rows.map((r) =>
    [r.group, r.item, ...where(r), String(r.qty),
      daysText(r.expiry, today) + (r.cold ? '  COLD' : '')]));
  return { rows, expiredCount, exitCode: expiredCount ? 1 : 0,
    header: `Clinic supplies, today ${fmtLong(today)}`, lines, closing: CLOSING };
}

// Per item: lots in date with stock, in FEFO order. Items with one such lot are left out.
function compareSets(st, today) {
  const byItem = new Map();
  for (const l of sortFefo(allLots(st))) {
    if (!isExpired(l.expiry, today)) byItem.set(l.name, [...(byItem.get(l.name) ?? []), l]);
  }
  return new Map([...byItem].filter(([, ls]) => ls.length > 1));
}

const expires = (l, today) =>
  (l.expiry == null ? 'no expiry' : `expires ${fmtDate(l.expiry, today)} (${daysText(l.expiry, today)})`);

// Rows sorted by shelf, then item. FEFO marks compare lots on every shelf.
function useFirst(st, today, shelf = null) {
  const rows = [];
  for (const [name, ls] of compareSets(st, today)) {
    ls.forEach((l, i) => {
      if (shelf != null && l.shelf.toLowerCase() !== shelf.trim().toLowerCase()) return;
      const useSoon = l.expiry != null && daysLeft(l.expiry, today) <= 30;
      rows.push({ key: [l.shelf, name, i], row: { mark: i === 0 ? 'USE_FIRST' : 'LATER', useSoon,
        ...lotRow(l, today) } });
    });
  }
  rows.sort((a, b) => cmp(a.key[0], b.key[0]) || cmp(a.key[1], b.key[1]) || a.key[2] - b.key[2]);
  const lines = rows.length === 0
    ? [`No item${shelf != null ? ` on shelf ${shelf}` : ''} has more than one lot to compare.`]
    : table(rows.map(({ row: r }) => [r.mark === 'USE_FIRST' ? 'USE FIRST' : 'LATER', r.item,
      ...where(r), String(r.qty),
      expires(r, today) + (r.useSoon ? '  USE SOON' : '') + (r.cold ? '  COLD' : '')]));
  return { rows: rows.map((r) => r.row), header: `Use-first list, today ${fmtLong(today)}`, lines };
}

// One line per item: which lot to use before which.
function useFirstSummary(st, today) {
  const sets = compareSets(st, today);
  const items = [...sets.keys()].sort(cmp).map((name) => ({ item: name,
    lots: sets.get(name).map((l) => ({ lotId: l.lotId, lotCode: l.lotCode, expiry: l.expiry })) }));
  const lines = items.map((it) => `USE FIRST  ${it.item}: ` + it.lots
    .map((l) => `lot ${l.lotCode || '-'} (${fmtDate(l.expiry, today)})`).join(' before '));
  return { items, lines };
}

// Total and lots per item, then the check that lot quantities match the move log.
function stock(st, today) {
  const byItem = new Map();
  for (const l of allLots(st, { includeEmpty: true })) byItem.set(l.name, [...(byItem.get(l.name) ?? []), l]);
  const items = [...byItem.keys()].sort(cmp).map((name) => {
    const have = sortFefo(byItem.get(name));
    return { name, unit: byItem.get(name)[0].unit, total: have.reduce((s, l) => s + l.qty, 0),
      lotCount: have.length, lots: have.map((l) => ({ lotId: l.lotId, lotCode: l.lotCode,
        shelf: l.shelf, qty: l.qty, expiry: l.expiry, cold: l.cold })) };
  });
  const lines = items.flatMap((it) => [
    `${it.name}: ${it.total} ${it.unit}, ${it.lotCount} ${it.lotCount === 1 ? 'lot' : 'lots'}`,
    ...it.lots.map((l) => `  id ${l.lotId}  lot ${l.lotCode || '-'}  shelf ${l.shelf || '-'}  ` +
      `qty ${l.qty}  ${expires(l, today)}` + (l.cold ? '  COLD' : ''))]);
  const t = totals(st);
  const consistent = t.moveTotal === t.lotTotal && t.bad === 0;
  lines.push(`Total in stock: ${t.lotTotal}.`, consistent
    ? 'Check: the move log matches the lot quantities.'
    : 'CSE010: The move log does not match the lot quantities.');
  return { items, totalQty: t.lotTotal, moveTotal: t.moveTotal, mismatchedLots: t.bad, consistent,
    exitCode: consistent ? 0 : 1, lines };
}

module.exports = { CLOSING, expiring, useFirst, useFirstSummary, stock };
