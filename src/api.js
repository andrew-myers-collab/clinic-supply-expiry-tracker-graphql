'use strict';
// The GraphQL schema with its resolvers, and one function that runs a document.
const fs = require('node:fs');
const path = require('node:path');
const { buildSchema, graphql } = require('graphql'); // npm install graphql@17.1.0
const store = require('./store');
const reports = require('./reports');
const csv = require('./csv');
const { CseError } = require('./errors');
const { fmtDate, parseDate } = require('./dates');

const schema = buildSchema(fs.readFileSync(path.join(__dirname, '..', 'schema.graphql'), 'utf8'));

// Keep the largest exit code that a report or a write gives.
function track(ctx, out) {
  if (typeof out?.exitCode === 'number') ctx.exitCode = Math.max(ctx.exitCode, out.exitCode);
  return out;
}

// Load the store, run fn, and save only when fn did not throw.
function write(ctx, fn) {
  const state = store.load(ctx.store);
  const out = fn(state);
  try {
    store.save(ctx.store, state);
  } catch (e) {
    throw new CseError('CSE014', `Cannot use the file: ${e.message}`);
  }
  return track(ctx, out);
}

const read = (ctx, fn) => track(ctx, fn(store.load(ctx.store), ctx.today));

const root = {
  expiring: ({ windows }, ctx) => read(ctx, (s, t) => reports.expiring(s, t, windows ?? undefined)),
  expired: (_, ctx) => read(ctx, (s, t) => reports.expiring(s, t, undefined, true)),
  useFirst: ({ shelf }, ctx) => read(ctx, (s, t) => reports.useFirst(s, t, shelf ?? null)),
  useFirstSummary: (_, ctx) => read(ctx, reports.useFirstSummary),
  stock: (_, ctx) => read(ctx, reports.stock),
  exportCsv: (_, ctx) => read(ctx, csv.exportCsv),

  addLot: ({ input }, ctx) => write(ctx, (s) => {
    const r = store.addLot(s, ctx.today, input);
    const verb = r.merged ? 'Added to the existing lot' : 'Added a new lot';
    const lines = [`${verb}: ${input.qty} of ${input.item}. Lot id ${r.lotId}.`];
    if (r.alreadyExpired) lines.push('Note: this lot is already expired.');
    return { ...r, lines };
  }),

  useStock: ({ item, qty }, ctx) => write(ctx, (s) => {
    const plan = store.useStock(s, ctx.today, item, qty);
    const lines = [];
    const n = plan.expiredSkipped;
    if (n) lines.push(`CSE001: ${n} ${n === 1 ? 'lot is expired and was' : 'lots are expired and were'} not used.`);
    if (plan.short) {
      lines.push(`CSE002: Not enough stock that is in date. You asked for ${qty}. ` +
        `There are ${plan.usable}. Nothing was taken.`);
    }
    for (const { lot, qty: q } of plan.taken) {
      lines.push(`Took ${q} from lot ${lot.lotCode || '-'} (id ${lot.lotId}, ` +
        `${fmtDate(lot.expiry, ctx.today)}, shelf ${lot.shelf || '-'}).`);
    }
    const taken = plan.taken.map(({ lot, qty: q }) => ({ lotId: lot.lotId, lotCode: lot.lotCode,
      qty: q, expiry: lot.expiry, shelf: lot.shelf }));
    return { taken, expiredSkipped: n, usable: plan.usable, short: plan.short,
      exitCode: plan.short ? 1 : 0, lines };
  }),

  discardLot: ({ lotId, reason }, ctx) => write(ctx, (s) => {
    const { lot, reason: why } = store.discardLot(s, ctx.today, lotId, reason);
    return { lotId, item: lot.name, lotCode: lot.lotCode, qty: lot.qty, reason: why,
      lines: [`Discarded ${lot.qty} of ${lot.name}, lot ${lot.lotCode || '-'}. Reason: ${why}.`] };
  }),

  importCsv: ({ csv: text, confirmFar }, ctx) => write(ctx, (s) => {
    const r = csv.importCsv(s, ctx.today, text, confirmFar);
    const k = r.errors.length;
    const lines = [`Loaded ${r.loaded} ${r.loaded === 1 ? 'row' : 'rows'}.`,
      ...r.errors.map((e) => `Line ${e.line}: ${e.code}: ${e.message}`)];
    if (k) lines.push(`${k} ${k === 1 ? 'row was' : 'rows were'} skipped. Fix them and import again.`);
    return { loaded: r.loaded, skipped: k, errors: r.errors, exitCode: k ? 1 : 0, lines };
  }),
};

// Run one GraphQL document. today is "YYYY-MM-DD"; store is the JSON file path.
// exitCode keeps the original exit codes: the largest extensions.exitCode of the errors
// (2 when an error has none), else the largest exit code of the fields that ran.
async function run({ query, variables = null, store: storePath, today }) {
  let t;
  try {
    t = parseDate(today);
  } catch (e) {
    return { result: { errors: [{ message: e.message, extensions: e.extensions }] }, exitCode: 2 };
  }
  const ctx = { store: storePath, today: t, exitCode: 0 };
  const raw = await graphql({ schema, source: query, rootValue: root, contextValue: ctx,
    variableValues: variables });
  const result = JSON.parse(JSON.stringify(raw)); // plain objects for print and compare
  const exitCode = result.errors?.length
    ? Math.max(...result.errors.map((e) => e.extensions?.exitCode ?? 2))
    : ctx.exitCode;
  return { result, exitCode };
}

module.exports = { schema, run };
