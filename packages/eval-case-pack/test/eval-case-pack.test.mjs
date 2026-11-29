import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/eval-case-pack.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/eval-case-pack.json', import.meta.url));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function baseInput() {
  return {
    schemaVersion: 1,
    packId: 'pack-test',
    packVersion: 1,
    cases: [
      {
        caseId: 'c1',
        prompt: 'Fix the parser so empty input returns an empty list.',
        source: { kind: 'commit', baseSha: 'a'.repeat(40) },
        candidateConstraints: { allowedPaths: ['src/*'], forbiddenPaths: ['test/*'], maxChangedFiles: 4 },
        fixtureIds: ['fx-1'],
        graderManifestId: 'pm-1'
      }
    ],
    privateGrader: {
      manifestId: 'pm-1',
      salt: 'salt-for-tests',
      entries: [
        {
          caseId: 'c1',
          fixSha: 'b'.repeat(40),
          testPatchSha256: 'c'.repeat(64),
          testFiles: ['test/hidden-parser.test.mjs'],
          graderNotes: 'Hidden assertion covers the empty list result.'
        }
      ]
    }
  };
}

test('description and usage are single line strings', () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
});

test('saved example loads, passes, verifies its digest and keeps grader data out of public format', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.findings, []);
  assert.equal(result.details.privateManifest.digestVerification, 'matched');
  assert.equal(result.details.privateManifest.digest, fixture.expectedPrivateManifestDigest);
  assert.equal(result.details.publicFormat.graderDataExcluded, true);
  assert.equal(result.details.caseCount, 2);

  const serialized = JSON.stringify(result);
  for (const entry of fixture.privateGrader.entries) {
    assert.ok(!serialized.includes(entry.fixSha));
    assert.ok(!serialized.includes(entry.testPatchSha256));
    assert.ok(!serialized.includes(entry.graderNotes));
    for (const file of entry.testFiles) assert.ok(!serialized.includes(file));
  }
  assert.ok(!serialized.includes(fixture.privateGrader.salt));
  const packet = result.details.publicFormat.packet;
  assert.equal(packet.format, 'eval-case-pack/public');
  assert.equal(packet.privateManifest.digest, fixture.expectedPrivateManifestDigest);
  assert.deepEqual(Object.keys(packet.cases[0]).sort(), [
    'candidateConstraints', 'caseId', 'fixtureIds', 'graderManifestId', 'prompt', 'source'
  ]);

  const cli = spawnSync(process.execPath, ['cli.mjs', 'eval-case-pack', 'examples/eval-case-pack.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 0);
  assert.equal(JSON.parse(cli.stdout).status, 'pass');
  assert.ok(!cli.stdout.includes(fixture.privateGrader.entries[0].fixSha));
});

test('digest is deterministic, order independent and changes with any private field', () => {
  const a = evaluate(baseInput());
  const reordered = baseInput();
  reordered.privateGrader.entries[0].testFiles = ['test/z.test.mjs', 'test/hidden-parser.test.mjs'];
  const b = evaluate(reordered);
  const c = evaluate(baseInput());
  assert.equal(a.status, 'pass');
  assert.equal(a.details.privateManifest.digest, c.details.privateManifest.digest);
  assert.equal(a.details.publicFormat.digest, c.details.publicFormat.digest);
  assert.notEqual(a.details.privateManifest.digest, b.details.privateManifest.digest);

  const swapped = baseInput();
  swapped.privateGrader.entries[0].fixSha = 'd'.repeat(40);
  assert.notEqual(evaluate(swapped).details.privateManifest.digest, a.details.privateManifest.digest);
});

test('a tampered private manifest fails digest verification', () => {
  const good = evaluate(baseInput());
  const input = baseInput();
  input.expectedPrivateManifestDigest = good.details.privateManifest.digest;
  assert.equal(evaluate(input).status, 'pass');

  input.privateGrader.entries[0].testPatchSha256 = 'e'.repeat(64);
  const bad = evaluate(input);
  assert.equal(bad.status, 'fail');
  assert.equal(bad.details.privateManifest.digestVerification, 'mismatched');
  assert.ok(bad.findings.some((f) => f.code === 'MANIFEST_DIGEST_MISMATCH'));
});

test('grader data in a public field fails and the public packet is withheld', () => {
  const leakFix = baseInput();
  leakFix.cases[0].prompt = `Fix it. Reference fix is ${'b'.repeat(40)}.`;
  const r1 = evaluate(leakFix);
  assert.equal(r1.status, 'fail');
  assert.ok(r1.findings.some((f) => f.code === 'GRADER_LEAK' && f.path === 'cases[0].prompt'));
  assert.equal(r1.details.publicFormat.packet, null);
  assert.equal(r1.details.publicFormat.withheld, true);
  assert.ok(!JSON.stringify(r1).includes('b'.repeat(40)));

  const leakFile = baseInput();
  leakFile.cases[0].candidateConstraints.forbiddenPaths = ['test/hidden-parser.test.mjs'];
  assert.equal(evaluate(leakFile).status, 'fail');

  const sourceIsFix = baseInput();
  sourceIsFix.cases[0].source.baseSha = 'b'.repeat(40);
  const r3 = evaluate(sourceIsFix);
  assert.equal(r3.status, 'fail');
  assert.ok(r3.findings.some((f) => f.path.startsWith('cases[0].source')));

  const leakNotes = baseInput();
  leakNotes.cases[0].prompt = 'Hint: Hidden assertion covers the empty list result.';
  assert.equal(evaluate(leakNotes).status, 'fail');
});

