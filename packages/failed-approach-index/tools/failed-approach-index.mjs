import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const FAILURE_OUTCOMES = new Set([
  'fail',
  'failed',
  'failure',
  'error',
  'errored',
  'crash',
  'crashed',
  'timeout',
  'timed-out',
]);

const PASS_OUTCOMES = new Set(['pass', 'passed', 'ok', 'success', 'succeeded', 'green']);

function normalizeOptionalText(value, label, max = 512) {
  if (value === null || value === undefined) return null;
  const text = requireText(value, label, max).trim();
  return text || null;
}

function normalizeRequiredText(value, label, max = 512) {
  const text = requireText(value, label, max).trim();
  if (!text) {
    throw new InputError(label + ' must be non-empty text.');
  }
  return text;
}

function classifyOutcome(rawOutcome) {
  if (!rawOutcome) return 'unknown';
  const key = rawOutcome.toLowerCase();
  if (FAILURE_OUTCOMES.has(key)) return 'failed';
  if (PASS_OUTCOMES.has(key)) return 'passed';
  return 'unknown';
}

function compareText(a, b) {
  const left = a ?? '';
  const right = b ?? '';
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    return (
      compareText(a.revision, b.revision) ||
      compareText(a.approachId, b.approachId) ||
      compareText(a.testId, b.testId) ||
      compareText(a.outcome, b.outcome) ||
      compareText(a.reason, b.reason)
    );
  });
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawPrior = requireArray(root.prior, 'prior');
  const rawCandidate = requireRecord(root.candidate, 'candidate');

  const candidate = {
    revision: normalizeOptionalText(rawCandidate.revision, 'candidate.revision', 256),
    approachId: normalizeRequiredText(rawCandidate.approachId, 'candidate.approachId', 256),
    testId: normalizeRequiredText(rawCandidate.testId, 'candidate.testId', 256),
  };

  const seenKeys = new Set();
  let duplicateRecordsIgnored = 0;

  const exactMatches = [];
  const historicalMatches = [];
  const unverifiedMatches = [];
  const unknownOutcomeMatches = [];
  const nonFailureMatches = [];
  const relatedApproachFailures = [];

  for (let i = 0; i < rawPrior.length; i += 1) {
    const row = requireRecord(rawPrior[i], `prior[${i}]`);
    const revision = normalizeOptionalText(row.revision, `prior[${i}].revision`, 256);
    const approachId = normalizeRequiredText(row.approachId, `prior[${i}].approachId`, 256);
    const testId = normalizeRequiredText(row.testId, `prior[${i}].testId`, 256);
    const outcomeRaw = normalizeOptionalText(row.outcome, `prior[${i}].outcome`, 128);
    const reason = normalizeOptionalText(row.reason, `prior[${i}].reason`, 4096);
    const outcomeCategory = classifyOutcome(outcomeRaw);

    const dedupeKey = JSON.stringify([
      revision,
      approachId,
      testId,
      outcomeRaw ? outcomeRaw.toLowerCase() : null,
      reason,
    ]);
    if (seenKeys.has(dedupeKey)) {
      duplicateRecordsIgnored += 1;
      continue;
    }
    seenKeys.add(dedupeKey);

    const sameApproach = approachId === candidate.approachId;
    const sameTest = testId === candidate.testId;
    if (!sameApproach) continue;

    const revisionUnknown = candidate.revision === null || revision === null;
    const revisionChanged = !revisionUnknown && revision !== candidate.revision;

    const assumptionDeltas = [];
    const changedAssumptions = [];

    if (!sameTest) {
      changedAssumptions.push('test-changed');
      assumptionDeltas.push({ field: 'testId', prior: testId, candidate: candidate.testId });
    }
    if (revisionUnknown) {
      changedAssumptions.push('revision-unknown');
      assumptionDeltas.push({ field: 'revision', prior: revision, candidate: candidate.revision });
    } else if (revisionChanged) {
      changedAssumptions.push('revision-changed');
      assumptionDeltas.push({ field: 'revision', prior: revision, candidate: candidate.revision });
    }

    const baseRecord = {
      revision,
      approachId,
      testId,
      outcome: outcomeRaw,
      outcomeCategory,
      reason,
      hasReason: reason !== null,
      changedAssumptions,
      assumptionDeltas,
    };

    if (!sameTest) {
      if (outcomeCategory === 'failed') {
        relatedApproachFailures.push(baseRecord);
      }
      continue;
    }

    if (outcomeCategory === 'failed') {
      if (revisionUnknown) {
        unverifiedMatches.push(baseRecord);
      } else if (!revisionChanged) {
        exactMatches.push({
          ...baseRecord,
          recommendation: 'inspect-prior-evidence',
        });
      } else {
        historicalMatches.push(baseRecord);
      }
    } else if (outcomeCategory === 'unknown') {
      unknownOutcomeMatches.push(baseRecord);
    } else {
      nonFailureMatches.push(baseRecord);
    }
  }

  const sortedExact = sortEntries(exactMatches);
  const sortedHistorical = sortEntries(historicalMatches);
  const sortedUnverified = sortEntries(unverifiedMatches);
  const sortedUnknownOutcome = sortEntries(unknownOutcomeMatches);
  const sortedNonFailure = sortEntries(nonFailureMatches);
  const sortedRelated = sortEntries(relatedApproachFailures);

  const changedAssumptionsSummary = [
    ...new Set([
      ...sortedHistorical.flatMap(item => item.changedAssumptions),
      ...sortedUnverified.flatMap(item => item.changedAssumptions),
    ]),
  ].sort();

  let recommendation;
  if (sortedExact.length > 0) {
    recommendation = 'inspect-prior-evidence';
  } else if (sortedHistorical.length > 0) {
    recommendation = 'review-historical-evidence';
  } else if (sortedUnverified.length > 0 || sortedUnknownOutcome.length > 0 || candidate.revision === null) {
    recommendation = 'unknown';
  } else {
    recommendation = 'no-prior-failure';
  }

  const applicableFailures = sortedExact.length + sortedHistorical.length + sortedUnverified.length;
  const missingReasonCount = [...sortedExact, ...sortedHistorical, ...sortedUnverified].filter(
    item => !item.hasReason
  ).length;

  const summary =
    `Candidate ${candidate.approachId} on ${candidate.testId} (revision ${candidate.revision ?? 'unknown'}): ` +
    `${sortedExact.length} exact-revision failure(s), ${sortedHistorical.length} changed-revision historical failure(s), ` +
    `${sortedUnverified.length} unverified-revision failure(s); recommendation: ${recommendation}.`;

  return {
    summary,
    recommendation,
    candidate,
    changedAssumptions: changedAssumptionsSummary,
    counts: {
      priorRecords: rawPrior.length,
      applicableFailures,
      exactRevisionFailures: sortedExact.length,
      changedRevisionFailures: sortedHistorical.length,
      unverifiedRevisionFailures: sortedUnverified.length,
      unknownOutcomeMatches: sortedUnknownOutcome.length,
      nonFailureMatches: sortedNonFailure.length,
      relatedApproachFailures: sortedRelated.length,
      missingReasonCount,
      duplicateRecordsIgnored,
    },
    exactMatches: sortedExact,
    historicalMatches: sortedHistorical,
    unverifiedMatches: sortedUnverified,
    unknownOutcomeMatches: sortedUnknownOutcome,
    nonFailureMatches: sortedNonFailure,
    relatedApproachFailures: sortedRelated,
  };
}
