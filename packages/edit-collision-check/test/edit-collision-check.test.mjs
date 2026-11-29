import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/edit-collision-check.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/edit-collision-check.json', import.meta.url));

test('acceptance: two worktrees targeting same symbol are flagged while identical paths in unrelated repos stay separate', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.status, 'collision');
  assert.equal(result.counts.repositories, 2);
  assert.equal(result.counts.pairsChecked, 1);
  assert.equal(result.counts.collidingPairs, 1);

  const collision = result.collisions[0];
  assert.deepEqual(collision.jobs, ['worktree-auth-a', 'worktree-auth-b']);
  assert.deepEqual(collision.symbols, ['verifySessionToken']);
  assert.deepEqual(collision.kinds, ['ancestor-path', 'symbol']);
  assert.equal(collision.ancestorPaths.length, 1);
  assert.equal(collision.ancestorPaths[0].ancestorJobId, 'worktree-auth-b');
  assert.equal(collision.ancestorPaths[0].descendantJobId, 'worktree-auth-a');
});

test('detects shared resources, Windows case-insensitive paths, and ignores sibling directory prefixes', () => {
  const forward = analyze({
    jobs: [
      {
        id: 'job-2',
        repository: 'org/service.git',
        paths: ['src\\Auth-Extra\\helper.mjs', './src/Config/App.mjs'],
        symbols: [],
        resources: ['sqlite:shared-fixture', 'sqlite:shared-fixture'],
      },
      {
        id: 'job-1',
        repository: 'ORG/service',
        paths: ['src/auth', 'src/config/app.mjs', './src/config/app.mjs'],
        symbols: [],
        resources: ['sqlite:shared-fixture'],
      },
    ],
  });

  const reversed = analyze({
    jobs: [
      {
        id: 'job-1',
        repository: 'ORG/service',
        paths: ['src/config/app.mjs', 'src/auth'],
        symbols: [],
        resources: ['sqlite:shared-fixture'],
      },
      {
        id: 'job-2',
        repository: 'org/service.git',
        paths: ['./src/Config/App.mjs', 'src\\Auth-Extra\\helper.mjs'],
        symbols: [],
        resources: ['sqlite:shared-fixture'],
      },
    ],
  });

  assert.equal(forward.collisions.length, 1);
  assert.deepEqual(forward.collisions, reversed.collisions);
  assert.deepEqual(forward.collisions[0].jobs, ['job-1', 'job-2']);
  assert.deepEqual(forward.collisions[0].kinds, ['path', 'resource']);
  assert.equal(forward.collisions[0].ancestorPaths.length, 0);
  assert.equal(forward.counts.duplicateDeclarationsIgnored, 2);
});

test('refuses false readiness when repository identity is missing', () => {
  const result = analyze({
    jobs: [
      {
        id: 'known-job',
        repository: 'repo-one',
        paths: ['src/index.mjs'],
        symbols: [],
        resources: [],
      },
      {
        id: 'missing-repo-job',
        repository: '',
        paths: ['src/index.mjs'],
        symbols: [],
        resources: [],
      },
    ],
  });

  assert.equal(result.status, 'unknown');
  assert.equal(result.counts.collidingPairs, 0);
  assert.deepEqual(result.unverifiedJobs, [{ id: 'missing-repo-job', reason: 'missing-repository' }]);
});

test('rejects escaping relative paths, absolute paths, and duplicate job IDs with InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(
    () =>
      analyze({
        jobs: [
          { id: 'j1', repository: 'r1', paths: ['../outside.mjs'], symbols: [], resources: [] },
        ],
      }),
    InputError
  );
  assert.throws(
    () =>
      analyze({
        jobs: [
          { id: 'j1', repository: 'r1', paths: ['D:\\abs\\file.mjs'], symbols: [], resources: [] },
        ],
      }),
    InputError
  );
  assert.throws(
    () =>
      analyze({
        jobs: [
          { id: 'dup', repository: 'r1', paths: [], symbols: ['a'], resources: [] },
          { id: 'dup', repository: 'r2', paths: [], symbols: ['b'], resources: [] },
        ],
      }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for edit-collision-check example', () => {
  const stdout = execFileSync(
    process.execPath,
    [cliPath, 'edit-collision-check', '--input', examplePath, '--json'],
    { encoding: 'utf8' }
  );
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'edit-collision-check');
  assert.equal(payload.result.counts.collidingPairs, 1);
});
