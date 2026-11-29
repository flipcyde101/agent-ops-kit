import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCli } from '../src/cli.js';
import { auditDirectories, diffDirectories, syncDirectories } from '../src/skillsync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const BIN_PATH = path.join(REPO_ROOT, 'bin', 'skillsync.js');
const EM_DASH_CHAR = String.fromCharCode(0x2014);

function makeTempDir(prefix = 'skillsync-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSkill(rootDir, skillName, content, extraFiles = {}) {
  const skillDir = path.join(rootDir, ...skillName.split('/'));
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf8');
  for (const [relPath, fileContent] of Object.entries(extraFiles)) {
    const fullPath = path.join(skillDir, ...relPath.split('/'));
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, fileContent, 'utf8');
  }
  return skillDir;
}

test('CLI --help and --version work via bin entrypoint', () => {
  const helpOut = execFileSync(process.execPath, [BIN_PATH, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /skillsync v0\.1\.0/);
  assert.match(helpOut, /skillsync audit/);
  assert.match(helpOut, /skillsync diff/);
  assert.match(helpOut, /skillsync sync/);

  const verOut = execFileSync(process.execPath, [BIN_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(verOut.trim(), '0.1.0');
});

test('audit validates clean skills and catches broken frontmatter, broken links, >500 lines warning, and em dashes', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. Valid skill with working scripts/ and references/ links
  writeSkill(
    tmp,
    'alpha-valid',
    [
      '---',
      'name: alpha-valid',
      'description: >',
      '  Clean skill with valid scripts and references.',
      '---',
      '# Alpha Skill',
      'Run [helper](scripts/run.js) and read [guide](references/guide.md).',
      'External link [docs](https://example.com) and anchor [top](#alpha-skill) are fine.',
    ].join('\n'),
    {
      'scripts/run.js': 'console.log("ok");\n',
      'references/guide.md': '# Guide\nAll good.\n',
    },
  );

  // 2. Oversized skill (>500 lines) -> warning only, still valid
  const bodyLines = Array.from({ length: 505 }, (_, idx) => `Line ${idx + 1}`).join('\n');
  writeSkill(
    tmp,
    'beta-oversized',
    `---\nname: beta-oversized\ndescription: Large skill file\n---\n${bodyLines}\n`,
  );

  // 3. Broken skill: missing description, broken scripts/ & references/ links, and U+2014 em dash
  writeSkill(
    tmp,
    'gamma-broken',
    [
      '---',
      'name: gamma-broken',
      '---',
      `# Broken ${EM_DASH_CHAR} Title`,
      'Broken script [missing](scripts/missing.js) and [ref](references/nope.md).',
    ].join('\n'),
  );

  const report = auditDirectories([tmp]);
  assert.equal(report.ok, false);
  assert.equal(report.summary.skillsScanned, 3);
  assert.equal(report.summary.validSkills, 2);
  assert.equal(report.summary.invalidSkills, 1);
  assert.equal(report.summary.warnings, 1);

  const alpha = report.skills.find((s) => s.key === 'alpha-valid');
  assert.equal(alpha.valid, true);
  assert.equal(alpha.issues.length, 0);

  const beta = report.skills.find((s) => s.key === 'beta-oversized');
  assert.equal(beta.valid, true);
  assert.equal(beta.warningCount, 1);
  assert.equal(beta.issues[0].code, 'OVERSIZED_SKILL_MD');

  const gamma = report.skills.find((s) => s.key === 'gamma-broken');
  assert.equal(gamma.valid, false);
  const codes = new Set(gamma.issues.map((i) => i.code));
  assert.ok(codes.has('FRONTMATTER_MISSING_DESCRIPTION'));
  assert.ok(codes.has('BROKEN_RELATIVE_LINK'));
  assert.ok(codes.has('EM_DASH_FOUND'));
});

test('CLI audit --dirs --json and diff --json return expected exit codes and payloads', async (t) => {
  const dirA = makeTempDir('skillsync-cli-a-');
  const dirB = makeTempDir('skillsync-cli-b-');
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });

  writeSkill(dirA, 'clean-one', '---\nname: clean-one\ndescription: Valid skill\n---\n# Clean\n');
  const auditLogs = [];
  const auditExit = await runCli(['audit', '--dirs', dirA, '--json'], {
    stdout: (m) => auditLogs.push(m),
  });
  assert.equal(auditExit, 0);
  const auditJson = JSON.parse(auditLogs.join('\n'));
  assert.equal(auditJson.ok, true);
  assert.equal(auditJson.summary.validSkills, 1);

  const diffLogs = [];
  const diffExit = await runCli(['diff', '--from', dirA, '--to', dirB, '--json'], {
    stdout: (m) => diffLogs.push(m),
  });
  assert.equal(diffExit, 0);
  const diffJson = JSON.parse(diffLogs.join('\n'));
  assert.equal(diffJson.summary.missing, 1);
});

