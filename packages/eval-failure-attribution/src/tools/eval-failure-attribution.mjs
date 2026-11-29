import { FixtureInputError } from '../contract.mjs';
export const description =
  'Attribute each eval case to harness failure, assertion failure, timeout, skipped, passed or missing native assertion data from structured events and phase-triage receipt metadata.';

export const usage =
  'Supply schemaVersion 1 JSON with cases[{caseId, expectedAssertions?, phaseTriage?: {receipt}, events?: [{seq, type, stage?, assertionId?, exitCode?}]}]; a pass needs case_start, case_end and captured expected assertions or a verified exit 0.';

// Receipt semantics mirror phase-triage as pinned in its engine.json (read-only):
// engine flipcyde101/github-work-workflow commit 0d0a0af94dfd37c52b298e39553d1cd395f317b0,
// tree e136ddec3961518948b9cd4b799d91a40ff66e4d, src/toolkit-lab.mjs phase-triage section.
// The receipt input form is `receipt` with positional stepStatuses, stepExitCodes and nativeTestExit.
const PHASE_TRIAGE_PIN = '0d0a0af94dfd37c52b298e39553d1cd395f317b0';
const PHASES = ['source', 'dependencies', 'test'];

const TOP_KEYS = new Set(['schemaVersion', 'cases']);
const CASE_KEYS = new Set(['caseId', 'phaseTriage', 'events', 'expectedAssertions']);
const TRIAGE_KEYS = new Set(['receipt']);
const RECEIPT_KEYS = new Set([
  'requestId', 'id', 'status', 'commit', 'tree', 'profile', 'stepStatuses', 'stepExitCodes', 'nativeTestExit'
]);
const EVENT_KEYS = new Set(['seq', 'type', 'stage', 'assertionId', 'exitCode', 'reasonCode']);

const EVENT_TYPES = new Set([
  'case_start', 'case_end', 'harness_error', 'assertion_pass', 'assertion_fail', 'timeout', 'skipped', 'native_exit'
]);
const EVENT_STAGES = new Set(['source', 'dependencies', 'test', 'finalize']);
const BUILD_STATES = new Set([
  'QUEUED', 'PENDING', 'WORKING', 'SUCCESS', 'FAILURE', 'TIMEOUT', 'CANCELLED', 'EXPIRED', 'INTERNAL_ERROR', 'UNKNOWN'
]);
const STEP_STATES = new Set([...BUILD_STATES, 'SKIPPED']);
const DEFINITE_FAILURE = new Set(['FAILURE', 'TIMEOUT', 'INTERNAL_ERROR', 'EXPIRED', 'CANCELLED']);
const STARTED = new Set(['SUCCESS', 'FAILURE', 'TIMEOUT', 'WORKING']);
const NOT_RUN = new Set(['SKIPPED', 'QUEUED', 'PENDING', 'CANCELLED']);
const IN_FLIGHT = new Set(['QUEUED', 'PENDING', 'WORKING']);

const FAILURE_CLASSES = new Set(['harness_failure', 'assertion_failure', 'timeout', 'conflicting_evidence']);
const UNKNOWN_CLASSES = new Set(['skipped', 'no_native_assertion_data']);

const MAX_CASES = 512;
const MAX_EVENTS = 256;
const MAX_STEPS = 8;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new FixtureInputError(`${label} has an unsupported field.`);
  }
}

function safeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new FixtureInputError(`${label} must be a safe identifier string.`);
  }
  return value;
}

function exitCode(value, label, nullable) {
  if (value === null && nullable) return null;
  if (!Number.isInteger(value) || value < -255 || value > 255) {
    throw new FixtureInputError(`${label} must be an integer exit code between -255 and 255.`);
  }
  return value;
}

