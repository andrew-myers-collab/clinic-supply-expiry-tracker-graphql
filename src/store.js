'use strict';
// JSON file store: items, lots, and moves. Each lot quantity equals the sum of its moves.
// Callers load a fresh state, change it, and save it only when no rule fails.
const fs = require('node:fs');
const { CseError } = require('./errors');
const { parseQty, parseExpiry, checkFar, isExpired } = require('./dates');
const { planUse } = require('./fefo');

const empty = () => ({ items: [], lots: [], moves: [] });

function load(path) {
  if (!fs.existsSync(path)) return empty();
  try {
    const s = JSON.parse(fs.readFileSync(path, 'utf8'));
    return { items: s.items ?? [], lots: s.lots ?? [], moves: s.moves ?? [] };
  } catch (e) {
    throw new CseError('CSE014', `Cannot use the file: ${e.message}`);
  }
}

function save(path, state) {
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, path); // replace in one step, so a crash leaves the old file
}

// Item names match without letter case (ASCII only) after spaces are collapsed.
const clean = (s) => String(s).split(/\s+/).filter(Boolean).join(' ');
const fold = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const nextId = (rows) => rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;

// Lots joined with their item, in lot id order. Empty lots only on request.
function lots(state, { itemId = null, includeEmpty = false } = {}) {
  const items = new Map(state.items.map((i) => [i.id, i]));
  return state.lots
    .filter((l) => (itemId == null || l.itemId === itemId) && (includeEmpty || l.qty > 0))
    .sort((a, b) => a.id - b.id)
    .map((l) => ({ lotId: l.id, itemId: l.itemId, name: items.get(l.itemId).name,
      unit: items.get(l.itemId).unit, lotCode: l.lotCode, expiry: l.expiry, received: l.received,
      qty: l.qty, shelf: l.shelf, cold: l.cold }));
}

const itemByName = (state, name) => state.items.find((i) => fold(i.name) === fold(name));

function findItem(state, name) {
  const n = clean(name);
  const item = itemByName(state, n);
  if (!item) throw new CseError('CSE009', `There is no item named '${n}'. Check the name with: stock`);
  return item;
}

function getLot(state, lotId) {
  const lot = lots(state, { includeEmpty: true }).find((l) => l.lotId === lotId);
  if (!lot) throw new CseError('CSE007', `There is no lot with id ${lotId}.`);
  return lot;
}

// Check every move first, then write them all, so a failure leaves no partial change.
function applyMoves(state, moves, today) {
  const after = new Map();
  for (const m of moves) {
    const lot = state.lots.find((l) => l.id === m.lotId);
    if (!lot) throw new CseError('CSE007', `There is no lot with id ${m.lotId}.`);
    const have = after.get(lot) ?? lot.qty;
    if (have + m.delta < 0) throw new CseError('CSE013', `Lot ${m.lotId} has only ${have} left.`);
    after.set(lot, have + m.delta);
  }
  for (const m of moves) {
    state.moves.push({ id: nextId(state.moves), date: today, lotId: m.lotId, delta: m.delta,
      kind: m.kind, reason: m.reason ?? '' });
  }
  for (const [lot, qty] of after) lot.qty = qty;
}

// Receive a lot. Same item, lot code, and expiry adds to the existing lot.
function addLot(state, today, { item, expiry, qty, lot = '', shelf = '', cold = false, unit = '',
  received = null, confirmFar = false }) {
  const name = clean(item);
  if (!name) throw new CseError('CSE011', 'The item name is empty.');
  const q = parseQty(qty);
  const exp = parseExpiry(expiry);
  if (exp != null) checkFar(exp, today, confirmFar);
  const code = lot.trim();
  let it = itemByName(state, name);
  if (!it) {
    it = { id: nextId(state.items), name, unit: unit.trim() || 'each' };
    state.items.push(it);
  }
  let row = state.lots.find((l) => l.itemId === it.id && l.lotCode === code && l.expiry === exp);
  const merged = Boolean(row);
  if (!row) {
    row = { id: nextId(state.lots), itemId: it.id, lotCode: code, expiry: exp,
      received: received ?? today, qty: 0, shelf: shelf.trim(), cold: Boolean(cold) };
    state.lots.push(row);
  }
  applyMoves(state, [{ lotId: row.id, delta: q, kind: 'receive' }], today);
  return { lotId: row.id, merged, alreadyExpired: isExpired(exp, today) };
}

// Take stock first-expired-first-out. Expired lots are never used.
function useStock(state, today, item, qty) {
  const q = parseQty(qty);
  const it = findItem(state, item);
  const plan = planUse(lots(state, { itemId: it.id }), q, today);
  if (!plan.short) {
    applyMoves(state, plan.taken.map((t) => ({ lotId: t.lot.lotId, delta: -t.qty, kind: 'use' })), today);
  }
  return plan;
}

function discardLot(state, today, lotId, reason) {
  const lot = getLot(state, lotId);
  if (lot.qty === 0) throw new CseError('CSE008', `Lot ${lotId} has no stock left to discard.`);
  let why = (reason ?? '').trim();
  if (!why) {
    if (!isExpired(lot.expiry, today)) {
      throw new CseError('CSE003', "Give a reason with --reason. The reason 'expired' is only the " +
        'default for an expired lot.');
    }
    why = 'expired';
  }
  applyMoves(state, [{ lotId, delta: -lot.qty, kind: 'discard', reason: why }], today);
  return { lot, reason: why };
}

// Correct a count. The original has this move with no command; so does this port.
function adjustLot(state, today, lotId, delta, reason) {
  if (!Number.isInteger(delta) || delta === 0) {
    throw new CseError('CSE005', 'An adjustment must be a whole number that is not 0.');
  }
  if (!(reason ?? '').trim()) throw new CseError('CSE003', 'Give a reason for the adjustment.');
  applyMoves(state, [{ lotId, delta, kind: 'adjust', reason: reason.trim() }], today);
}

// Sum of move deltas, sum of lot quantities, and lots whose quantity differs from their moves.
function totals(state) {
  const moveTotal = state.moves.reduce((s, m) => s + m.delta, 0);
  const lotTotal = state.lots.reduce((s, l) => s + l.qty, 0);
  const bad = state.lots.filter((l) =>
    l.qty !== state.moves.filter((m) => m.lotId === l.id).reduce((s, m) => s + m.delta, 0)).length;
  return { moveTotal, lotTotal, bad };
}

module.exports = { empty, load, save, lots, findItem, getLot, addLot, useStock, discardLot,
  adjustLot, totals };
