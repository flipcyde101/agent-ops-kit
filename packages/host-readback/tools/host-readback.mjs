import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const ISO_OFFSET_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i;

const PASS_STATUSES = new Set(['pass', 'passed', 'ok', 'success', 'succeeded', 'verified']);
const FAIL_STATUSES = new Set(['fail', 'failed', 'error', 'timeout', 'rejected']);
const UNKNOWN_STATUSES = new Set(['unknown', 'unverified', 'missing', 'skipped', 'inconclusive']);

function parseExplicitTimestamp(value, name) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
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

function optionalText(value, name, max = 256) {
  if (value === null || value === undefined) return null;
  const trimmed = requireText(value, name, max).trim();
  return trimmed || null;
}

function normalizeStatus(raw) {
  if (!raw) return 'unknown';
  const key = raw.toLowerCase();
  if (PASS_STATUSES.has(key)) return 'pass';
  if (FAIL_STATUSES.has(key)) return 'fail';
  if (UNKNOWN_STATUSES.has(key)) return 'unknown';
  return 'unknown';
}

function summarizeTransport(reads) {
  if (reads.length === 0) {
    return {
      status: 'not-observed',
      rawStatus: null,
      proven: false,
      conflict: false,
      observedAt: null,
      readCount: 0,
      provenReadCount: 0,
      unprovenReadCount: 0,
    };
  }

  const provenReads = reads
    .filter(r => r.proven)
    .sort((a, b) => {
      if (a.epochMs !== b.epochMs) return a.epochMs - b.epochMs;
      if (a.status !== b.status) return a.status < b.status ? -1 : 1;
      const ar = a.rawStatus ?? '';
      const br = b.rawStatus ?? '';
      return ar < br ? -1 : ar > br ? 1 : 0;
    });
  const unprovenCount = reads.length - provenReads.length;

  if (provenReads.length === 0) {
    const latestRaw = reads[reads.length - 1];
    return {
      status: 'unknown',
      rawStatus: latestRaw.rawStatus,
      proven: false,
      conflict: false,
      observedAt: null,
      readCount: reads.length,
      provenReadCount: 0,
      unprovenReadCount: unprovenCount,
    };
  }

  const latestEpoch = provenReads[provenReads.length - 1].epochMs;
  const atLatest = provenReads.filter(r => r.epochMs === latestEpoch);
  const distinctStatuses = [...new Set(atLatest.map(r => r.status))].sort();
  const conflict = distinctStatuses.length > 1;
  const latest = atLatest[atLatest.length - 1];

  return {
    status: conflict ? 'contradictory' : latest.status,
    rawStatus: latest.rawStatus,
    proven: !conflict && latest.status !== 'unknown',
    conflict,
    observedAt: latest.observedAt,
    readCount: reads.length,
    provenReadCount: provenReads.length,
    unprovenReadCount: unprovenCount,
  };
}

