import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../src/tools/grader-negative-control.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../examples/grader-negative-control.json', import.meta.url), 'utf8'));
const has = (result, code) => result.findings.some(finding => finding.code === code);
test('the same assertion contract rejects broken and shortcut and accepts reference', () => {
  assert.equal(evaluate(fixture()).status, 'pass');
});
test('a grader that passes both controls is rejected', () => {
  const input = fixture();
  for (const key of ['broken', 'shortcut']) {
    input.runs[key].outcome = 'pass';
    input.runs[key].failedAssertions = 0;
  }
  const output = evaluate(input);
  assert.equal(output.status, 'fail');
  assert.ok(has(output, 'ALWAYS_PASS_GRADER'));
});
test('crash and zero assertions stay inconclusive', () => {
  const crash = fixture();
  crash.runs.broken.termination = 'crashed';
  assert.equal(evaluate(crash).status, 'unknown');

  const empty = fixture();
  Object.assign(empty.runs.reference, { assertionCount: 0, failedAssertions: 0 });
  assert.equal(evaluate(empty).status, 'unknown');
});
test('stale digest fails even when another control is inconclusive', () => {
  const input = fixture();
  input.runs.shortcut.fixtureDigest = 'sha256:' + 'd'.repeat(64);
  input.runs.broken.termination = 'crashed';
  const output = evaluate(input);
  assert.equal(output.status, 'fail');
  assert.ok(has(output, 'STALE_FIXTURE_DIGEST'));
});