test('public fields are sanitized and redactions are reported by count only', () => {
  const input = baseInput();
  input.cases[0].prompt =
    'Run in C:\\Users\\someone\\repo with token=abcd1234secret and ghp_' + 'A'.repeat(30) + ' then see /home/dev/project/file.';
  const r = evaluate(input);
  assert.equal(r.status, 'pass');
  const prompt = r.details.publicFormat.packet.cases[0].prompt;
  assert.ok(!prompt.includes('C:\\Users'));
  assert.ok(!prompt.includes('abcd1234secret'));
  assert.ok(!prompt.includes('ghp_'));
  assert.ok(!prompt.includes('/home/dev'));
  assert.ok(prompt.includes('[redacted:local_path]'));
  assert.equal(r.details.redactions.length, 1);
  assert.equal(r.details.redactions[0].path, 'cases[0].prompt');
  assert.ok(r.details.redactions[0].counts.secret >= 2);
});

test('missing grader evidence is unknown and distinct from an empty or complete manifest', () => {
  const none = baseInput();
  delete none.privateGrader;
  const r1 = evaluate(none);
  assert.equal(r1.status, 'unknown');
  assert.equal(r1.findings[0].code, 'GRADER_EVIDENCE_MISSING');
  assert.equal(r1.details.privateManifest.supplied, false);
  assert.equal(r1.details.privateManifest.digest, null);
  assert.equal(r1.details.publicFormat.packet.privateManifest, null);
  assert.equal(r1.details.graderEvidence[0].state, 'missing');

  const withDigest = clone(none);
  withDigest.expectedPrivateManifestDigest = 'f'.repeat(64);
  assert.equal(evaluate(withDigest).details.privateManifest.digestVerification, 'unverifiable');

  const partial = baseInput();
  delete partial.privateGrader.entries[0].testPatchSha256;
  const r2 = evaluate(partial);
  assert.equal(r2.status, 'unknown');
  assert.equal(r2.details.graderEvidence[0].state, 'partial');
  assert.deepEqual(r2.details.graderEvidence[0].absentFields, ['testPatchSha256']);

  const emptyEntries = baseInput();
  emptyEntries.privateGrader.entries = [];
  const r3 = evaluate(emptyEntries);
  assert.equal(r3.status, 'unknown');
  assert.equal(r3.details.graderEvidence[0].state, 'missing');
  assert.equal(r3.details.privateManifest.supplied, true);
});

test('manifest id and unknown case mismatches fail', () => {
  const wrongId = baseInput();
  wrongId.privateGrader.manifestId = 'pm-other';
  assert.ok(evaluate(wrongId).findings.some((f) => f.code === 'MANIFEST_ID_MISMATCH'));

  const extra = baseInput();
  extra.privateGrader.entries.push({ caseId: 'ghost', fixSha: 'a'.repeat(40) });
  const r = evaluate(extra);
  assert.equal(r.status, 'fail');
  assert.ok(r.findings.some((f) => f.code === 'MANIFEST_CASE_UNKNOWN'));
});

test('structural violations throw field-specific TypeError', () => {
  const mutate = (fn) => {
    const input = baseInput();
    fn(input);
    return input;
  };
  assert.throws(() => evaluate(null), TypeError);
  assert.throws(() => evaluate({ schemaVersion: 2 }), /schemaVersion/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].fixSha = 'b'.repeat(40); })), /cases\[0\] has an unsupported field/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].source = { kind: 'branch', baseSha: 'main' }; })), /source\.kind/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].source.baseSha = 'short'; })), /baseSha/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].source = { kind: 'content', contentSha256: 'a'.repeat(40) }; })), /contentSha256/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].candidateConstraints.allowedPaths = ['../escape']; })), /allowedPaths\[0\]/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].candidateConstraints.allowedPaths = ['C:/abs']; })), /allowedPaths\[0\]/);
  assert.throws(() => evaluate(mutate((i) => { i.cases[0].fixtureIds = []; })), /fixtureIds/);
  assert.throws(() => evaluate(mutate((i) => { i.cases.push(clone(i.cases[0])); })), /duplicates/);
  assert.throws(() => evaluate(mutate((i) => { i.privateGrader.entries[0].extra = 1; })), /privateGrader\.entries\[0\]/);
  assert.throws(() => evaluate(mutate((i) => { i.packVersion = 2; })), /packVersion/);
  assert.throws(() => evaluate(mutate((i) => { i.expectedPrivateManifestDigest = 'xyz'; })), /expectedPrivateManifestDigest/);
});