function parseReceipt(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  assertAllowedKeys(raw, RECEIPT_KEYS, label);
  for (const key of ['requestId', 'id', 'commit', 'tree', 'profile']) {
    if (raw[key] !== undefined && raw[key] !== null) safeId(raw[key], `${label}.${key}`);
  }
  if (typeof raw.status !== 'string') throw new FixtureInputError(`${label}.status must be a string provider status.`);
  const providerStatus = BUILD_STATES.has(raw.status) ? raw.status : 'UNKNOWN';
  const rawSteps = raw.stepStatuses ?? [];
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_STEPS) {
    throw new FixtureInputError(`${label}.stepStatuses must be a bounded array.`);
  }
  const stepStatuses = rawSteps.map((s, i) => {
    if (typeof s !== 'string') throw new FixtureInputError(`${label}.stepStatuses[${i}] must be a string.`);
    return STEP_STATES.has(s) ? s : 'UNKNOWN';
  });
  const rawExits = raw.stepExitCodes ?? [];
  if (!Array.isArray(rawExits) || rawExits.length > MAX_STEPS) {
    throw new FixtureInputError(`${label}.stepExitCodes must be a bounded array.`);
  }
  const stepExitCodes = rawExits.map((c, i) => exitCode(c, `${label}.stepExitCodes[${i}]`, true));
  let native = raw.nativeTestExit;
  if (native === undefined || native === null) native = [];
  if (!Array.isArray(native)) native = [native];
  if (native.length > 32) throw new FixtureInputError(`${label}.nativeTestExit must be a bounded array.`);
  const nativeValues = native.map((c, i) => exitCode(c, `${label}.nativeTestExit[${i}]`, false));
  return { providerStatus, stepStatuses, stepExitCodes, nativeValues };
}

function parseEvents(raw, label) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_EVENTS) throw new FixtureInputError(`${label} must be a bounded array.`);
  let lastSeq = -1;
  return raw.map((item, i) => {
    const el = `${label}[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${el} must be an object.`);
    assertAllowedKeys(item, EVENT_KEYS, el);
    if (!Number.isInteger(item.seq) || item.seq < 0) throw new FixtureInputError(`${el}.seq must be a non-negative integer.`);
    if (item.seq <= lastSeq) throw new FixtureInputError(`${el}.seq must increase strictly across events.`);
    lastSeq = item.seq;
    if (typeof item.type !== 'string' || !EVENT_TYPES.has(item.type)) {
      throw new FixtureInputError(`${el}.type must be a known event type.`);
    }
    if (item.stage !== undefined && (typeof item.stage !== 'string' || !EVENT_STAGES.has(item.stage))) {
      throw new FixtureInputError(`${el}.stage must be source, dependencies, test or finalize.`);
    }
    if (item.type === 'harness_error' && item.stage === undefined) {
      throw new FixtureInputError(`${el}.stage is required for a harness_error event.`);
    }
    if ((item.type === 'assertion_pass' || item.type === 'assertion_fail') && item.assertionId === undefined) {
      throw new FixtureInputError(`${el}.assertionId is required for assertion events.`);
    }
    if (item.assertionId !== undefined) safeId(item.assertionId, `${el}.assertionId`);
    if (item.reasonCode !== undefined) safeId(item.reasonCode, `${el}.reasonCode`);
    if (item.type === 'native_exit') {
      exitCode(item.exitCode, `${el}.exitCode`, false);
    } else if (item.exitCode !== undefined) {
      throw new FixtureInputError(`${el}.exitCode is only valid for a native_exit event.`);
    }
    return {
      index: i,
      type: item.type,
      stage: item.stage ?? null,
      exitCode: item.exitCode ?? null,
      assertionId: item.assertionId ?? null
    };
  });
}

