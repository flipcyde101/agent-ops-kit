import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const ISO_OFFSET_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i;

function parseExplicitTimestamp(value, name) {
  const text = requireText(value, name, 128).trim();
  const match = ISO_OFFSET_RE.exec(text);
  if (!match) {
    throw new InputError(name + ' must be an ISO-8601 timestamp with explicit UTC or numeric offset.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracRaw = match[7] || '';
  const zoneRaw = match[8];

  if (month < 1 || month > 12) throw new InputError(name + ' has an out-of-range month.');
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) throw new InputError(name + ' has an out-of-range day.');
  if (hour > 23 || minute > 59 || second > 59) throw new InputError(name + ' has an out-of-range time.');

  const ms = fracRaw ? Number(fracRaw.slice(0, 3).padEnd(3, '0')) : 0;
  let offsetMinutes = 0;
  if (zoneRaw.toUpperCase() !== 'Z') {
    const sign = zoneRaw[0] === '-' ? -1 : 1;
    const digits = zoneRaw.slice(1).replace(':', '');
    const offHours = Number(digits.slice(0, 2));
    const offMins = Number(digits.slice(2, 4));
    if (offHours > 23 || offMins > 59) throw new InputError(name + ' has an invalid UTC offset.');
    offsetMinutes = sign * (offHours * 60 + offMins);
  }

  const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  return { epochMs, iso: new Date(epochMs).toISOString() };
}

function validatePid(value, name) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new InputError(name + ' must be a positive integer PID.');
  }
  return value;
}

