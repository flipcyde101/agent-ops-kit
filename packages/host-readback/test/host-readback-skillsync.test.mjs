import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/host-readback.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/host-readback-skillsync.json', import.meta.url));

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const H3 = '3'.repeat(64);
const H5 = '5'.repeat(64);

const expected = {
  hostId: 'host-a',
  skillId: 'skill-x',
  resolvedPathId: 'path:a/skill-x',
  folderHash: H1,
  entrypointHash: H2,
};

function goodResult(overrides = {}) {
  return {
    schema: 'skillsync.identity-result/1',
    ok: true,
    status: 'verified',
    hostNativeVerified: true,
    receiptId: 'r-1',
    skillId: 'skill-x',
    hostId: 'host-a',
    installed: {
      state: 'present',
      hostId: 'host-a',
      resolvedPathId: 'path:a/skill-x',
      algorithm: 'sha256',
      folderHash: H1,
      entrypointHash: H2,
    },
    source: { state: 'present', reviewRef: 'rev-1', algorithm: 'sha256', folderHash: H1, entrypointHash: H2 },
    comparison: {
      state: 'compared',
      folderHashEqual: true,
      entrypointHashEqual: true,
      changedFiles: [],
      customizationDeclared: false,
    },
    channels: {
      metadata: { state: 'observed', countsForHost: false },
      explicitFileRead: { state: 'observed', countsForHost: false },
      nativeDiscovery: { state: 'observed', countsForHost: true },
      behavioralObservation: { state: 'observed', countsForHost: true },
    },
    ...overrides,
  };
}

function run(results, exp = expected) {
  return analyze({ fixtureId: 'fx', hosts: [], skillSync: { expected: exp, results } }).skillSync;
}

test('A6 acceptance: matching host, skill, path and hashes earn credit and keep channels distinct', () => {
  const out = run([goodResult()]);
  assert.equal(out.credit, 'verified');
  assert.equal(out.creditedReceiptId, 'r-1');
  assert.equal(out.sourceRelation, 'matches-source');
  assert.deepEqual(out.missingObservations, []);
  const channels = out.results[0].channels;
  assert.equal(channels.metadata.countsForHost, false);
  assert.equal(channels.nativeDiscovery.countsForHost, true);
  assert.equal(channels.behavioralObservation.state, 'observed');
});

test('A6 declared customization is preserved and missing observations are shown', () => {
  const customized = goodResult({
    source: { state: 'present', reviewRef: 'rev-1', algorithm: 'sha256', folderHash: H3, entrypointHash: H2 },
    comparison: {
      state: 'compared',
      folderHashEqual: false,
      entrypointHashEqual: true,
      changedFiles: ['b.md', 'a.md', 'a.md'],
      customizationDeclared: true,
    },
    channels: {
      metadata: { state: 'observed', countsForHost: false },
      nativeDiscovery: { state: 'observed', countsForHost: true },
      behavioralObservation: { state: 'not-observed', countsForHost: false },
    },
  });
  const out = run([customized]);
  assert.equal(out.credit, 'verified');
  assert.equal(out.sourceRelation, 'declared-customization');
  assert.equal(out.declaredCustomization, true);
  assert.deepEqual(out.changedFiles, ['a.md', 'b.md']);
  assert.deepEqual([...out.missingObservations].sort(), ['behavioralObservation', 'explicitFileRead']);
});

test('A6 undeclared source difference and contradicting comparison flags block credit', () => {
  const undeclared = goodResult({
    source: { state: 'present', algorithm: 'sha256', folderHash: H3, entrypointHash: H2 },
    comparison: { folderHashEqual: false, entrypointHashEqual: true, changedFiles: [], customizationDeclared: false },
  });
  const out = run([undeclared]);
  assert.equal(out.credit, 'unverified');
  assert.ok(out.results[0].blockers.includes('undeclared-source-difference'));

  const lying = goodResult({
    comparison: { folderHashEqual: false, entrypointHashEqual: true, changedFiles: [], customizationDeclared: false },
  });
  assert.ok(run([lying]).results[0].blockers.includes('comparison-contradicts-hashes'));
});

test('A6 wrong host, skill, path ID, hashes, native flag, ok flag or counting channel never earn credit', () => {
  const base = goodResult();
  const cases = {
    'host-mismatch': { ...base, hostId: 'host-b' },
    'installed-host-mismatch': { ...base, installed: { ...base.installed, hostId: 'host-b' } },
    'skill-mismatch': { ...base, skillId: 'skill-x2' },
    'path-id-mismatch': { ...base, installed: { ...base.installed, resolvedPathId: 'path:b/skill-x' } },
    'folder-hash-mismatch': { ...base, installed: { ...base.installed, folderHash: H3 } },
    'entrypoint-hash-mismatch': { ...base, installed: { ...base.installed, entrypointHash: H3 } },
    'folder-hash-invalid': { ...base, installed: { ...base.installed, folderHash: 'abc' } },
    'host-native-not-verified': { ...base, hostNativeVerified: false },
    'result-not-ok': { ...base, ok: false },
    'status-not-verified': { ...base, status: 'partial' },
    'receipt-missing': { ...base, receiptId: '' },
    'schema-mismatch': { ...base, schema: 'skillsync.identity-result/2' },
    'installed-state-not-present': { ...base, installed: { ...base.installed, state: 'absent' } },
    'algorithm-not-sha256': { ...base, installed: { ...base.installed, algorithm: 'md5' } },
  };
  for (const [blocker, result] of Object.entries(cases)) {
    const out = run([result]);
    assert.equal(out.credit, 'unverified', blocker);
    assert.ok(out.results[0].blockers.includes(blocker), blocker + ' got ' + out.results[0].blockers.join(','));
  }
});