function parseCases(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CASES) {
    throw new FixtureInputError('cases must be a non-empty bounded array.');
  }
  const ids = new Set();
  return raw.map((item, i) => {
    const label = `cases[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(item, CASE_KEYS, label);
    const caseId = safeId(item.caseId, `${label}.caseId`);
    if (ids.has(caseId)) throw new FixtureInputError(`${label}.caseId duplicates an earlier case.`);
    ids.add(caseId);
    let receipt = null;
    if (item.phaseTriage !== undefined && item.phaseTriage !== null) {
      if (!isPlainObject(item.phaseTriage)) throw new FixtureInputError(`${label}.phaseTriage must be an object.`);
      assertAllowedKeys(item.phaseTriage, TRIAGE_KEYS, `${label}.phaseTriage`);
      receipt = parseReceipt(item.phaseTriage.receipt, `${label}.phaseTriage.receipt`);
    }
    let expectedAssertions = null;
    if (item.expectedAssertions !== undefined && item.expectedAssertions !== null) {
      if (!Array.isArray(item.expectedAssertions) || item.expectedAssertions.length < 1 || item.expectedAssertions.length > MAX_EVENTS) {
        throw new FixtureInputError(`${label}.expectedAssertions must be a non-empty bounded array of assertion ids.`);
      }
      expectedAssertions = item.expectedAssertions.map((id, j) => safeId(id, `${label}.expectedAssertions[${j}]`));
      if (new Set(expectedAssertions).size !== expectedAssertions.length) {
        throw new FixtureInputError(`${label}.expectedAssertions must not contain duplicates.`);
      }
    }
    return { index: i, caseId, receipt, expectedAssertions, events: parseEvents(item.events, `${label}.events`) };
  });
}

function phaseView(receipt) {
  const phases = PHASES.map((name, i) => ({
    phase: name,
    status: receipt.stepStatuses[i] ?? 'not_reported',
    providerExit: receipt.stepExitCodes[i] ?? null
  }));
  const failedIndex = phases.findIndex((p) => DEFINITE_FAILURE.has(p.status));
  const brokenBefore = (idx) => phases.slice(0, idx).some((p) => DEFINITE_FAILURE.has(p.status));
  const sequenceConflict = phases.some((p, idx) => STARTED.has(p.status) && brokenBefore(idx));
  const test = phases[2];
  let testsReached = 'unknown';
  if (test.status === 'SKIPPED') testsReached = 'no';
  else if (test.status === 'not_reported' || NOT_RUN.has(test.status)) testsReached = brokenBefore(2) ? 'no' : 'unknown';
  else if (STARTED.has(test.status)) testsReached = brokenBefore(2) ? 'conflicting' : 'yes';

  const distinct = [...new Set(receipt.nativeValues)];
  let nativeExit = null;
  let nativeEvidence = 'not_reported';
  if (distinct.length === 1) {
    nativeExit = distinct[0];
    nativeEvidence = 'one_unique_reported_value';
  } else if (distinct.length > 1) {
    nativeEvidence = 'conflicting_reported_values';
  }
  let nativeStatus = 'unknown';
  if (nativeExit !== null) {
    if (testsReached === 'yes') nativeStatus = nativeExit === 0 ? 'passed' : 'failed';
    else nativeStatus = testsReached === 'conflicting' ? 'conflicting' : 'unverified_exit';
  }
  return {
    providerStatus: receipt.providerStatus,
    phases,
    failedIndex,
    sequenceConflict,
    testsReached,
    nativeExit,
    nativeEvidence,
    nativeStatus,
    allSuccess: phases.every((p) => p.status === 'SUCCESS')
  };
}

function attribute(caseData) {
  const tri = caseData.receipt ? phaseView(caseData.receipt) : null;
  const events = caseData.events;
  const of = (type) => events.filter((e) => e.type === type);
  const harness = of('harness_error');
  const passes = of('assertion_pass').length;
  const fails = of('assertion_fail').length;
  const timeouts = of('timeout');
  const skipped = of('skipped');
  const nativeEvents = of('native_exit');
  const assertionEvents = passes + fails;
  const reasons = [];
  const conflicts = [];

  const eventExitValues = [...new Set(nativeEvents.map((e) => e.exitCode))];
  if (eventExitValues.length > 1) conflicts.push('conflicting_native_exit_events');
  const eventExit = eventExitValues.length === 1 ? eventExitValues[0] : null;
  if (tri && tri.nativeEvidence === 'conflicting_reported_values') conflicts.push('conflicting_native_exit_markers');
  if (tri && tri.nativeExit !== null && eventExit !== null && tri.nativeExit !== eventExit) {
    conflicts.push('receipt_and_event_exit_differ');
  }
  const exitValue = eventExit ?? (tri ? tri.nativeExit : null);

  if (skipped.length > 0 && (assertionEvents > 0 || harness.length > 0 || timeouts.length > 0)) {
    conflicts.push('skipped_with_execution_evidence');
  }
  if (assertionEvents > 0 && tri && (tri.testsReached === 'no' || tri.testsReached === 'conflicting')) {
    conflicts.push('assertion_events_without_verified_test_phase');
  }
  if (tri && tri.sequenceConflict) conflicts.push('stage_sequence_conflict');
  const executionFailureEvidence = fails > 0 || harness.length > 0 || timeouts.length > 0;
  if (tri && tri.providerStatus === 'SUCCESS' && executionFailureEvidence) {
    conflicts.push('provider_success_with_failure_events');
  }
  if (tri && tri.providerStatus === 'FAILURE' && tri.allSuccess && events.length === 0) {
    conflicts.push('provider_failure_with_all_phases_success');
  }
  if (exitValue === 0 && fails > 0) conflicts.push('exit_zero_with_failed_assertion');
  if (exitValue !== null && exitValue !== 0 && fails === 0 && passes > 0 && harness.length === 0 && timeouts.length === 0) {
    conflicts.push('nonzero_exit_with_only_passing_assertions');
  }
  const preFinalizeHarness = harness.filter((h) => h.stage !== 'finalize');
  if (preFinalizeHarness.length > 0 && assertionEvents > 0) {
    conflicts.push('harness_error_before_finalize_with_assertion_events');
  }

  let cls;
  let stage = null;
  const proof = { mode: null, expected: null, captured: null, missing: null };
  if (conflicts.length > 0) {
    cls = 'conflicting_evidence';
    reasons.push(...conflicts);
  } else if (
    timeouts.length > 0 ||
    (tri && (tri.providerStatus === 'TIMEOUT' || tri.phases.some((p) => p.status === 'TIMEOUT')))
  ) {
    cls = 'timeout';
    const timedPhase = tri ? tri.phases.find((p) => p.status === 'TIMEOUT') : null;
    stage = timeouts.find((t) => t.stage)?.stage ?? (timedPhase ? timedPhase.phase : 'unverified');
    reasons.push(stage === 'unverified' ? 'timeout_stage_unverified' : 'timeout_stage_verified');
  } else if (skipped.length > 0 || (tri && tri.phases[2].status === 'SKIPPED')) {
    cls = 'skipped';
    reasons.push('case_not_executed');
  } else if (harness.length > 0 && !(fails > 0 && preFinalizeHarness.length === 0)) {
    cls = 'harness_failure';
    stage = harness[0].stage;
    reasons.push('harness_error_event');
  } else if (fails > 0) {
    cls = 'assertion_failure';
    stage = 'test';
    reasons.push('assertion_fail_event');
    if (harness.length > 0) reasons.push('harness_error_during_finalize');
  } else if (tri && tri.failedIndex >= 0 && tri.failedIndex < 2 && assertionEvents === 0) {
    cls = 'harness_failure';
    stage = PHASES[tri.failedIndex];
    reasons.push('verified_pre_test_phase_failed');
  } else if (assertionEvents > 0) {
    // Only passing assertion events remain. A pass needs a completed case, proof that the expected assertions
    // were all captured (or a verified exit 0), and no contradicting phase-triage cue for the test phase.
    const contradictions = [];
    if (tri) {
      if (DEFINITE_FAILURE.has(tri.phases[2].status)) contradictions.push('test_phase_failed_with_passing_assertions');
      if (tri.providerStatus !== 'SUCCESS' && tri.providerStatus !== 'UNKNOWN' && !IN_FLIGHT.has(tri.providerStatus)) {
        contradictions.push('provider_not_success_with_passing_assertions');
      }
      if (tri.phases.some((p) => p.providerExit !== null && p.providerExit !== 0)) {
        contradictions.push('provider_step_exit_nonzero_with_passing_assertions');
      }
    }
    if (contradictions.length > 0) {
      cls = 'conflicting_evidence';
      reasons.push(...contradictions);
    } else {
      const missingProof = [];
      const startAt = events.findIndex((e) => e.type === 'case_start');
      const endAt = events.findLastIndex((e) => e.type === 'case_end');
      const firstAssertion = events.findIndex((e) => e.type === 'assertion_pass' || e.type === 'assertion_fail');
      const lastAssertion = events.findLastIndex((e) => e.type === 'assertion_pass' || e.type === 'assertion_fail');
      if (startAt < 0) missingProof.push('case_start_missing');
      else if (startAt > firstAssertion) missingProof.push('case_start_after_assertions');
      if (endAt < 0) missingProof.push('case_completion_missing');
      else if (endAt < lastAssertion) missingProof.push('case_end_before_assertions');
      if (tri && tri.testsReached !== 'yes') missingProof.push('test_phase_not_verified_reached');

      const passedIds = new Set(events.filter((e) => e.type === 'assertion_pass').map((e) => e.assertionId));
      const verifiedExitZero = eventExit === 0 || (tri !== null && tri.nativeStatus === 'passed');
      if (caseData.expectedAssertions) {
        const absent = caseData.expectedAssertions.filter((id) => !passedIds.has(id));
        proof.mode = 'expected_assertions';
        proof.expected = caseData.expectedAssertions.length;
        proof.captured = caseData.expectedAssertions.length - absent.length;
        proof.missing = absent.length;
        if (absent.length > 0) missingProof.push('expected_assertions_not_all_captured');
      } else if (verifiedExitZero) {
        proof.mode = 'native_exit_zero';
      } else {
        proof.mode = 'none';
        missingProof.push('assertion_completeness_unproven');
      }
      if (missingProof.length > 0) {
        cls = 'no_native_assertion_data';
        reasons.push(...missingProof);
      } else {
        cls = 'passed';
        stage = 'test';
        reasons.push('all_assertions_passed');
      }
    }
  } else {
    cls = 'no_native_assertion_data';
    if (!tri && events.length === 0) reasons.push('no_evidence_supplied');
    else if (tri && tri.testsReached === 'yes' && tri.nativeStatus === 'failed') reasons.push('test_phase_failed_without_assertion_events');
    else if (tri && tri.testsReached === 'yes') reasons.push('test_phase_reached_without_assertion_events');
    else if (tri && IN_FLIGHT.has(tri.providerStatus)) reasons.push('provider_not_finished');
    else if (tri && tri.providerStatus !== 'SUCCESS') reasons.push('provider_failure_without_stage_evidence');
    else reasons.push('no_assertion_events');
  }

  let nativeExit;
  if (exitValue !== null) {
    nativeExit = { value: exitValue, evidence: eventExit !== null ? 'event' : 'phase_triage_receipt' };
  } else if (tri && tri.nativeEvidence === 'conflicting_reported_values') {
    nativeExit = { value: null, evidence: 'conflicting_reported_values' };
  } else {
    nativeExit = { value: null, evidence: 'not_reported' };
  }
  if (tri && tri.nativeExit !== null && tri.testsReached !== 'yes') nativeExit.verified = false;
  if (tri && tri.nativeExit !== null && tri.testsReached === 'yes') nativeExit.verified = true;

  return {
    caseId: caseData.caseId,
    class: cls,
    stage,
    reasons,
    providerStatus: tri ? tri.providerStatus : null,
    testsReached: tri ? tri.testsReached : null,
    verifiedPhases: tri ? tri.phases.map((p) => ({ phase: p.phase, status: p.status })) : null,
    nativeExit,
    assertions: { passed: passes, failed: fails },
    assertionProof: proof,
    evidence: { phaseTriageReceipt: tri !== null, eventCount: events.length }
  };
}

const FINDING_CODES = {
  harness_failure: ['HARNESS_FAILURE', 'The harness failed before or outside the assertions'],
  assertion_failure: ['ASSERTION_FAILURE', 'At least one native assertion failed'],
  timeout: ['CASE_TIMEOUT', 'The case timed out'],
  skipped: ['CASE_SKIPPED', 'The case was skipped and produced no verdict'],
  no_native_assertion_data: ['NO_NATIVE_ASSERTION_DATA', 'No native assertion data exists, so no exit state is guessed'],
  conflicting_evidence: ['CONFLICTING_EVIDENCE', 'Events and receipt metadata contradict each other']
};

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('Input must be a plain JSON object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');
  assertAllowedKeys(input, TOP_KEYS, 'eval-failure-attribution input');
  const cases = parseCases(input.cases);

  const results = cases.map(attribute);
  const findings = [];
  const counts = {};
  results.forEach((result, i) => {
    counts[result.class] = (counts[result.class] ?? 0) + 1;
    const entry = FINDING_CODES[result.class];
    if (entry) {
      const stagePart = result.stage ? ` at stage ${result.stage}` : '';
      findings.push({
        code: entry[0],
        path: `cases[${i}]`,
        message: `${entry[1]}${stagePart} (case ${result.caseId}; ${result.reasons.join(', ')}).`
      });
    }
  });

  let status = 'pass';
  if (results.some((r) => FAILURE_CLASSES.has(r.class))) status = 'fail';
  else if (results.some((r) => UNKNOWN_CLASSES.has(r.class))) status = 'unknown';

  return {
    status,
    findings,
    details: {
      caseCount: results.length,
      classCounts: counts,
      cases: results,
      sources: {
        phaseTriage: `engine commit ${PHASE_TRIAGE_PIN}, receipt form with positional stepStatuses and nativeTestExit`,
        positionalPhaseNames: PHASES
      },
      note: 'Provider status is reported separately and never decides the class alone. A native exit is verified only when the test phase is verified as reached.'
    }
  };
}
