'use strict';
// First-expired-first-out order and the plan for taking stock.
const { isExpired } = require('./dates');

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Expiry (no expiry last), received date, lot code, lot id.
function fefoCompare(a, b) {
  return cmp(a.expiry == null, b.expiry == null) || cmp(a.expiry ?? '', b.expiry ?? '') ||
    cmp(a.received, b.received) || cmp(a.lotCode, b.lotCode) || a.lotId - b.lotId;
}

const sortFefo = (lots) => lots.filter((l) => l.qty > 0).sort(fefoCompare);

// Take stock from lots that are in date, earliest expiry first. Take nothing if short.
function planUse(lots, qty, today) {
  const ordered = sortFefo(lots);
  const expired = ordered.filter((l) => isExpired(l.expiry, today));
  const usable = ordered.filter((l) => !isExpired(l.expiry, today));
  const total = usable.reduce((s, l) => s + l.qty, 0);
  const plan = { taken: [], expiredSkipped: expired.length, usable: total, short: total < qty };
  let need = plan.short ? 0 : qty;
  for (const lot of usable) {
    if (need === 0) break;
    const n = Math.min(need, lot.qty);
    plan.taken.push({ lot, qty: n });
    need -= n;
  }
  return plan;
}

module.exports = { cmp, sortFefo, planUse };
