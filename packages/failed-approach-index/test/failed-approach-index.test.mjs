import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/failed-approach-index.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/failed-approach-index.json', import.meta.url));

test('acceptance: same revision recommends inspecting prior evidence and separates changed revision history', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.recommendation, 'inspect-prior-evidence');
  assert.equal(result.counts.exactRevisionFailures, 1);
  assert.equal(result.counts.changedRevisionFailures, 1);
  assert.equal(result.exactMatches[0].revision, 'rev-a1b2c3');
  assert.equal(
    result.exactMatches[0].reason,
    'Stale read after concurrent rotation returned expired token'
  );
  assert.deepEqual(result.exactMatches[0].changedAssumptions, []);

  assert.equal(result.historicalMatches[0].revision, 'rev-9f8e7d');
  assert.deepEqual(result.historicalMatches[0].changedAssumptions, ['revision-changed']);
  assert.deepEqual(result.changedAssumptions, ['revision-changed']);
});

test('changed revision without same-revision match surfaces historical evidence and protects missing evidence', () => {
  const result = analyze({
    prior: [
      {
        revision: 'rev-old',
        approachId: 'retry-jitter',
        testId: 'net/backoff.test.mjs',
        outcome: 'failed',
        reason: 'Exceeded max retry window',
      },
      {
        revision: 'rev-old',
        approachId: 'retry-jitter',
        testId: 'net/backoff.test.mjs',
        outcome: 'failed',
        reason: 'Exceeded max retry window',
      },
      {
        revision: null,
        approachId: 'retry-jitter',
        testId: 'net/backoff.test.mjs',
        outcome: 'error',
        reason: null,
      },
      {
        revision: 'rev-new',
        approachId: 'retry-jitter',
        testId: 'net/backoff.test.mjs',
        outcome: 'inconclusive',
        reason: 'Runner aborted',
      },
    ],
    candidate: {
      revision: 'rev-new',
      approachId: 'retry-jitter',
      testId: 'net/backoff.test.mjs',
    },
  });

  assert.equal(result.recommendation, 'review-historical-evidence');
  assert.equal(result.counts.duplicateRecordsIgnored, 1);
  assert.equal(result.counts.exactRevisionFailures, 0);
  assert.equal(result.counts.changedRevisionFailures, 1);
  assert.equal(result.counts.unverifiedRevisionFailures, 1);
  assert.equal(result.counts.unknownOutcomeMatches, 1);
  assert.equal(result.counts.missingReasonCount, 1);
  assert.equal(result.unverifiedMatches[0].hasReason, false);
  assert.deepEqual(result.unverifiedMatches[0].changedAssumptions, ['revision-unknown']);
});

test('missing candidate revision stays unknown and malformed input throws InputError', () => {
  const unknownCandidate = analyze({
    prior: [
      {
        revision: 'rev-1',
        approachId: 'pool-v1',
        testId: 'db/pool.test.mjs',
        outcome: 'failed',
        reason: 'Deadlock',
      },
    ],
    candidate: {
      revision: null,
      approachId: 'pool-v1',
      testId: 'db/pool.test.mjs',
    },
  });

  assert.equal(unknownCandidate.recommendation, 'unknown');
  assert.equal(unknownCandidate.counts.exactRevisionFailures, 0);
  assert.equal(unknownCandidate.counts.unverifiedRevisionFailures, 1);

  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ prior: 'bad', candidate: {} }), InputError);
  assert.throws(
    () => analyze({ prior: [], candidate: { revision: 'r1', approachId: '', testId: 't1' } }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for failed-approach-index example', () => {
  const stdout = execFileSync(
    process.execPath,
    [cliPath, 'failed-approach-index', '--input', examplePath, '--json'],
    { encoding: 'utf8' }
  );
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'failed-approach-index');
  assert.equal(payload.result.recommendation, 'inspect-prior-evidence');
});
