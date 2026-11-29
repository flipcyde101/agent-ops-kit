import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/skill-trigger-tests.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/skill-trigger-tests.json', import.meta.url));

test('acceptance: empty expected and observed pair passes while near miss with active skill fails', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.status, 'fail');
  assert.equal(result.counts.cases, 4);
  assert.equal(result.counts.passed, 1);
  assert.equal(result.counts.failed, 3);
  assert.equal(result.counts.misses, 1);
  assert.equal(result.counts.falseActivations, 2);
  assert.equal(result.counts.collisions, 1);

  const cleanNearMiss = result.cases.find(c => c.id === 'near-miss-clean');
  assert.equal(cleanNearMiss.passed, true);
  assert.equal(cleanNearMiss.caseType, 'near-miss');

  const falseNearMiss = result.cases.find(c => c.id === 'near-miss-false-positive');
  assert.equal(falseNearMiss.passed, false);
  assert.deepEqual(falseNearMiss.falseActivations, ['verify-an-ai-answer']);

  const collisionCase = result.cases.find(c => c.id === 'single-trigger-collision');
  assert.equal(collisionCase.passed, false);
  assert.equal(collisionCase.hasCollision, true);
  assert.deepEqual(collisionCase.collidingSkills, ['check-a-number', 'compare-options-fairly']);

  const missCase = result.cases.find(c => c.id === 'single-trigger-miss');
  assert.equal(missCase.passed, false);
  assert.deepEqual(missCase.misses, ['plan-an-undo']);
});

test('marks missing expected or observed readbacks as unverified and keeps multi-trigger exact matches passing', () => {
  const result = analyze({
    cases: [
      { id: 'multi-ok', expected: ['skill-b', 'skill-a'], observed: ['skill-a', 'skill-b'] },
      { id: 'missing-readback', expected: ['skill-a'], observed: null },
      { id: 'duplicate-activation', expected: ['skill-a'], observed: ['skill-a', 'skill-a'] },
    ],
  });

  assert.equal(result.status, 'unverified');
  assert.equal(result.counts.passed, 1);
  assert.equal(result.counts.failed, 1);
  assert.equal(result.counts.unverified, 1);

  const multiOk = result.cases.find(c => c.id === 'multi-ok');
  assert.equal(multiOk.passed, true);
  assert.equal(multiOk.hasCollision, false);

  const missing = result.cases.find(c => c.id === 'missing-readback');
  assert.equal(missing.status, 'unverified');
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.missingFields, ['observed']);

  const duplicate = result.cases.find(c => c.id === 'duplicate-activation');
  assert.equal(duplicate.passed, false);
  assert.equal(duplicate.hasCollision, true);
  assert.deepEqual(duplicate.duplicateObserved, ['skill-a']);
});

test('rejects duplicate case ids and invalid skill entries with InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ cases: 'bad' }), InputError);
  assert.throws(
    () =>
      analyze({
        cases: [
          { id: 'c1', expected: [], observed: [] },
          { id: 'c1', expected: [], observed: [] },
        ],
      }),
    InputError
  );
  assert.throws(
    () => analyze({ cases: [{ id: 'c1', expected: [''], observed: [] }] }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for skill-trigger-tests example', () => {
  const stdout = execFileSync(
    process.execPath,
    [cliPath, 'skill-trigger-tests', '--input', examplePath, '--json'],
    { encoding: 'utf8' }
  );
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'skill-trigger-tests');
  assert.equal(payload.result.counts.passed, 1);
  assert.equal(payload.result.counts.failed, 3);
});
