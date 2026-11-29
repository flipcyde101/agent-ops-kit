import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildHandoffManifest, verifyHandoffManifest, sha256File } from '../src/manifest.js';
import { runCli } from '../src/cli.js';

test('handoff excludes ignored and credential files and detects additions', () => {
  const root = mkdtempSync(join(tmpdir(), 'handoff-scope-'));
  try {
    const repoDir = join(root, 'repo');
    mkdirSync(repoDir);
    execFileSync('git', ['init', '--quiet'], { cwd: repoDir });
    writeFileSync(join(repoDir, '.gitignore'), 'private.txt\n');
    writeFileSync(join(repoDir, 'private.txt'), 'SYNTHETIC_IGNORED_ROW');
    writeFileSync(join(repoDir, '.env'), 'SYNTHETIC_EXCLUDED_ROW');
    writeFileSync(join(repoDir, 'main.js'), 'export const x = 1;');
    const manifest = buildHandoffManifest({ repoDir });
    assert.deepEqual(manifest.files.map((entry) => entry.path), ['.gitignore', 'main.js']);
    const path = join(root, 'manifest.json');
    writeFileSync(path, JSON.stringify(manifest));
    assert.equal(verifyHandoffManifest(path, repoDir).valid, true);
    writeFileSync(join(repoDir, 'new.js'), 'export const y = 2;');
    const result = verifyHandoffManifest(path, repoDir);
    assert.equal(result.valid, false);
    assert.deepEqual(result.mismatches, [{ path: 'new.js', reason: 'unexpected-file' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('handoff verifier rejects malformed manifests and paths outside the repo', () => {
  const root = mkdtempSync(join(tmpdir(), 'handoff-manifest-'));
  try {
    const repoDir = join(root, 'repo');
    const path = join(root, 'manifest.json');
    mkdirSync(repoDir);
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'synthetic file outside the repo');
    writeFileSync(path, '{}');
    assert.throws(() => verifyHandoffManifest(path, repoDir), /Invalid handoff manifest/);

    const fingerprint = sha256File(outside);
    for (const unsafePath of ['../outside.txt', '/outside.txt', 'C:\\outside.txt', 'a\\b.txt', 'file.txt:stream', null]) {
      const files = [{ path: unsafePath, ...fingerprint }];
      writeFileSync(path, JSON.stringify({ schemaVersion: 1, fileCount: files.length, files }));
      assert.throws(() => verifyHandoffManifest(path, repoDir), /Invalid handoff file entry/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('handoff-sync pack and verify detect clean state and file drift', () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'handoff-repo-'));
  const outDir = mkdtempSync(join(tmpdir(), 'handoff-out-'));
  try {
    writeFileSync(join(repoDir, 'index.js'), 'export const v = 1;\n', 'utf8');

    let packOut = '';
    const packCode = runCli([
      'pack', repoDir,
      '--out-dir', outDir,
      '--target', 'codex',
      '--title', 'Synthetic Handoff',
      '--tests-passed', '5',
      '--tests-failed', '0',
      '--lint', 'PASS',
      '--timestamp', '2026-11-24T18:00:00.000Z'
    ], {
      stdout: { write(s) { packOut += s; } },
      stderr: { write() {} }
    });

    assert.equal(packCode, 0);
    assert.match(packOut, /Packaged handoff/);

    const promptText = readFileSync(join(outDir, 'handoff-prompt.txt'), 'utf8');
    assert.match(promptText, /HANDOFF TARGET: codex/);
    assert.match(promptText, /Do not push/);

    const manifestPath = join(outDir, 'handoff-manifest.json');
    let verifyOkOut = '';
    assert.equal(runCli(['verify', manifestPath, repoDir], {
      stdout: { write(s) { verifyOkOut += s; } },
      stderr: { write() {} }
    }), 0);
    assert.equal(JSON.parse(verifyOkOut).valid, true);

    writeFileSync(join(repoDir, 'index.js'), 'export const v = 2;\n', 'utf8');
    let verifyFailOut = '';
    assert.equal(runCli(['verify', manifestPath, repoDir], {
      stdout: { write(s) { verifyFailOut += s; } },
      stderr: { write() {} }
    }), 1);
    assert.equal(JSON.parse(verifyFailOut).mismatches[0].reason, 'checksum-mismatch');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});