test('A6 metadata or file-read channels cannot count for the host and no counting channel blocks credit', () => {
  const overclaim = goodResult({
    channels: {
      metadata: { state: 'observed', countsForHost: true },
      explicitFileRead: { state: 'observed', countsForHost: true },
      nativeDiscovery: { state: 'not-observed', countsForHost: false },
      behavioralObservation: { state: 'missing', countsForHost: false },
    },
  });
  const out = run([overclaim]);
  assert.equal(out.credit, 'unverified');
  const entry = out.results[0];
  assert.ok(entry.blockers.includes('no-host-counting-channel'));
  assert.equal(entry.channels.metadata.claimedCountsForHost, true);
  assert.equal(entry.channels.metadata.countsForHost, false);
  assert.ok(entry.notes.includes('channel-overclaim:metadata'));
  assert.ok(entry.notes.includes('channel-overclaim:explicitFileRead'));
});

test('A6 conflicting hashes or reused receipt IDs are contradictory, identical duplicates are ignored', () => {
  const second = goodResult({ receiptId: 'r-2', installed: { ...goodResult().installed, folderHash: H3 } });
  assert.equal(run([goodResult(), second]).credit, 'contradictory');

  const reuse = goodResult({ installed: { ...goodResult().installed, folderHash: H5 } });
  assert.equal(run([goodResult(), reuse]).credit, 'contradictory');

  const dup = run([goodResult(), goodResult()]);
  assert.equal(dup.credit, 'verified');
  assert.equal(dup.counts.duplicateReceiptsIgnored, 1);
  assert.equal(dup.counts.results, 1);

  assert.equal(run([]).credit, 'unknown');
  assert.equal(run(['junk', null]).credit, 'unverified');
});

test('A6 uppercase and sha256-prefixed hashes compare equal; malformed expectation is an InputError', () => {
  const prefixed = goodResult({
    installed: { ...goodResult().installed, folderHash: 'sha256:' + H1.toUpperCase(), entrypointHash: H2.toUpperCase() },
  });
  assert.equal(run([prefixed]).credit, 'verified');
  assert.throws(() => run([goodResult()], { ...expected, folderHash: 'short' }), InputError);
  assert.throws(() => run([goodResult()], { ...expected, hostId: '' }), InputError);
  assert.throws(() => analyze({ fixtureId: 'fx', hosts: [], skillSync: { expected, results: 'no' } }), InputError);
});

test('C17 CLI provenance verifies only exact location, version and SHA256; same-version alternate stays unverified', () => {
  const exp = { resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.3', sha256: H1 };
  const run17 = observed => analyze({ fixtureId: 'fx', hosts: [], cliProvenance: { expected: exp, observed } }).cliProvenance;

  assert.equal(run17({ exists: true, resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.3', sha256: H1 }).credit, 'verified');

  const alt = run17({ exists: true, resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.3', sha256: H5 });
  assert.equal(alt.credit, 'unverified');
  assert.ok(alt.reasons.includes('alternate-artifact-same-version'));
  assert.ok(alt.reasons.includes('sha256-mismatch'));

  assert.ok(run17({ exists: true, resolvedLocationId: 'loc:other/tool', packageVersion: '1.2.3', sha256: H1 }).reasons.includes('location-mismatch'));
  assert.ok(run17({ exists: true, resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.4', sha256: H1 }).reasons.includes('version-mismatch'));
  assert.ok(run17({ exists: false, resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.3', sha256: H1 }).reasons.includes('location-not-existing'));

  const partial = run17({ exists: true, resolvedLocationId: 'loc:bin/tool', packageVersion: '1.2.3' });
  assert.equal(partial.credit, 'unknown');
  assert.deepEqual(partial.reasons, ['sha256-missing']);
  assert.equal(run17(null).credit, 'unknown');

  assert.throws(
    () => analyze({ fixtureId: 'fx', hosts: [], cliProvenance: { expected: { ...exp, sha256: 'x' } } }),
    InputError
  );
});

test('existing output is unchanged when neither optional block is supplied', () => {
  const result = analyze({ fixtureId: 'fx', hosts: [] });
  assert.equal('skillSync' in result, false);
  assert.equal('cliProvenance' in result, false);
});

test('cli end-to-end returns SkillSync and CLI provenance fields from the new example', () => {
  const stdout = execFileSync(process.execPath, [cliPath, 'host-readback', '--input', examplePath, '--json'], {
    encoding: 'utf8',
  });
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'host-readback');
  assert.equal(payload.result.skillSync.credit, 'verified');
  assert.equal(payload.result.skillSync.sourceRelation, 'declared-customization');
  assert.deepEqual(payload.result.skillSync.missingObservations, ['behavioralObservation']);
  assert.equal(payload.result.cliProvenance.credit, 'verified');
  assert.equal(JSON.parse(readFileSync(examplePath, 'utf8')).fixtureId, payload.result.fixtureId);
});
