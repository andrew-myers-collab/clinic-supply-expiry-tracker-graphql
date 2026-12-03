'use strict';
// Compare the port with the golden files made from the original tool.
// Each step of each case is one test. Steps of one case share one store file, in order.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/api');

const ROOT = path.join(__dirname, '..');
const GOLDEN = path.join(ROOT, 'golden');
const doc = (op) => fs.readFileSync(path.join(__dirname, 'queries', `${op}.graphql`), 'utf8');

const cases = fs.readdirSync(GOLDEN).filter((n) => fs.existsSync(path.join(GOLDEN, n, 'input.json')));

test('golden: there are 3 or more cases', () => assert.ok(cases.length >= 3));

for (const name of cases) {
  const input = JSON.parse(fs.readFileSync(path.join(GOLDEN, name, 'input.json'), 'utf8'));
  const expected = JSON.parse(fs.readFileSync(path.join(GOLDEN, name, 'expected.json'), 'utf8'));
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cse-golden-')), 'store.json');
  if (input.seed) fs.copyFileSync(path.join(ROOT, input.seed), store);

  input.steps.forEach((step, i) => {
    const want = expected[i];
    test(`golden ${name} #${i + 1} ${step.op}`, async () => {
      const { result, exitCode } = await run({ query: doc(step.op), variables: step.args ?? {},
        store, today: input.today });
      if (want.error) {
        assert.equal(result.errors?.length, 1, JSON.stringify(result));
        const err = result.errors[0];
        assert.equal(err.extensions.code, want.error.code);
        assert.equal(err.message, want.error.message);
        assert.equal(exitCode, want.error.exitCode);
      } else {
        assert.equal(result.errors, undefined, JSON.stringify(result.errors));
        assert.deepEqual(result.data[step.op], want.data);
        const code = typeof want.data === 'object' && 'exitCode' in want.data ? want.data.exitCode : 0;
        assert.equal(exitCode, code);
      }
    });
  });
}
