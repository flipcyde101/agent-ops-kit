import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildContextPack, formatContextPack } from '../src/packer.js';
import { parseArgs, runCli } from '../src/cli.js';

test('buildContextPack sorts deterministically, extracts symbols, and skips secret files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-pack-'));
  try {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, '.env'), 'API_KEY=synth-secret\n', 'utf8');
    writeFileSync(join(dir, 'src', 'b.js'), 'export function beta() { return 2; }\n', 'utf8');
    writeFileSync(join(dir, 'src', 'a.js'), 'export class Alpha {}\n', 'utf8');

    const pack = buildContextPack(dir, { timestamp: '2026-11-24T18:00:00.000Z' });
    assert.deepEqual(pack.files.map((f) => f.path), ['src/a.js', 'src/b.js']);
    assert.equal(pack.files[0].symbols[0].name, 'Alpha');
    assert.equal(pack.files[1].symbols[0].name, 'beta');
    const md = formatContextPack(pack, 'markdown');
    assert.equal(md.includes('synth-secret'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildContextPack enforces maxTokens budget cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-pack-budget-'));
  try {
    writeFileSync(join(dir, 'small.js'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(dir, 'large.js'), 'export const big = "' + 'a'.repeat(2000) + '";\n', 'utf8');

    const pack = buildContextPack(dir, { maxTokens: 50 });
    assert.equal(pack.includedCount, 1);
    assert.equal(pack.skippedCount, 1);
    assert.equal(pack.skipped[0].reason, 'token-budget-exceeded');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Git pack excludes ignored files and credential paths from both bodies and patches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-pack-git-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: dir });
    writeFileSync(join(dir, '.gitignore'), 'local.txt\n');
    writeFileSync(join(dir, 'local.txt'), 'SYNTHETIC_IGNORED_ROW\n');
    mkdirSync(join(dir, 'secrets'));
    writeFileSync(join(dir, 'secrets', 'notes.txt'), 'SYNTHETIC_PRIVATE_ROW\n');
    writeFileSync(join(dir, '.env'), 'SYNTHETIC_ENV_ROW\n');
    const name = 'review [notes] \u03b1.js';
    writeFileSync(join(dir, name), 'export const indexedCopy = true;\n');
    execFileSync('git', ['add', '--', '.'], { cwd: dir });
    writeFileSync(join(dir, name), 'export const workingCopyOnly = true;\n');

    const staged = buildContextPack(dir, { staged: true });
    assert.match(staged.diff, /indexedCopy/);
    assert.equal(staged.files.find((file) => file.path === name).symbols[0].name, 'indexedCopy');
    const serialized = formatContextPack(staged, 'json');
    assert.doesNotMatch(serialized, /SYNTHETIC_(?:IGNORED|PRIVATE|ENV)_ROW|workingCopyOnly/);

    const workspace = buildContextPack(dir);
    assert.equal(workspace.files.find((file) => file.path === name).symbols[0].name, 'workingCopyOnly');
    assert.doesNotMatch(formatContextPack(workspace, 'json'), /SYNTHETIC_(?:IGNORED|PRIVATE|ENV)_ROW/);

    const symbols = buildContextPack(dir, { staged: true, symbolsOnly: true });
    assert.equal(symbols.diff, null);
    assert.ok(symbols.files.every((file) => file.content === null));
    assert.match(formatContextPack(symbols), /indexedCopy/);

    const budget = buildContextPack(dir, { staged: true, maxTokens: 1 });
    assert.ok(budget.estimatedTotalTokens <= 1);
    assert.equal(budget.diff, null);
    assert.notEqual(budget.diffStatus, 'included');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI keeps stage and diff modes distinct and requires whole numeric budgets', () => {
  assert.equal(parseArgs(['--staged']).staged, true);
  assert.equal(parseArgs(['--diff', 'HEAD']).diffRef, 'HEAD');
  assert.throws(() => parseArgs(['--diff']), /Missing or invalid/);
  assert.throws(() => parseArgs(['--staged', '--diff', 'HEAD']), /Choose either/);
  assert.equal(parseArgs(['--max-tokens', '123']).maxTokens, 123);
  assert.throws(() => parseArgs(['--max-tokens', '12.5']), /Invalid/);
});

test('CLI emits valid JSON with --format json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-pack-cli-'));
  try {
    writeFileSync(join(dir, 'main.py'), 'def run():\n    return 1\n', 'utf8');
    let out = '';
    const code = runCli([dir, '--format', 'json'], {
      stdout: { write(s) { out += s; } },
      stderr: { write() {} }
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out);
    assert.equal(parsed.files[0].symbols[0].name, 'run');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