const SKILLSYNC_SCHEMA = 'skillsync.identity-result/1';
const SKILLSYNC_OK_STATUSES = new Set(['verified', 'verified-native', 'pass', 'passed', 'ok', 'success', 'succeeded']);
// The producer reports a diverged but preserved customization with this status. It is never native verified equality.
const CUSTOMIZED_STATUS = 'customized-preserved';
const PRESENT_STATES = new Set(['present', 'installed', 'verified', 'resolved', 'found']);
const INSTALLED_STATES = new Set([...PRESENT_STATES, 'observed']);
const SOURCE_STATES = new Set([...PRESENT_STATES, 'reviewed-reference']);
const OBSERVED_STATES = new Set(['observed', 'confirmed', 'verified', 'pass', 'passed']);
const CHANNEL_NAMES = ['metadata', 'explicitFileRead', 'nativeDiscovery', 'behavioralObservation'];
// Only these channels can prove what the host itself loads. Metadata and an explicit file read are shown but never count.
const HOST_COUNTING_CHANNELS = new Set(['nativeDiscovery', 'behavioralObservation']);
const HASH_RE = /^[0-9a-f]{64}$/;

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function textOrNull(value, max = 512) {
  if (typeof value !== 'string' || value.length > max) return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeSha256(value) {
  const text = textOrNull(value, 200);
  if (!text) return null;
  const lowered = text.toLowerCase().replace(/^sha-?256:/, '');
  return HASH_RE.test(lowered) ? lowered : null;
}

function normalizeAlgorithm(value) {
  const text = textOrNull(value, 64);
  if (!text) return null;
  const lowered = text.toLowerCase();
  return lowered === 'sha256' || lowered === 'sha-256' ? 'sha256' : lowered;
}

function parseSkillSyncExpectation(raw) {
  const expected = requireRecord(raw, 'skillSync.expected');
  const out = {};
  for (const key of ['hostId', 'skillId', 'resolvedPathId']) {
    const value = optionalText(expected[key], `skillSync.expected.${key}`, 512);
    if (!value) throw new InputError(`skillSync.expected.${key} must be non-empty text.`);
    out[key] = value;
  }
  for (const key of ['folderHash', 'entrypointHash']) {
    const value = normalizeSha256(expected[key]);
    if (!value) throw new InputError(`skillSync.expected.${key} must be a SHA256 hex digest.`);
    out[key] = value;
  }
  for (const key of ['sourceFolderHash', 'sourceEntrypointHash']) {
    if (expected[key] === null || expected[key] === undefined) {
      out[key] = null;
      continue;
    }
    const value = normalizeSha256(expected[key]);
    if (!value) throw new InputError(`skillSync.expected.${key} must be a SHA256 hex digest when supplied.`);
    out[key] = value;
  }
  return out;
}

function evaluateSkillSyncResult(raw, expected, index) {
  const blockers = [];
  const notes = [];
  const r = asRecord(raw);
  if (!r) {
    return {
      index,
      receiptId: null,
      verdict: 'unverified',
      blockers: ['malformed-result'],
      notes,
      relation: 'source-unknown',
      identityKey: null,
      identity: null,
      channels: {},
      missingObservations: [...CHANNEL_NAMES],
      changedFiles: [],
      okClaim: false,
      fingerprint: null,
    };
  }

  const schema = textOrNull(r.schema, 128);
  if (schema && schema !== SKILLSYNC_SCHEMA) blockers.push('schema-mismatch');
  if (!schema) notes.push('schema-not-declared');

  const receiptId = textOrNull(r.receiptId, 512);
  const hostId = textOrNull(r.hostId, 512);
  const skillId = textOrNull(r.skillId, 512);
  const statusRaw = textOrNull(r.status, 128);
  const installed = asRecord(r.installed);
  const source = asRecord(r.source);
  const comparison = asRecord(r.comparison);
  const channelsRaw = asRecord(r.channels);

  if (r.ok !== true) blockers.push('result-not-ok');
  if (!statusRaw || !SKILLSYNC_OK_STATUSES.has(statusRaw.toLowerCase())) {
    blockers.push('status-not-verified');
  }
  if (statusRaw && statusRaw.toLowerCase() === CUSTOMIZED_STATUS) {
    blockers.push('customized-status-not-native-equality');
  }
  if (r.hostNativeVerified !== true) blockers.push('host-native-not-verified');
  if (!receiptId) blockers.push('receipt-missing');
  if (hostId !== expected.hostId) blockers.push('host-mismatch');
  if (skillId !== expected.skillId) blockers.push('skill-mismatch');

  let instFolder = null;
  let instEntry = null;
  let resolvedPathId = null;
  if (!installed) {
    blockers.push('installed-missing');
  } else {
    const state = textOrNull(installed.state, 64);
    if (!state || !INSTALLED_STATES.has(state.toLowerCase())) blockers.push('installed-state-not-present');
    if (textOrNull(installed.hostId, 512) !== expected.hostId) blockers.push('installed-host-mismatch');
    resolvedPathId = textOrNull(installed.resolvedPathId, 512);
    if (resolvedPathId !== expected.resolvedPathId) blockers.push('path-id-mismatch');
    if (normalizeAlgorithm(installed.algorithm) !== 'sha256') blockers.push('algorithm-not-sha256');
    instFolder = normalizeSha256(installed.folderHash);
    instEntry = normalizeSha256(installed.entrypointHash);
    if (!instFolder) blockers.push('folder-hash-invalid');
    else if (instFolder !== expected.folderHash) blockers.push('folder-hash-mismatch');
    if (!instEntry) blockers.push('entrypoint-hash-invalid');
    else if (instEntry !== expected.entrypointHash) blockers.push('entrypoint-hash-mismatch');
  }

  // Source comparison and declared customization.
  let relation = 'source-unknown';
  const changedFiles = [];
  const missingObservations = [];
  const sourceState = source ? textOrNull(source.state, 64) : null;
  const sourcePresent = Boolean(sourceState && SOURCE_STATES.has(sourceState.toLowerCase()));
  const comparisonState = comparison ? (textOrNull(comparison.state, 64) || '').toLowerCase() : '';
  const srcFolder = source ? normalizeSha256(source.folderHash) : null;
  const srcEntry = source ? normalizeSha256(source.entrypointHash) : null;
  const sourceComparable = sourcePresent && normalizeAlgorithm(source.algorithm) === 'sha256' && srcFolder && srcEntry;
  const customizationDeclared = comparison ? comparison.customizationDeclared === true : false;

  if (comparison && Array.isArray(comparison.changedFiles)) {
    const seen = new Set();
    for (const file of comparison.changedFiles) {
      const name = textOrNull(file, 1024);
      if (name && !seen.has(name)) {
        seen.add(name);
        changedFiles.push(name);
      }
    }
    changedFiles.sort();
  }

  if (sourceComparable && instFolder && instEntry) {
    const folderEqual = instFolder === srcFolder;
    const entryEqual = instEntry === srcEntry;
    if (comparison && typeof comparison.folderHashEqual === 'boolean' && comparison.folderHashEqual !== folderEqual) {
      blockers.push('comparison-contradicts-hashes');
    }
    if (comparison && typeof comparison.entrypointHashEqual === 'boolean' && comparison.entrypointHashEqual !== entryEqual) {
      blockers.push('comparison-contradicts-hashes');
    }
    if (comparisonState === 'equal' && !(folderEqual && entryEqual)) {
      blockers.push('comparison-contradicts-hashes');
    }
    if (expected.sourceFolderHash && srcFolder !== expected.sourceFolderHash) blockers.push('source-folder-hash-mismatch');
    if (expected.sourceEntrypointHash && srcEntry !== expected.sourceEntrypointHash) blockers.push('source-entrypoint-hash-mismatch');
    if (folderEqual && entryEqual) {
      relation = 'matches-source';
      if (customizationDeclared) notes.push('customization-declared-but-hashes-equal');
    } else if (customizationDeclared) {
      relation = 'declared-customization';
      if (changedFiles.length === 0) notes.push('declared-customization-without-changed-files');
    } else {
      relation = 'undeclared-difference';
      blockers.push('undeclared-source-difference');
    }
  } else {
    missingObservations.push('source');
    if (customizationDeclared) {
      relation = 'declared-customization';
      notes.push('customization-declared-without-source-hashes');
    }
  }

  // Channels stay separate. countsForHost is only honored for host-native channels that were actually observed.
  const channels = {};
  let hostCountingChannels = 0;
  for (const name of CHANNEL_NAMES) {
    const channel = channelsRaw ? asRecord(channelsRaw[name]) : null;
    if (!channel) {
      channels[name] = { state: 'missing', claimedCountsForHost: null, countsForHost: false };
      missingObservations.push(name);
      continue;
    }
    const state = (textOrNull(channel.state, 64) || 'unknown').toLowerCase();
    const claimed = channel.countsForHost === true;
    const observed = OBSERVED_STATES.has(state);
    const allowed = HOST_COUNTING_CHANNELS.has(name);
    const counts = claimed && observed && allowed;
    if (claimed && !allowed) notes.push(`channel-overclaim:${name}`);
    if (claimed && allowed && !observed) notes.push(`channel-claims-host-without-observation:${name}`);
    if (!observed) missingObservations.push(name);
    if (counts) hostCountingChannels += 1;
    channels[name] = { state, claimedCountsForHost: claimed, countsForHost: counts };
  }
  if (hostCountingChannels === 0) blockers.push('no-host-counting-channel');

  const identity = {
    receiptId,
    hostId,
    skillId,
    resolvedPathId,
    folderHash: instFolder,
    entrypointHash: instEntry,
  };
  const identityComparable = receiptId && hostId && skillId && resolvedPathId && instFolder && instEntry;

  return {
    index,
    receiptId,
    verdict: blockers.length === 0 ? 'verified' : 'unverified',
    blockers: [...new Set(blockers)].sort(),
    notes: [...new Set(notes)].sort(),
    relation,
    identityKey: identityComparable ? JSON.stringify([hostId, skillId, resolvedPathId, instFolder, instEntry]) : null,
    identity,
    channels,
    missingObservations: [...new Set(missingObservations)],
    changedFiles,
    okClaim: r.ok === true,
    fingerprint: materialFacts(r),
  };
}

function lowerText(value, max = 128) {
  const text = textOrNull(value, max);
  return text ? text.toLowerCase() : null;
}

function hashFact(value) {
  if (value === null || value === undefined) return null;
  return normalizeSha256(value) || 'invalid:' + String(textOrNull(value, 200));
}

// Every fact that can change a credit decision. Two results with one receipt ID must agree on all of them.
// Section values are canonical strings so comparison does not depend on key order or changedFiles order.
function materialFacts(r) {
  const installed = asRecord(r.installed);
  const source = asRecord(r.source);
  const comparison = asRecord(r.comparison);
  const channelsRaw = asRecord(r.channels);
  const files = [];
  if (comparison && Array.isArray(comparison.changedFiles)) {
    for (const file of comparison.changedFiles) {
      const name = textOrNull(file, 1024);
      if (name) files.push(name);
    }
  }
  const channels = {};
  for (const name of CHANNEL_NAMES) {
    const channel = channelsRaw ? asRecord(channelsRaw[name]) : null;
    channels[name] = channel
      ? [lowerText(channel.state, 64), channel.countsForHost === true]
      : null;
  }
  return {
    schema: JSON.stringify(textOrNull(r.schema, 128)),
    outcome: JSON.stringify([r.ok === true, lowerText(r.status), r.hostNativeVerified === true]),
    identity: JSON.stringify([textOrNull(r.hostId, 512), textOrNull(r.skillId, 512)]),
    installed: JSON.stringify(
      installed
        ? [
            lowerText(installed.state, 64),
            textOrNull(installed.hostId, 512),
            textOrNull(installed.resolvedPathId, 512),
            normalizeAlgorithm(installed.algorithm),
            hashFact(installed.folderHash),
            hashFact(installed.entrypointHash),
          ]
        : null
    ),
    source: JSON.stringify(
      source
        ? [
            lowerText(source.state, 64),
            textOrNull(source.reviewRef, 512),
            normalizeAlgorithm(source.algorithm),
            hashFact(source.folderHash),
            hashFact(source.entrypointHash),
          ]
        : null
    ),
    comparison: JSON.stringify(
      comparison
        ? [
            lowerText(comparison.state, 64),
            typeof comparison.folderHashEqual === 'boolean' ? comparison.folderHashEqual : null,
            typeof comparison.entrypointHashEqual === 'boolean' ? comparison.entrypointHashEqual : null,
            [...new Set(files)].sort(),
            comparison.customizationDeclared === true,
          ]
        : null
    ),
    channels: JSON.stringify(CHANNEL_NAMES.map(name => channels[name])),
  };
}

function differingFacts(a, b) {
  return Object.keys(a).filter(key => a[key] !== b[key]).sort();
}

function analyzeSkillSync(raw) {
  const block = requireRecord(raw, 'skillSync');
  const expected = parseSkillSyncExpectation(block.expected);
  const rawResults = requireArray(block.results, 'skillSync.results');

  const evaluated = [];
  const seenReceipts = new Map();
  let duplicateReceiptsIgnored = 0;
  let receiptConflict = false;
  const conflictFacts = new Map();

  rawResults.forEach((item, index) => {
    const entry = evaluateSkillSyncResult(item, expected, index);
    if (entry.receiptId && entry.fingerprint) {
      const prior = seenReceipts.get(entry.receiptId);
      if (prior) {
        const differing = differingFacts(prior.fingerprint, entry.fingerprint);
        if (differing.length === 0) {
          // Legitimate duplicate: every material fact is identical.
          duplicateReceiptsIgnored += 1;
          return;
        }
        receiptConflict = true;
        const set = conflictFacts.get(entry.receiptId) || new Set();
        differing.forEach(fact => set.add(fact));
        conflictFacts.set(entry.receiptId, set);
      } else {
        seenReceipts.set(entry.receiptId, entry);
      }
    }
    evaluated.push(entry);
  });

  // Two ok results for the expected host, skill and path that disagree on hashes contradict each other.
  const matchingIdentityKeys = new Set(
    evaluated
      .filter(
        e =>
          e.okClaim &&
          e.identity &&
          e.identity.hostId === expected.hostId &&
          e.identity.skillId === expected.skillId &&
          e.identity.resolvedPathId === expected.resolvedPathId &&
          e.identityKey
      )
      .map(e => e.identityKey)
  );
  const hashConflict = matchingIdentityKeys.size > 1;

  const verified = evaluated
    .filter(e => e.verdict === 'verified')
    .sort((a, b) => (a.receiptId < b.receiptId ? -1 : a.receiptId > b.receiptId ? 1 : 0));

  let credit;
  if (evaluated.length === 0) credit = 'unknown';
  else if (receiptConflict || hashConflict) credit = 'contradictory';
  else if (verified.length > 0) credit = 'verified';
  else credit = 'unverified';

  const credited = credit === 'verified' ? verified[0] : null;
  const customizationReceipts = evaluated
    .filter(e => e.relation === 'declared-customization')
    .map(e => ({
      receiptId: e.receiptId,
      verdict: e.verdict,
      changedFiles: e.changedFiles,
      countsAsNativeEquality: false,
    }))
    .sort((a, b) => ((a.receiptId || '') < (b.receiptId || '') ? -1 : (a.receiptId || '') > (b.receiptId || '') ? 1 : 0));
  const results = evaluated.map(e => ({
    index: e.index,
    receiptId: e.receiptId,
    verdict: e.verdict,
    blockers: e.blockers,
    notes: e.notes,
    sourceRelation: e.relation,
    changedFiles: e.changedFiles,
    channels: e.channels,
    missingObservations: e.missingObservations,
  }));

  return {
    schema: SKILLSYNC_SCHEMA,
    expected,
    credit,
    creditedReceiptId: credited ? credited.receiptId : null,
    sourceRelation: credited ? credited.relation : null,
    declaredCustomization: credited ? credited.relation === 'declared-customization' : false,
    changedFiles: credited ? credited.changedFiles : [],
    missingObservations: credited ? credited.missingObservations : [],
    counts: {
      results: evaluated.length,
      verified: verified.length,
      unverified: evaluated.length - verified.length,
      duplicateReceiptsIgnored,
    },
    // Declared customization is reported on its own and is never native verified equality.
    customization: {
      declared: customizationReceipts.length > 0,
      receipts: customizationReceipts,
    },
    conflicts: {
      receiptReuse: receiptConflict,
      hashDisagreement: hashConflict,
      receipts: [...conflictFacts.keys()].sort().map(receiptId => ({
        receiptId,
        differingFacts: [...conflictFacts.get(receiptId)].sort(),
      })),
    },
    results,
  };
}

function analyzeCliProvenance(raw) {
  const block = requireRecord(raw, 'cliProvenance');
  const exp = requireRecord(block.expected, 'cliProvenance.expected');
  const expected = {
    resolvedLocationId: optionalText(exp.resolvedLocationId, 'cliProvenance.expected.resolvedLocationId', 1024),
    packageVersion: optionalText(exp.packageVersion, 'cliProvenance.expected.packageVersion', 128),
    sha256: normalizeSha256(exp.sha256),
  };
  if (!expected.resolvedLocationId) throw new InputError('cliProvenance.expected.resolvedLocationId must be non-empty text.');
  if (!expected.packageVersion) throw new InputError('cliProvenance.expected.packageVersion must be non-empty text.');
  if (!expected.sha256) throw new InputError('cliProvenance.expected.sha256 must be a SHA256 hex digest.');

  const obs = asRecord(block.observed);
  if (!obs) {
    return { credit: 'unknown', reasons: ['not-observed'], expected, observed: null };
  }

  const observed = {
    exists: obs.exists === true,
    resolvedLocationId: textOrNull(obs.resolvedLocationId, 1024),
    packageVersion: textOrNull(obs.packageVersion, 128),
    sha256: normalizeSha256(obs.sha256),
  };

  const mismatches = [];
  const missing = [];
  if (obs.exists !== true) {
    if (obs.exists === false) mismatches.push('location-not-existing');
    else missing.push('existence-not-reported');
  }
  if (!observed.resolvedLocationId) missing.push('location-missing');
  else if (observed.resolvedLocationId !== expected.resolvedLocationId) mismatches.push('location-mismatch');
  if (!observed.packageVersion) missing.push('version-missing');
  else if (observed.packageVersion !== expected.packageVersion) mismatches.push('version-mismatch');
  if (obs.sha256 === null || obs.sha256 === undefined) missing.push('sha256-missing');
  else if (!observed.sha256) mismatches.push('sha256-invalid');
  else if (observed.sha256 !== expected.sha256) {
    mismatches.push('sha256-mismatch');
    if (observed.packageVersion === expected.packageVersion) mismatches.push('alternate-artifact-same-version');
  }

  let credit;
  if (mismatches.length > 0) credit = 'unverified';
  else if (missing.length > 0) credit = 'unknown';
  else credit = 'verified';
  return { credit, reasons: [...mismatches, ...missing], expected, observed };
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const targetFixtureId = optionalText(root.fixtureId, 'fixtureId', 256);
  if (!targetFixtureId) {
    throw new InputError('fixtureId must be non-empty text.');
  }
  const rawHosts = requireArray(root.hosts, 'hosts');

  const hostMap = new Map();
  let matchingReadsCount = 0;
  let ignoredOtherFixtureReads = 0;
  let unattributedReads = 0;
  let unprovenReads = 0;
  let duplicateReadsIgnored = 0;
  const ignoredFixturesSet = new Set();

  for (let i = 0; i < rawHosts.length; i += 1) {
    const host = requireRecord(rawHosts[i], `hosts[${i}]`);
    const hostId = optionalText(host.id, `hosts[${i}].id`, 256);
    if (!hostId) {
      throw new InputError(`hosts[${i}].id must be non-empty text.`);
    }
    const rawReads = requireArray(host.reads, `hosts[${i}].reads`);

    let entry = hostMap.get(hostId);
    if (!entry) {
      entry = {
        id: hostId,
        seen: new Set(),
        mcpReads: [],
        cliReads: [],
        otherReads: new Map(),
        ignoredOtherFixtureReads: 0,
        unattributedReads: 0,
      };
      hostMap.set(hostId, entry);
    }

    for (let j = 0; j < rawReads.length; j += 1) {
      const read = requireRecord(rawReads[j], `hosts[${i}].reads[${j}]`);
      const transportRaw = optionalText(read.transport, `hosts[${i}].reads[${j}].transport`, 64);
      const transport = transportRaw ? transportRaw.toLowerCase() : 'unknown';
      const readFixtureId = optionalText(read.fixtureId, `hosts[${i}].reads[${j}].fixtureId`, 256);
      const rawStatus = optionalText(read.status, `hosts[${i}].reads[${j}].status`, 128);
      const observedParsed = parseExplicitTimestamp(
        read.observedAt,
        `hosts[${i}].reads[${j}].observedAt`
      );

      const dedupKey = JSON.stringify([
        transport,
        readFixtureId ?? '',
        rawStatus ?? '',
        observedParsed ? observedParsed.iso : '',
      ]);
      if (entry.seen.has(dedupKey)) {
        duplicateReadsIgnored += 1;
        continue;
      }
      entry.seen.add(dedupKey);

      if (!readFixtureId) {
        unattributedReads += 1;
        entry.unattributedReads += 1;
        continue;
      }

      if (readFixtureId !== targetFixtureId) {
        ignoredOtherFixtureReads += 1;
        entry.ignoredOtherFixtureReads += 1;
        ignoredFixturesSet.add(readFixtureId);
        continue;
      }

      matchingReadsCount += 1;
      const normalizedStatus = normalizeStatus(rawStatus);
      const proven = observedParsed !== null && transport !== 'unknown';
      if (!proven) unprovenReads += 1;

      const record = {
        transport,
        fixtureId: readFixtureId,
        rawStatus,
        status: proven ? normalizedStatus : 'unknown',
        proven,
        observedAt: observedParsed ? observedParsed.iso : null,
        epochMs: observedParsed ? observedParsed.epochMs : null,
      };

      if (transport === 'mcp') {
        entry.mcpReads.push(record);
      } else if (transport === 'cli') {
        entry.cliReads.push(record);
      } else {
        if (!entry.otherReads.has(transport)) entry.otherReads.set(transport, []);
        entry.otherReads.get(transport).push(record);
      }
    }
  }

  const hosts = [];
  let bothPass = 0;
  let mcpFailedCliFallback = 0;
  let cliFailedMcpPass = 0;
  let mcpPassOnly = 0;
  let cliPassOnly = 0;
  let failed = 0;
  let unknown = 0;

  for (const hostId of [...hostMap.keys()].sort()) {
    const entry = hostMap.get(hostId);
    const mcp = summarizeTransport(entry.mcpReads);
    const cli = summarizeTransport(entry.cliReads);
    const otherTransports = {};
    for (const key of [...entry.otherReads.keys()].sort()) {
      otherTransports[key] = summarizeTransport(entry.otherReads.get(key));
    }

    const mcpOk = mcp.status === 'pass' && mcp.proven;
    const cliOk = cli.status === 'pass' && cli.proven;
    const mcpFail = mcp.status === 'fail' && mcp.proven;
    const cliFail = cli.status === 'fail' && cli.proven;

    let outcome;
    if (mcpOk && cliOk) {
      outcome = 'both-pass';
      bothPass += 1;
    } else if (mcpFail && cliOk) {
      outcome = 'mcp-failed-cli-fallback';
      mcpFailedCliFallback += 1;
    } else if (cliFail && mcpOk) {
      outcome = 'cli-failed-mcp-pass';
      cliFailedMcpPass += 1;
    } else if (mcpOk) {
      outcome = 'mcp-pass-only';
      mcpPassOnly += 1;
    } else if (cliOk) {
      outcome = 'cli-pass-only';
      cliPassOnly += 1;
    } else if (mcpFail || cliFail) {
      outcome = 'failed';
      failed += 1;
    } else {
      outcome = 'unknown';
      unknown += 1;
    }

    hosts.push({
      id: entry.id,
      outcome,
      fallbackProven: outcome === 'mcp-failed-cli-fallback',
      mcp,
      cli,
      otherTransports,
      ignoredOtherFixtureReads: entry.ignoredOtherFixtureReads,
      unattributedReads: entry.unattributedReads,
    });
  }

  let summary =
    `Readback for fixture ${targetFixtureId} across ${hosts.length} host(s): ` +
    `${bothPass} both-pass, ${mcpFailedCliFallback} mcp-failed-cli-fallback, ` +
    `${mcpPassOnly} mcp-pass-only, ${cliPassOnly} cli-pass-only, ` +
    `${failed} failed, ${unknown} unknown ` +
    `(${ignoredOtherFixtureReads} other-fixture read(s) ignored).`;

  const optional = {};
  if (root.skillSync !== undefined && root.skillSync !== null) {
    const skillSync = analyzeSkillSync(root.skillSync);
    optional.skillSync = skillSync;
    summary +=
      ` SkillSync identity credit: ${skillSync.credit}` +
      (skillSync.sourceRelation ? ` (${skillSync.sourceRelation})` : '') +
      `; ${skillSync.counts.verified}/${skillSync.counts.results} result(s) verified` +
      (skillSync.missingObservations.length ? `; missing: ${skillSync.missingObservations.join(', ')}` : '') +
      '.';
  }
  if (root.cliProvenance !== undefined && root.cliProvenance !== null) {
    const cliProvenance = analyzeCliProvenance(root.cliProvenance);
    optional.cliProvenance = cliProvenance;
    summary +=
      ` CLI provenance: ${cliProvenance.credit}` +
      (cliProvenance.reasons.length ? ` (${cliProvenance.reasons.join(', ')})` : '') +
      '.';
  }

  return {
    summary,
    ...optional,
    fixtureId: targetFixtureId,
    counts: {
      hosts: hosts.length,
      bothPass,
      mcpFailedCliFallback,
      cliFailedMcpPass,
      mcpPassOnly,
      cliPassOnly,
      failed,
      unknown,
      matchingReads: matchingReadsCount,
      ignoredOtherFixtureReads,
      unattributedReads,
      unprovenReads,
      duplicateReadsIgnored,
    },
    ignoredFixtureIds: [...ignoredFixturesSet].sort(),
    hosts,
  };
}
