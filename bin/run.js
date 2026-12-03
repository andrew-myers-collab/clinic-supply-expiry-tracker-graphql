#!/usr/bin/env node
'use strict';
// Run one GraphQL document against the JSON store and print the result as JSON.
// Exit codes: 0 ok; 1 expired stock found, a use was short, or an import skipped rows;
// 2 usage error, rule error, or bad file.
const { parseArgs } = require('node:util');
const { run } = require('../src/api');
const { localToday } = require('../src/dates');

const USAGE = "Usage: node bin/run.js --query '<document>' [--variables '<json>'] " +
  '[--store clinicsupply.json] [--today YYYY-MM-DD]';

async function main(argv) {
  let opts;
  try {
    opts = parseArgs({ args: argv, options: {
      query: { type: 'string' }, variables: { type: 'string' },
      store: { type: 'string', default: 'clinicsupply.json' }, today: { type: 'string' },
    } }).values;
    if (!opts.query) throw new Error('--query is required');
    opts.variables = opts.variables ? JSON.parse(opts.variables) : null;
  } catch (e) {
    process.stderr.write(`Usage problem: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  const { result, exitCode } = await run({ query: opts.query, variables: opts.variables,
    store: opts.store, today: opts.today ?? localToday() });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return exitCode;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
