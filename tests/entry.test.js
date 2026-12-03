'use strict';
// Tests of the entry points: bin/run.js exit codes, the HTTP server, the demo, and the stock check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createServer, listen } = require('../src/server');
const { demo } = require('../bin/demo');
const { run } = require('../src/api');

const ROOT = path.join(__dirname, '..');
const tmpStore = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cse-entry-')), 's.json');
const doc = (op) => fs.readFileSync(path.join(__dirname, 'queries', `${op}.graphql`), 'utf8');

function cli(...args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'run.js'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}

test('run.js: a write, then a report with expired stock exits 1', () => {
  const store = tmpStore();
  const add = cli('--store', store, '--today', '2026-06-01', '--query', doc('addLot'), '--variables',
    JSON.stringify({ item: 'Gauze', expiry: '2026-05-01', qty: 3, lot: 'G1' }));
  assert.equal(add.code, 0);
  assert.deepEqual(add.out.data.addLot.lines,
    ['Added a new lot: 3 of Gauze. Lot id 1.', 'Note: this lot is already expired.']);
  const rep = cli('--store', store, '--today', '2026-06-01', '--query', '{ expired { expiredCount } }');
  assert.equal(rep.code, 1); // exit code holds even when exitCode is not selected
  assert.equal(rep.out.data.expired.expiredCount, 1);
});

test('run.js: a rule error exits 2 with the rule ID in extensions.code', () => {
  const r = cli('--store', tmpStore(), '--today', '2026-06-01', '--query',
    'mutation { useStock(item: "none here", qty: 1) { short } }');
  assert.equal(r.code, 2);
  assert.equal(r.out.errors[0].extensions.code, 'CSE009');
  assert.equal(r.out.data, null);
});

test('run.js: a bad --today is CSE004; no --query is a usage error', () => {
  const r = cli('--store', tmpStore(), '--today', '2026-02-30', '--query', '{ stock { totalQty } }');
  assert.equal(r.code, 2);
  assert.equal(r.out.errors[0].extensions.code, 'CSE004');
  const u = cli('--today', '2026-06-01');
  assert.equal(u.code, 2);
  assert.match(u.err, /Usage problem/);
});

test('run.js: a GraphQL syntax error exits 2', () => {
  const r = cli('--store', tmpStore(), '--today', '2026-06-01', '--query', '{ stock { ');
  assert.equal(r.code, 2);
  assert.ok(r.out.errors.length > 0);
});

test('a failed mutation does not write the store', async () => {
  const store = tmpStore();
  await run({ query: doc('addLot'), variables: { item: 'Tape', expiry: '2027-01-01', qty: 2 }, store, today: '2026-06-01' });
  const before = fs.readFileSync(store, 'utf8');
  const { exitCode } = await run({ query: doc('useStock'), variables: { item: 'Tape', qty: 0 }, store, today: '2026-06-01' });
  assert.equal(exitCode, 2);
  assert.equal(fs.readFileSync(store, 'utf8'), before);
});

test('stock: a store whose lot differs from its moves gives CSE010 and exit code 1', async () => {
  const store = tmpStore();
  await run({ query: doc('addLot'), variables: { item: 'Tape', expiry: '2027-01-01', qty: 2 }, store, today: '2026-06-01' });
  const s = JSON.parse(fs.readFileSync(store, 'utf8'));
  s.lots[0].qty = 5;
  fs.writeFileSync(store, JSON.stringify(s));
  const { result, exitCode } = await run({ query: doc('stock'), store, today: '2026-06-01' });
  assert.equal(exitCode, 1);
  assert.equal(result.data.stock.lines.at(-1), 'CSE010: The move log does not match the lot quantities.');
  assert.equal(result.data.stock.mismatchedLots, 1);
});

test('a store file that is not JSON gives CSE014', async () => {
  const store = tmpStore();
  fs.writeFileSync(store, '{ not json');
  const { result, exitCode } = await run({ query: '{ stock { totalQty } }', store, today: '2026-06-01' });
  assert.equal(exitCode, 2);
  assert.equal(result.errors[0].extensions.code, 'CSE014');
});

test('serve: POST /graphql on 127.0.0.1, port 0', async () => {
  const store = tmpStore();
  fs.copyFileSync(path.join(ROOT, 'data', 'demo-seed.json'), store);
  const server = await listen(createServer({ store, today: '2026-06-01' }), 0);
  try {
    const { address, port } = server.address();
    assert.equal(address, '127.0.0.1');
    const res = await fetch(`http://127.0.0.1:${port}/graphql`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'query($s: String) { useFirst(shelf: $s) { lines } }', variables: { s: 'a1' } }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.data.useFirst.lines, [
      'USE FIRST  Probe covers  lot PC1  shelf A1  100  expires Mar 31, 2027 (303 days left)',
      'LATER      Probe covers  lot PC2  shelf A1  100  expires Mar 31, 2027 (303 days left)']);
    const wrong = await fetch(`http://127.0.0.1:${port}/other`);
    assert.equal(wrong.status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('demo: output equals the output of the original demo', async () => {
  const want = fs.readFileSync(path.join(ROOT, 'golden', 'demo', 'demo.txt'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(await demo(), want);
});

test('schema: every field and argument has a description', async () => {
  const { schema } = require('../src/api');
  const missing = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__') || !type.getFields) continue;
    if (!type.description) missing.push(type.name);
    for (const f of Object.values(type.getFields())) {
      if (!f.description) missing.push(`${type.name}.${f.name}`);
      for (const a of f.args ?? []) if (!a.description) missing.push(`${type.name}.${f.name}(${a.name})`);
    }
  }
  assert.deepEqual(missing, []);
});