function validateNonNegativeBytesOrNull(value, name) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InputError(name + ' must be a non-negative finite number or null.');
  }
  return value;
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawOwnedPids = requireArray(root.ownedPids, 'ownedPids');
  const rawSamples = requireArray(root.samples, 'samples');

  const ownedPidSet = new Set();
  let duplicateOwnedPidsIgnored = 0;
  for (let i = 0; i < rawOwnedPids.length; i += 1) {
    const pid = validatePid(rawOwnedPids[i], `ownedPids[${i}]`);
    if (ownedPidSet.has(pid)) {
      duplicateOwnedPidsIgnored += 1;
    } else {
      ownedPidSet.add(pid);
    }
  }

  const seenSampleKeys = new Map();
  const ownedSamples = [];
  const excludedSamples = [];
  const excludedPidSet = new Set();
  let duplicateSamplesIgnored = 0;

  for (let i = 0; i < rawSamples.length; i += 1) {
    const rec = requireRecord(rawSamples[i], `samples[${i}]`);
    const pid = validatePid(rec.pid, `samples[${i}].pid`);
    const phase = requireText(rec.phase, `samples[${i}].phase`, 128).trim();
    if (!phase) {
      throw new InputError(`samples[${i}].phase must be non-empty text.`);
    }
    const atParsed = parseExplicitTimestamp(rec.at, `samples[${i}].at`);
    const rssBytes = validateNonNegativeBytesOrNull(rec.rssBytes, `samples[${i}].rssBytes`);
    const scratchBytes = validateNonNegativeBytesOrNull(rec.scratchBytes, `samples[${i}].scratchBytes`);

    if (!ownedPidSet.has(pid)) {
      excludedPidSet.add(pid);
      excludedSamples.push({
        pid,
        phase,
        at: atParsed.iso,
        reason: 'unowned-pid',
      });
      continue;
    }

    const dedupKey = `${pid}\0${phase}\0${atParsed.iso}`;
    const existing = seenSampleKeys.get(dedupKey);
    if (existing) {
      if (existing.rssBytes === rssBytes && existing.scratchBytes === scratchBytes) {
        duplicateSamplesIgnored += 1;
        continue;
      }
      throw new InputError(
        `Conflicting sample values for pid ${pid} in phase '${phase}' at ${atParsed.iso}.`
      );
    }

    const normalized = {
      index: i,
      pid,
      phase,
      epochMs: atParsed.epochMs,
      at: atParsed.iso,
      rssBytes,
      scratchBytes,
    };
    seenSampleKeys.set(dedupKey, normalized);
    ownedSamples.push(normalized);
  }

  const snapshotGroups = new Map();
  const missingMeasurements = [];
  let missingRssSamples = 0;
  let missingScratchSamples = 0;

  for (const sample of ownedSamples) {
    const missingFields = [];
    if (sample.rssBytes === null) {
      missingFields.push('rssBytes');
      missingRssSamples += 1;
    }
    if (sample.scratchBytes === null) {
      missingFields.push('scratchBytes');
      missingScratchSamples += 1;
    }
    if (missingFields.length > 0) {
      missingMeasurements.push({
        pid: sample.pid,
        phase: sample.phase,
        at: sample.at,
        missingFields,
      });
    }

    const groupKey = `${sample.epochMs}\0${sample.phase}`;
    let group = snapshotGroups.get(groupKey);
    if (!group) {
      group = {
        epochMs: sample.epochMs,
        at: sample.at,
        phase: sample.phase,
        samples: [],
      };
      snapshotGroups.set(groupKey, group);
    }
    group.samples.push(sample);
  }

  missingMeasurements.sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : a.phase < b.phase ? -1 : a.phase > b.phase ? 1 : a.pid - b.pid
  );

  const sortedGroups = [...snapshotGroups.values()].sort((a, b) =>
    a.epochMs !== b.epochMs ? a.epochMs - b.epochMs : a.phase < b.phase ? -1 : a.phase > b.phase ? 1 : 0
  );

  const timeline = [];
  const phaseMap = new Map();

  let overallPeakRssBytes = null;
  let overallPeakRssAt = null;
  let overallPeakRssIncomplete = false;
  let overallPeakScratchBytes = null;
  let overallPeakScratchAt = null;
  let overallPeakScratchIncomplete = false;

  for (const group of sortedGroups) {
    const pids = [...new Set(group.samples.map(s => s.pid))].sort((a, b) => a - b);
    let rssSum = 0;
    let rssObservedCount = 0;
    const rssMissingPids = [];

    let scratchSum = 0;
    let scratchObservedCount = 0;
    const scratchMissingPids = [];

    for (const s of group.samples) {
      if (s.rssBytes !== null) {
        rssSum += s.rssBytes;
        rssObservedCount += 1;
      } else {
        rssMissingPids.push(s.pid);
      }
      if (s.scratchBytes !== null) {
        scratchSum += s.scratchBytes;
        scratchObservedCount += 1;
      } else {
        scratchMissingPids.push(s.pid);
      }
    }

    rssMissingPids.sort((a, b) => a - b);
    scratchMissingPids.sort((a, b) => a - b);

    const totalRssBytes = rssObservedCount > 0 ? rssSum : null;
    const totalScratchBytes = scratchObservedCount > 0 ? scratchSum : null;
    const rssComplete = rssMissingPids.length === 0;
    const scratchComplete = scratchMissingPids.length === 0;

    let completeness;
    if (rssComplete && scratchComplete) {
      completeness = 'complete';
    } else if (rssObservedCount === 0 && scratchObservedCount === 0) {
      completeness = 'missing';
    } else {
      completeness = 'incomplete';
    }

    const snapshot = {
      at: group.at,
      phase: group.phase,
      pids,
      sampleCount: group.samples.length,
      totalRssBytes,
      totalScratchBytes,
      rssComplete,
      scratchComplete,
      completeness,
      missing: {
        rssPids: rssMissingPids,
        scratchPids: scratchMissingPids,
      },
    };
    timeline.push(snapshot);

    if (totalRssBytes !== null && (overallPeakRssBytes === null || totalRssBytes > overallPeakRssBytes)) {
      overallPeakRssBytes = totalRssBytes;
      overallPeakRssAt = group.at;
      overallPeakRssIncomplete = !rssComplete;
    }
    if (
      totalScratchBytes !== null &&
      (overallPeakScratchBytes === null || totalScratchBytes > overallPeakScratchBytes)
    ) {
      overallPeakScratchBytes = totalScratchBytes;
      overallPeakScratchAt = group.at;
      overallPeakScratchIncomplete = !scratchComplete;
    }

    let phaseBucket = phaseMap.get(group.phase);
    if (!phaseBucket) {
      phaseBucket = {
        phase: group.phase,
        firstEpochMs: group.epochMs,
        pids: new Set(),
        sampleCount: 0,
        snapshotCount: 0,
        peakRssBytes: null,
        peakRssAt: null,
        peakRssIncomplete: false,
        peakScratchBytes: null,
        peakScratchAt: null,
        peakScratchIncomplete: false,
        missingRssSamples: 0,
        missingScratchSamples: 0,
        observedRssSamples: 0,
        observedScratchSamples: 0,
      };
      phaseMap.set(group.phase, phaseBucket);
    }

    for (const pid of pids) phaseBucket.pids.add(pid);
    phaseBucket.sampleCount += group.samples.length;
    phaseBucket.snapshotCount += 1;
    phaseBucket.observedRssSamples += rssObservedCount;
    phaseBucket.observedScratchSamples += scratchObservedCount;
    phaseBucket.missingRssSamples += rssMissingPids.length;
    phaseBucket.missingScratchSamples += scratchMissingPids.length;

    if (
      totalRssBytes !== null &&
      (phaseBucket.peakRssBytes === null || totalRssBytes > phaseBucket.peakRssBytes)
    ) {
      phaseBucket.peakRssBytes = totalRssBytes;
      phaseBucket.peakRssAt = group.at;
      phaseBucket.peakRssIncomplete = !rssComplete;
    }
    if (
      totalScratchBytes !== null &&
      (phaseBucket.peakScratchBytes === null || totalScratchBytes > phaseBucket.peakScratchBytes)
    ) {
      phaseBucket.peakScratchBytes = totalScratchBytes;
      phaseBucket.peakScratchAt = group.at;
      phaseBucket.peakScratchIncomplete = !scratchComplete;
    }
  }

  const byPhase = [...phaseMap.values()]
    .sort((a, b) => (a.firstEpochMs !== b.firstEpochMs ? a.firstEpochMs - b.firstEpochMs : a.phase < b.phase ? -1 : 1))
    .map(bucket => {
      let completeness;
      if (bucket.missingRssSamples === 0 && bucket.missingScratchSamples === 0) {
        completeness = 'complete';
      } else if (bucket.observedRssSamples === 0 && bucket.observedScratchSamples === 0) {
        completeness = 'missing';
      } else {
        completeness = 'incomplete';
      }

      return {
        phase: bucket.phase,
        pids: [...bucket.pids].sort((a, b) => a - b),
        sampleCount: bucket.sampleCount,
        snapshotCount: bucket.snapshotCount,
        peakRssBytes: bucket.peakRssBytes,
        peakRssAt: bucket.peakRssAt,
        peakRssIncomplete: bucket.peakRssIncomplete,
        peakScratchBytes: bucket.peakScratchBytes,
        peakScratchAt: bucket.peakScratchAt,
        peakScratchIncomplete: bucket.peakScratchIncomplete,
        missingRssSamples: bucket.missingRssSamples,
        missingScratchSamples: bucket.missingScratchSamples,
        completeness,
      };
    });

  let status;
  if (ownedSamples.length === 0) {
    status = 'unknown';
  } else if (missingRssSamples > 0 || missingScratchSamples > 0) {
    status = 'incomplete';
  } else {
    status = 'complete';
  }

  const summary =
    ownedSamples.length === 0
      ? `No owned PID observations recorded (${excludedSamples.length} unowned sample(s) excluded).`
      : `Summarized ${ownedSamples.length} owned sample(s) across ${byPhase.length} phase(s) and ` +
        `${timeline.length} snapshot(s) (${excludedSamples.length} unowned excluded, ` +
        `${missingMeasurements.length} sample(s) with missing measurements).`;

  return {
    summary,
    status,
    ownedPids: [...ownedPidSet].sort((a, b) => a - b),
    excludedPids: [...excludedPidSet].sort((a, b) => a - b),
    counts: {
      ownedSamples: ownedSamples.length,
      excludedSamples: excludedSamples.length,
      duplicateOwnedPidsIgnored,
      duplicateSamplesIgnored,
      phases: byPhase.length,
      snapshots: timeline.length,
      missingRssSamples,
      missingScratchSamples,
    },
    overall: {
      peakRssBytes: overallPeakRssBytes,
      peakRssAt: overallPeakRssAt,
      peakRssIncomplete: overallPeakRssIncomplete,
      peakScratchBytes: overallPeakScratchBytes,
      peakScratchAt: overallPeakScratchAt,
      peakScratchIncomplete: overallPeakScratchIncomplete,
      hasIncompleteMeasurements: missingRssSamples > 0 || missingScratchSamples > 0,
    },
    byPhase,
    timeline,
    missingMeasurements,
    excludedSamples,
  };
}
