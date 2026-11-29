import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/edit-collision-check.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/edit-collision-single-writer.json', import.meta.url));

const BASE_A = 'a'.repeat(40);
const BASE_B = 'b'.repeat(40);

function job(id, paths, repository = 'org/service') {
  return { id, repository, paths, symbols: [], resources: [] };
}
function claim(jobId, paths, extra = {}) {
  return { jobId, role: 'writer', repository: 'org/service', base: BASE_A, paths, ...extra };
}
function run(claims, jobs, registryExtra = {}) {
  return analyze({
    jobs: jobs ?? claims.map(c => job(c.jobId, c.paths ?? [])),
    registry: { authoritative: true, claims, ...registryExtra },
  });
}

test('B11 acceptance: two writers on intersecting paths at the same exact base are a violation, a read-only reviewer is allowed', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);
  const proof = result.singleWriterProof;

  assert.equal(proof.status, 'violation');
  assert.equal(result.status, 'collision');
  assert.equal(proof.counts.writerClaims, 2);
  assert.equal(proof.counts.readOnlyClaims, 1);
  assert.equal(proof.counts.violations, 1);
  assert.deepEqual(proof.violations[0].jobs, ['builder-a', 'builder-b']);
  assert.equal(proof.violations[0].base, BASE_A);
  assert.equal(proof.violations[0].paths[0].relation, 'ancestor');
  assert.equal(proof.unknownBase.length, 0);
  assert.equal(proof.unclaimedJobs.length, 0);
});

test('B11 reviewers never collide with writers even on identical paths and bases', () => {
  const result = run([
    claim('w1', ['src/a.mjs']),
    claim('r1', ['src/a.mjs'], { role: 'reviewer' }),
    claim('r2', ['src'], { role: 'read-only' }),
  ]);
  assert.equal(result.singleWriterProof.status, 'single-writer-proven');
  assert.equal(result.singleWriterProof.counts.readOnlyClaims, 2);
  assert.equal(result.singleWriterProof.counts.violations, 0);
});

test('B11 writers on disjoint paths, sibling prefixes or other repositories are not violations', () => {
  const result = run(
    [
      claim('w1', ['src/auth']),
      claim('w2', ['src/auth-extra/x.mjs']),
      claim('w3', ['src/auth/login.mjs'], { repository: 'org/other' }),
    ],
    [
      job('w1', ['src/auth']),
      job('w2', ['src/auth-extra/x.mjs']),
      job('w3', ['src/auth/login.mjs'], 'org/other'),
    ]
  );
  assert.equal(result.singleWriterProof.status, 'single-writer-proven');
  assert.equal(result.status, 'clear');
});

test('B11 missing, abbreviated or lineage-unknown bases stay explicit and do not prove a single writer', () => {
  const missing = run([claim('w1', ['src/a.mjs']), claim('w2', ['src/a.mjs'], { base: undefined })]);
  assert.equal(missing.singleWriterProof.status, 'unknown');
  assert.equal(missing.singleWriterProof.unknownBase.length, 1);
  assert.ok(missing.singleWriterProof.unknownBase[0].reasons.includes('w2:missing-base'));
  assert.equal(missing.singleWriterProof.counts.violations, 0);

  const short = run([claim('w1', ['src']), claim('w2', ['src/a.mjs'], { base: 'abc1234' })]);
  assert.ok(short.singleWriterProof.unknownBase[0].reasons.includes('w2:invalid-base'));

  const lineage = run([claim('w1', ['src']), claim('w2', ['src/a.mjs'], { lineage: 'unknown' })]);
  assert.equal(lineage.singleWriterProof.status, 'unknown');
  assert.ok(lineage.singleWriterProof.unknownBase[0].reasons.includes('w2:lineage-unknown'));
});

test('B11 same paths at different exact bases are reported separately and base case is ignored', () => {
  const diff = run([claim('w1', ['src/a.mjs']), claim('w2', ['src/a.mjs'], { base: BASE_B })]);
  assert.equal(diff.singleWriterProof.status, 'divergent-base-overlap');
  assert.equal(diff.singleWriterProof.counts.violations, 0);
  assert.equal(diff.singleWriterProof.divergentBaseOverlaps.length, 1);

  const sameUpper = run([claim('w1', ['src/a.mjs']), claim('w2', ['SRC/A.mjs'], { base: BASE_A.toUpperCase() })]);
  assert.equal(sameUpper.singleWriterProof.status, 'violation');
});

test('B11 unspecified role is treated as a possible writer and unclaimed or uncovered jobs are unknown', () => {
  const unspecified = run([claim('w1', ['src/a.mjs']), claim('w2', ['src/a.mjs'], { role: undefined })]);
  assert.equal(unspecified.singleWriterProof.status, 'violation');
  assert.equal(unspecified.singleWriterProof.counts.assumedWriterClaims, 1);
  assert.ok(unspecified.singleWriterProof.violations[0].reasons.includes('w2:role-unspecified-assumed-writer'));

  const unclaimed = run([claim('w1', ['src/a.mjs'])], [job('w1', ['src/a.mjs']), job('w9', ['src/a.mjs'])]);
  assert.equal(unclaimed.singleWriterProof.status, 'unknown');
  assert.deepEqual(unclaimed.singleWriterProof.unclaimedJobs, [{ id: 'w9', reason: 'no-registry-claim' }]);

  const uncovered = run([claim('w1', ['src/a.mjs'])], [job('w1', ['src/a.mjs', 'docs/x.md'])]);
  assert.equal(uncovered.singleWriterProof.status, 'unknown');
  assert.deepEqual(uncovered.singleWriterProof.registryMismatches[0].paths, ['docs/x.md']);

  const wrongRepo = run([claim('w1', ['src/a.mjs'], { repository: 'org/else' })], [job('w1', ['src/a.mjs'])]);
  assert.equal(wrongRepo.singleWriterProof.registryMismatches[0].reason, 'repository-differs-from-claim');
});

test('B11 a registry that is not authoritative is never used as proof', () => {
  const result = analyze({
    jobs: [job('w1', ['src/a.mjs'])],
    registry: { authoritative: false, claims: [claim('w1', ['src/a.mjs']), claim('w2', ['src/a.mjs'])] },
  });
  assert.equal(result.singleWriterProof.status, 'not-authoritative');
  assert.equal(result.singleWriterProof.violations.length, 0);
  assert.equal(result.status, 'clear');
});

test('B11 rejects duplicate claims and malformed claim paths; no registry leaves output unchanged', () => {
  assert.throws(() => run([claim('w1', ['a']), claim('w1', ['b'])]), InputError);
  assert.throws(() => run([claim('w1', ['../escape.mjs'])]), InputError);
  assert.throws(() => run([claim('w1', ['D:\\abs.mjs'])]), InputError);
  assert.throws(() => analyze({ jobs: [], registry: { authoritative: true, claims: 'no' } }), InputError);

  const plain = analyze({ jobs: [job('j1', ['a'])] });
  assert.equal('singleWriterProof' in plain, false);
});

test('cli end-to-end returns the single-writer proof for the new example', () => {
  const stdout = execFileSync(process.execPath, [cliPath, 'edit-collision-check', '--input', examplePath, '--json'], {
    encoding: 'utf8',
  });
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'edit-collision-check');
  assert.equal(payload.result.status, 'collision');
  assert.equal(payload.result.singleWriterProof.status, 'violation');
  assert.equal(payload.result.singleWriterProof.counts.readOnlyClaims, 1);
});
