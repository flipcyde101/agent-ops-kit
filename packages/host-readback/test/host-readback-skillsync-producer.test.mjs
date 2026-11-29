import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from '../tools/host-readback.mjs';

const H1 = '1'.repeat(64);
const H2 = '2'.repeat(64);
const H3 = '3'.repeat(64);

const expected = {
  hostId: 'host-a',
  skillId: 'skill-x',
  resolvedPathId: 'path:a/skill-x',
  folderHash: H1,
  entrypointHash: H2,
};

// Shaped like the actual SkillSync producer output for a native-verified, source-equal receipt.
function producerEqual(overrides = {}) {
  return {
    schema: 'skillsync.identity-result/1',
    ok: true,
    status: 'verified-native',
    hostNativeVerified: true,
    receiptId: 'receipt-native-1',
    skillId: 'skill-x',
    hostId: 'host-a',
    installed: {
      state: 'observed',
      hostId: 'host-a',
      resolvedPathId: 'path:a/skill-x',
      algorithm: 'sha256',
      folderHash: H1,
      entrypointHash: H2,
    },
    source: {
      state: 'reviewed-reference',
      reviewRef: 'review:skill-x-1',
      algorithm: 'sha256',
      folderHash: H1,
      entrypointHash: H2,
    },
    comparison: {
      state: 'equal',
      folderHashEqual: true,
      entrypointHashEqual: true,
      changedFiles: [],
      customizationDeclared: false,
    },
    channels: {
      metadata: { state: 'observed', countsForHost: false },
      explicitFileRead: { state: 'observed', countsForHost: false },
      nativeDiscovery: { state: 'confirmed', countsForHost: true },
      behavioralObservation: { state: 'not-observed', countsForHost: false },
    },
    ...overrides,
  };
}

// Shaped like the producer output for a diverged but preserved customization.
function producerCustomized(overrides = {}) {
  return producerEqual({
    ok: false,
    status: 'customized-preserved',
    hostNativeVerified: false,
    receiptId: 'receipt-custom-1',
    source: {
      state: 'reviewed-reference',
      reviewRef: 'review:skill-x-1',
      algorithm: 'sha256',
      folderHash: H3,
      entrypointHash: H2,
    },
    comparison: {
      state: 'customized',
      folderHashEqual: false,
      entrypointHashEqual: true,
      changedFiles: ['references/local.md'],
      customizationDeclared: true,
    },
    channels: {
      metadata: { state: 'observed', countsForHost: false },
      explicitFileRead: { state: 'observed', countsForHost: false },
      nativeDiscovery: { state: 'not-observed', countsForHost: false },
      behavioralObservation: { state: 'not-observed', countsForHost: false },
    },
    ...overrides,
  });
}

function run(results) {
  return analyze({ fixtureId: 'fx', hosts: [], skillSync: { expected, results } }).skillSync;
}

test('producer-shaped native-equal receipt earns credit with its real state vocabulary', () => {
  const out = run([producerEqual()]);
  assert.equal(out.credit, 'verified');
  assert.equal(out.creditedReceiptId, 'receipt-native-1');
  assert.equal(out.sourceRelation, 'matches-source');
  assert.equal(out.results[0].channels.nativeDiscovery.state, 'confirmed');
  assert.equal(out.results[0].channels.nativeDiscovery.countsForHost, true);
  assert.deepEqual(out.missingObservations, ['behavioralObservation']);
  assert.equal(out.customization.declared, false);
});

test('producer-shaped customized-preserved receipt is kept separate and never earns native equality credit', () => {
  const alone = run([producerCustomized()]);
  assert.equal(alone.credit, 'unverified');
  assert.equal(alone.creditedReceiptId, null);
  assert.equal(alone.declaredCustomization, false);
  assert.ok(alone.results[0].blockers.includes('customized-status-not-native-equality'));
  assert.ok(alone.results[0].blockers.includes('result-not-ok'));
  assert.ok(alone.results[0].blockers.includes('host-native-not-verified'));
  assert.equal(alone.results[0].sourceRelation, 'declared-customization');
  assert.equal(alone.customization.declared, true);
  assert.deepEqual(alone.customization.receipts, [
    {
      receiptId: 'receipt-custom-1',
      verdict: 'unverified',
      changedFiles: ['references/local.md'],
      countsAsNativeEquality: false,
    },
  ]);

  const both = run([producerCustomized(), producerEqual()]);
  assert.equal(both.credit, 'verified');
  assert.equal(both.creditedReceiptId, 'receipt-native-1');
  assert.equal(both.sourceRelation, 'matches-source');
  assert.equal(both.customization.receipts[0].receiptId, 'receipt-custom-1');
});

test('a customized-preserved status cannot be promoted by setting ok and native flags', () => {
  const forged = producerCustomized({ ok: true, hostNativeVerified: true });
  const out = run([forged]);
  assert.equal(out.credit, 'unverified');
  assert.ok(out.results[0].blockers.includes('customized-status-not-native-equality'));
});

