import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/task-resource-receipt.mjs';
import { InputError } from '../src/common.mjs';

test('unowned PID observations are excluded while simultaneous owned samples are combined', () => {
  const result = analyze({
    ownedPids: [101, 102],
    samples: [
      { pid: 999, phase: 'build', at: '2026-11-27T10:00:00Z', rssBytes: 900000, scratchBytes: 800000 },
      { pid: 102, phase: 'build', at: '2026-11-27T10:00:00+00:00', rssBytes: 2000, scratchBytes: 500 },
      { pid: 101, phase: 'build', at: '2026-11-27T10:00:00Z', rssBytes: 1000, scratchBytes: 300 },
      { pid: 101, phase: 'test', at: '2026-11-27T10:01:00Z', rssBytes: 1500, scratchBytes: null },
    ],
  });

  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.ownedPids, [101, 102]);
  assert.deepEqual(result.excludedPids, [999]);
  assert.equal(result.counts.ownedSamples, 3);
  assert.equal(result.counts.excludedSamples, 1);

  assert.equal(result.timeline.length, 2);
  assert.equal(result.timeline[0].phase, 'build');
  assert.deepEqual(result.timeline[0].pids, [101, 102]);
  assert.equal(result.timeline[0].totalRssBytes, 3000);
  assert.equal(result.timeline[0].totalScratchBytes, 800);
  assert.equal(result.timeline[0].completeness, 'complete');

  assert.equal(result.timeline[1].phase, 'test');
  assert.equal(result.timeline[1].totalRssBytes, 1500);
  assert.equal(result.timeline[1].totalScratchBytes, null);
  assert.equal(result.timeline[1].scratchComplete, false);
  assert.equal(result.timeline[1].completeness, 'incomplete');
  assert.deepEqual(result.timeline[1].missing.scratchPids, [101]);

  assert.equal(result.overall.peakRssBytes, 3000);
  assert.equal(result.overall.peakScratchBytes, 800);
  assert.equal(result.missingMeasurements.length, 1);
  assert.deepEqual(result.missingMeasurements[0].missingFields, ['scratchBytes']);
});

test('incomplete simultaneous measurement and duplicate records stay explicit without double counting', () => {
  const result = analyze({
    ownedPids: [201, 202, 201],
    samples: [
      { pid: 201, phase: 'lint', at: '2026-11-27T12:00:00Z', rssBytes: 4096, scratchBytes: 1024 },
      { pid: 201, phase: 'lint', at: '2026-11-27T12:00:00Z', rssBytes: 4096, scratchBytes: 1024 },
      { pid: 202, phase: 'lint', at: '2026-11-27T12:00:00Z', rssBytes: null, scratchBytes: 2048 },
    ],
  });

  assert.equal(result.counts.duplicateOwnedPidsIgnored, 1);
  assert.equal(result.counts.duplicateSamplesIgnored, 1);
  assert.equal(result.timeline.length, 1);
  assert.equal(result.timeline[0].totalRssBytes, 4096);
  assert.equal(result.timeline[0].totalScratchBytes, 3072);
  assert.equal(result.timeline[0].rssComplete, false);
  assert.equal(result.timeline[0].scratchComplete, true);
  assert.equal(result.byPhase[0].peakRssIncomplete, true);
  assert.equal(result.byPhase[0].completeness, 'incomplete');
});

test('invalid PIDs, negative bytes, or conflicting duplicate samples throw InputError', () => {
  assert.throws(() => analyze({ ownedPids: [-1], samples: [] }), InputError);
  assert.throws(() => analyze({
    ownedPids: [10],
    samples: [{ pid: 10, phase: 'run', at: '2026-11-27T10:00:00Z', rssBytes: -5, scratchBytes: 0 }],
  }), InputError);
  assert.throws(() => analyze({
    ownedPids: [10],
    samples: [
      { pid: 10, phase: 'run', at: '2026-11-27T10:00:00Z', rssBytes: 100, scratchBytes: 0 },
      { pid: 10, phase: 'run', at: '2026-11-27T10:00:00Z', rssBytes: 200, scratchBytes: 0 },
    ],
  }), InputError);
});