test('diff classifies missing, outdated, identical, and diverged skills accurately', (t) => {
  const dirA = makeTempDir('skillsync-a-');
  const dirB = makeTempDir('skillsync-b-');
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });

  // identical
  const sameContent = '---\nname: same\ndescription: Identical skill\n---\nSame body.\n';
  writeSkill(dirA, 'same', sameContent);
  writeSkill(dirB, 'same', sameContent);

  // missing in dirB
  writeSkill(dirA, 'new-skill', '---\nname: new-skill\ndescription: New in A\n---\nBody.\n');

  // outdated in dirB (A has newer timestamp than B)
  const outdatedA = writeSkill(
    dirA,
    'outdated-skill',
    '---\nname: outdated-skill\ndescription: V2\n---\nUpdated v2.\n',
  );
  const outdatedB = writeSkill(
    dirB,
    'outdated-skill',
    '---\nname: outdated-skill\ndescription: V1\n---\nOld v1.\n',
  );
  const past = new Date(Date.now() - 20_000);
  const now = new Date();
  fs.utimesSync(path.join(outdatedB, 'SKILL.md'), past, past);
  fs.utimesSync(path.join(outdatedA, 'SKILL.md'), now, now);

  // diverged in dirB (B modified more recently than A)
  const divergedA = writeSkill(
    dirA,
    'diverged-skill',
    '---\nname: diverged-skill\ndescription: A\n---\nSource edit.\n',
  );
  const divergedB = writeSkill(
    dirB,
    'diverged-skill',
    '---\nname: diverged-skill\ndescription: B\n---\nLocal target edit.\n',
  );
  const future = new Date(Date.now() + 20_000);
  fs.utimesSync(path.join(divergedA, 'SKILL.md'), now, now);
  fs.utimesSync(path.join(divergedB, 'SKILL.md'), future, future);

  const diff = diffDirectories(dirA, dirB);
  assert.deepEqual(diff.summary, {
    missing: 1,
    outdated: 1,
    identical: 1,
    diverged: 1,
    total: 4,
  });

  const byKey = Object.fromEntries(diff.skills.map((s) => [s.key, s.status]));
  assert.equal(byKey['same'], 'identical');
  assert.equal(byKey['new-skill'], 'missing');
  assert.equal(byKey['outdated-skill'], 'outdated');
  assert.equal(byKey['diverged-skill'], 'diverged');
});

test('sync defaults to dry-run and writes changes only with --apply', async (t) => {
  const dirA = makeTempDir('skillsync-src-');
  const dirB = makeTempDir('skillsync-dst-');
  t.after(() => {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  });

  writeSkill(
    dirA,
    'fresh-skill',
    '---\nname: fresh-skill\ndescription: Fresh\n---\n# Fresh\n',
    { 'scripts/tool.js': 'export const ok = true;\n' },
  );

  const srcUpdated = writeSkill(
    dirA,
    'existing-skill',
    '---\nname: existing-skill\ndescription: V2\n---\nVersion 2\n',
  );
  const dstOld = writeSkill(
    dirB,
    'existing-skill',
    '---\nname: existing-skill\ndescription: V1\n---\nVersion 1\n',
  );
  const older = new Date(Date.now() - 10_000);
  fs.utimesSync(path.join(dstOld, 'SKILL.md'), older, older);
  fs.utimesSync(path.join(srcUpdated, 'SKILL.md'), new Date(), new Date());

  // 1. CLI dry-run (no --apply)
  const dryLogs = [];
  const dryExit = await runCli(['sync', '--from', dirA, '--to', dirB, '--json'], {
    stdout: (msg) => dryLogs.push(msg),
  });
  assert.equal(dryExit, 0);
  const dryJson = JSON.parse(dryLogs.join('\n'));
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.applied, false);
  assert.equal(dryJson.summary.created, 1);
  assert.equal(dryJson.summary.updated, 1);

  // Verify disk was NOT mutated during dry-run
  assert.equal(fs.existsSync(path.join(dirB, 'fresh-skill')), false);
  assert.match(fs.readFileSync(path.join(dirB, 'existing-skill', 'SKILL.md'), 'utf8'), /Version 1/);

  // 2. CLI apply (--apply)
  const applyLogs = [];
  const applyExit = await runCli(['sync', '--from', dirA, '--to', dirB, '--apply', '--json'], {
    stdout: (msg) => applyLogs.push(msg),
  });
  assert.equal(applyExit, 0);
  const applyJson = JSON.parse(applyLogs.join('\n'));
  assert.equal(applyJson.dryRun, false);
  assert.equal(applyJson.applied, true);

  assert.equal(fs.existsSync(path.join(dirB, 'fresh-skill', 'scripts', 'tool.js')), true);
  assert.match(fs.readFileSync(path.join(dirB, 'existing-skill', 'SKILL.md'), 'utf8'), /Version 2/);

  // Post-sync diff should show both skills identical
  const postDiff = diffDirectories(dirA, dirB);
  assert.equal(postDiff.summary.identical, 2);

  // Local edit in dirB after sync should be detected as diverged via manifest
  fs.writeFileSync(
    path.join(dirB, 'existing-skill', 'SKILL.md'),
    '---\nname: existing-skill\ndescription: Local tweak\n---\nEdited locally\n',
    'utf8',
  );
  const divergedDiff = diffDirectories(dirA, dirB);
  const editedEntry = divergedDiff.skills.find((s) => s.key === 'existing-skill');
  assert.equal(editedEntry.status, 'diverged');

  // Sync without --force skips diverged skill
  const safeSync = syncDirectories(dirA, dirB, { apply: true });
  assert.equal(safeSync.summary.skippedDiverged, 1);
  assert.match(
    fs.readFileSync(path.join(dirB, 'existing-skill', 'SKILL.md'), 'utf8'),
    /Edited locally/,
  );
});

test('repository contains zero U+2014 em dashes across all tracked files', () => {
  const offenders = [];

  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(full);
      } else if (entry.isFile()) {
        const content = fs.readFileSync(full, 'utf8');
        if (content.includes(EM_DASH_CHAR)) {
          offenders.push(path.relative(REPO_ROOT, full));
        }
      }
    }
  }

  scan(REPO_ROOT);
  assert.deepEqual(offenders, [], `Found U+2014 em dash in: ${offenders.join(', ')}`);
});