test('comparison state equal must agree with the source hashes', () => {
  const lying = producerEqual({
    source: { ...producerEqual().source, folderHash: H3 },
    comparison: { state: 'equal', changedFiles: [], customizationDeclared: true },
  });
  const out = run([lying]);
  assert.equal(out.credit, 'unverified');
  assert.ok(out.results[0].blockers.includes('comparison-contradicts-hashes'));
});

test('same receipt ID with a conflicting material fact is contradictory in either order', () => {
  const base = producerEqual();
  const variants = {
    source: producerEqual({ source: { ...base.source, folderHash: H3 } }),
    comparison: producerEqual({
      comparison: { ...base.comparison, customizationDeclared: true, changedFiles: ['x.md'] },
    }),
    channels: producerEqual({
      channels: { ...base.channels, nativeDiscovery: { state: 'not-observed', countsForHost: false } },
    }),
    installed: producerEqual({ installed: { ...base.installed, resolvedPathId: 'path:b/skill-x' } }),
    outcome: producerEqual({ hostNativeVerified: false }),
  };
  for (const [fact, variant] of Object.entries(variants)) {
    const forward = run([base, variant]);
    const reversed = run([variant, base]);
    for (const out of [forward, reversed]) {
      assert.equal(out.credit, 'contradictory', fact);
      assert.equal(out.creditedReceiptId, null, fact);
      assert.equal(out.conflicts.receiptReuse, true, fact);
      assert.equal(out.conflicts.receipts[0].receiptId, 'receipt-native-1', fact);
      assert.ok(out.conflicts.receipts[0].differingFacts.includes(fact), fact + ' got ' + out.conflicts.receipts[0].differingFacts.join(','));
    }
  }
});

test('the reported contradictory duplicate (source hash, comparison, customization, channel) is caught', () => {
  const first = producerEqual();
  const second = producerEqual({
    source: { ...first.source, folderHash: H3 },
    comparison: { state: 'customized', folderHashEqual: false, entrypointHashEqual: true, changedFiles: ['a.md'], customizationDeclared: true },
    channels: { ...first.channels, nativeDiscovery: { state: 'confirmed', countsForHost: false } },
  });
  for (const order of [[first, second], [second, first]]) {
    const out = run(order);
    assert.equal(out.credit, 'contradictory');
    assert.deepEqual(out.conflicts.receipts[0].differingFacts, ['channels', 'comparison', 'source']);
  }
});

test('same receipt ID with identical facts but a wrong schema does not alias the valid receipt, in either order', () => {
  const valid = producerEqual();
  const wrong = producerEqual({ schema: 'skillsync.identity-result/WRONG' });

  assert.equal(run([wrong]).credit, 'unverified');
  assert.ok(run([wrong]).results[0].blockers.includes('schema-mismatch'));

  for (const order of [[valid, wrong], [wrong, valid]]) {
    const out = run(order);
    assert.equal(out.credit, 'contradictory');
    assert.equal(out.creditedReceiptId, null);
    assert.equal(out.counts.duplicateReceiptsIgnored, 0);
    assert.equal(out.conflicts.receiptReuse, true);
    assert.deepEqual(out.conflicts.receipts, [{ receiptId: 'receipt-native-1', differingFacts: ['schema'] }]);
  }
});

test('legitimate duplicates still dedupe even with reordered keys and changedFiles', () => {
  const a = producerCustomized({ ok: true, status: 'verified-native', hostNativeVerified: true, receiptId: 'r-dup' });
  a.comparison = { ...a.comparison, changedFiles: ['b.md', 'a.md'] };
  a.channels = { ...producerEqual().channels };
  const b = JSON.parse(JSON.stringify(a));
  b.comparison.changedFiles = ['a.md', 'b.md', 'a.md'];
  b.installed = {
    entrypointHash: H2.toUpperCase(),
    folderHash: 'sha256:' + H1,
    algorithm: 'SHA256',
    resolvedPathId: 'path:a/skill-x',
    hostId: 'host-a',
    state: 'Observed',
  };

  const out = run([a, b]);
  assert.equal(out.counts.duplicateReceiptsIgnored, 1);
  assert.equal(out.counts.results, 1);
  assert.equal(out.conflicts.receiptReuse, false);
  assert.equal(out.credit, 'verified');
  assert.equal(out.sourceRelation, 'declared-customization');
  assert.deepEqual(out.changedFiles, ['a.md', 'b.md']);

  const exact = run([producerEqual(), producerEqual()]);
  assert.equal(exact.counts.duplicateReceiptsIgnored, 1);
  assert.equal(exact.credit, 'verified');
});

test('legacy status and state words still work', () => {
  const legacy = producerEqual({
    status: 'verified',
    installed: { ...producerEqual().installed, state: 'present' },
    source: { ...producerEqual().source, state: 'present' },
    comparison: { state: 'compared', folderHashEqual: true, entrypointHashEqual: true, changedFiles: [], customizationDeclared: false },
    channels: { ...producerEqual().channels, nativeDiscovery: { state: 'observed', countsForHost: true } },
  });
  assert.equal(run([legacy]).credit, 'verified');
});
