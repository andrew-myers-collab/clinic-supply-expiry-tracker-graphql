#!/usr/bin/env node
'use strict';
// Demo with synthetic data for a made-up "Demo Free Clinic". Today is fixed at 2026-06-01.
// The seed store holds two lots with older received dates; the CSV holds the rest and one bad row.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/api');

const TODAY = '2026-06-01';
const DATA = path.join(__dirname, '..', 'data');

async function ask(store, query, variables = null) {
  const { result } = await run({ query, variables, store, today: TODAY });
  if (result.errors) throw new Error(JSON.stringify(result.errors));
  return result.data;
}

async function demo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cse-demo-'));
  const store = path.join(dir, 'demo.json');
  try {
    fs.copyFileSync(path.join(DATA, 'demo-seed.json'), store);
    const csv = fs.readFileSync(path.join(DATA, 'demo_lots.csv'), 'utf8');
    const { importCsv: imp } = await ask(store,
      'mutation($csv: String!) { importCsv(csv: $csv) { loaded errors { line code message } } }', { csv });
    const { expiring, useFirstSummary } = await ask(store,
      '{ expiring { header lines closing } useFirstSummary { lines } }');
    const out = [expiring.header, 'Demo Free Clinic. All data is synthetic.',
      `Import: ${imp.loaded} rows loaded, ${imp.errors.length} skipped.`,
      ...imp.errors.map((e) => `  Line ${e.line}: ${e.code}: ${e.message}`), '',
      ...expiring.lines, '', ...useFirstSummary.lines, expiring.closing];
    return out.join('\n') + '\n';
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) demo().then((text) => process.stdout.write(text));

module.exports = { demo };
