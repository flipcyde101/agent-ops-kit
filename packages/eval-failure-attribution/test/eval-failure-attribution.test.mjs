import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FixtureInputError, loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/eval-failure-attribution.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/eval-failure-attribution.json', import.meta.url));

function receipt(status, stepStatuses, nativeTestExit = []) {
  return { receipt: { status, stepStatuses, stepExitCodes: [null, null, null], nativeTestExit } };
}

function one(caseData) {
  const r = evaluate({ schemaVersion: 1, cases: [{ caseId: 'c1', ...caseData }] });
  return { result: r, case: r.details.cases[0] };
}

test('description and usage are single line strings', () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
});

test('saved example loads and attributes distinct classes via evaluator and CLI', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'fail');
  const byId = Object.fromEntries(result.details.cases.map((c) => [c.caseId, c]));
  assert.equal(byId['case-dependency-setup'].class, 'harness_failure');
  assert.equal(byId['case-dependency-setup'].stage, 'dependencies');
  assert.equal(byId['case-real-assertion'].class, 'assertion_failure');
  assert.equal(byId['case-no-assertion-data'].class, 'no_native_assertion_data');
  assert.equal(byId['case-timeout'].class, 'timeout');
  assert.equal(byId['case-timeout'].stage, 'test');
  assert.equal(byId['case-skipped'].class, 'skipped');
  assert.equal(byId['case-complete-pass'].class, 'passed');
  assert.equal(byId['case-complete-pass'].assertionProof.mode, 'expected_assertions');
  assert.equal(byId['case-complete-pass'].assertionProof.missing, 0);
  assert.equal(result.details.classCounts.passed, 1);
  // The first three share the same provider status but must differ by verified stage evidence.
  assert.equal(byId['case-dependency-setup'].providerStatus, 'FAILURE');
  assert.equal(byId['case-real-assertion'].providerStatus, 'FAILURE');
  assert.equal(byId['case-no-assertion-data'].providerStatus, 'FAILURE');
  assert.equal(new Set(['case-dependency-setup', 'case-real-assertion', 'case-no-assertion-data'].map((id) => byId[id].class)).size, 3);

  const cli = spawnSync(process.execPath, ['cli.mjs', 'eval-failure-attribution', 'examples/eval-failure-attribution.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).tool, 'eval-failure-attribution');
});

test('identical provider failure with different verified stages gives different classes', () => {
  const setup = one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'FAILURE', 'QUEUED']), events: [] });
  const source = one({ phaseTriage: receipt('FAILURE', ['FAILURE', 'QUEUED', 'QUEUED']), events: [] });
  const tests = one({
    phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE'], [1]),
    events: [{ seq: 1, type: 'assertion_fail', assertionId: 'a1' }]
  });
  assert.equal(setup.case.providerStatus, 'FAILURE');
  assert.equal(tests.case.providerStatus, 'FAILURE');
  assert.equal(setup.case.class, 'harness_failure');
  assert.equal(setup.case.stage, 'dependencies');
  assert.equal(source.case.class, 'harness_failure');
  assert.equal(source.case.stage, 'source');
  assert.equal(tests.case.class, 'assertion_failure');
  assert.equal(tests.case.nativeExit.value, 1);
  assert.equal(tests.case.nativeExit.verified, true);
});

test('a harness error event is a harness failure and not an assertion failure', () => {
  const r = one({
    events: [
      { seq: 1, type: 'case_start' },
      { seq: 2, type: 'harness_error', stage: 'test', reasonCode: 'runner-crashed' }
    ]
  });
  assert.equal(r.case.class, 'harness_failure');
  assert.equal(r.case.stage, 'test');
  assert.equal(r.result.status, 'fail');
  assert.equal(r.result.findings[0].code, 'HARNESS_FAILURE');
});

test('finalize harness error after failed assertion stays an assertion failure; after passes it is a harness failure', () => {
  const failed = one({
    events: [
      { seq: 1, type: 'assertion_fail', assertionId: 'a1' },
      { seq: 2, type: 'harness_error', stage: 'finalize' }
    ]
  });
  assert.equal(failed.case.class, 'assertion_failure');
  assert.ok(failed.case.reasons.includes('harness_error_during_finalize'));

  const passed = one({
    events: [
      { seq: 1, type: 'assertion_pass', assertionId: 'a1' },
      { seq: 2, type: 'harness_error', stage: 'finalize' }
    ]
  });
  assert.equal(passed.case.class, 'harness_failure');
  assert.equal(passed.case.stage, 'finalize');
});

test('timeout is distinct and records whether its stage was verified', () => {
  const verified = one({ phaseTriage: receipt('TIMEOUT', ['SUCCESS', 'TIMEOUT', 'QUEUED']), events: [] });
  assert.equal(verified.case.class, 'timeout');
  assert.equal(verified.case.stage, 'dependencies');

  const eventStage = one({ events: [{ seq: 1, type: 'timeout', stage: 'test' }] });
  assert.equal(eventStage.case.stage, 'test');

  const unverified = one({ phaseTriage: { receipt: { status: 'TIMEOUT' } } });
  assert.equal(unverified.case.class, 'timeout');
  assert.equal(unverified.case.stage, 'unverified');
  assert.ok(unverified.case.reasons.includes('timeout_stage_unverified'));
});

test('skipped is unknown and never counted as a pass or failure', () => {
  const byEvent = one({ events: [{ seq: 1, type: 'skipped', reasonCode: 'filtered' }] });
  assert.equal(byEvent.case.class, 'skipped');
  assert.equal(byEvent.result.status, 'unknown');

  const byPhase = one({ phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SKIPPED']), events: [] });
  assert.equal(byPhase.case.class, 'skipped');
});

test('absence of native assertion data is unknown and no exit state is guessed', () => {
  const nothing = one({});
  assert.equal(nothing.case.class, 'no_native_assertion_data');
  assert.deepEqual(nothing.case.reasons, ['no_evidence_supplied']);
  assert.deepEqual(nothing.case.nativeExit, { value: null, evidence: 'not_reported' });
  assert.equal(nothing.result.status, 'unknown');

  const providerOnlySuccess = one({ phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS']) });
  assert.equal(providerOnlySuccess.case.class, 'no_native_assertion_data');
  assert.equal(providerOnlySuccess.case.nativeExit.value, null);

  const testFailedNoData = one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE']) });
  assert.equal(testFailedNoData.case.class, 'no_native_assertion_data');
  assert.deepEqual(testFailedNoData.case.reasons, ['test_phase_reached_without_assertion_events']);

  const withExit = one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE'], [2]) });
  assert.deepEqual(withExit.case.reasons, ['test_phase_failed_without_assertion_events']);
  assert.equal(withExit.case.nativeExit.value, 2);

  const cancelled = one({ phaseTriage: receipt('CANCELLED', []) });
  assert.equal(cancelled.case.class, 'no_native_assertion_data');
  assert.deepEqual(cancelled.case.reasons, ['provider_failure_without_stage_evidence']);

  const queued = one({ phaseTriage: receipt('QUEUED', []) });
  assert.deepEqual(queued.case.reasons, ['provider_not_finished']);
});

test('an unverified native exit is reported but flagged and not used to claim a stage', () => {
  const r = one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'FAILURE', 'QUEUED'], [1]) });
  assert.equal(r.case.class, 'harness_failure');
  assert.equal(r.case.nativeExit.value, 1);
  assert.equal(r.case.nativeExit.verified, false);
});

test('all-pass assertions without completion evidence are not a pass', () => {
  const r = one({
    phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [0]),
    events: [
      { seq: 1, type: 'assertion_pass', assertionId: 'a1' },
      { seq: 2, type: 'assertion_pass', assertionId: 'a2' },
      { seq: 3, type: 'native_exit', exitCode: 0 }
    ]
  });
  assert.equal(r.case.class, 'no_native_assertion_data');
  assert.equal(r.result.status, 'unknown');
  assert.deepEqual(r.case.assertions, { passed: 2, failed: 0 });
});

test('contradictory evidence is conflicting and fails', () => {
  const cases = [
    one({ phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [0]), events: [{ seq: 1, type: 'assertion_fail', assertionId: 'a1' }] }),
    one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'FAILURE', 'QUEUED']), events: [{ seq: 1, type: 'assertion_pass', assertionId: 'a1' }] }),
    one({ events: [{ seq: 1, type: 'skipped' }, { seq: 2, type: 'assertion_pass', assertionId: 'a1' }] }),
    one({ events: [{ seq: 1, type: 'assertion_fail', assertionId: 'a1' }, { seq: 2, type: 'native_exit', exitCode: 0 }] }),
    one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'SUCCESS']) }),
    one({ phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE'], [1, 2]) }),
    one({
      phaseTriage: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE'], [1]),
      events: [{ seq: 1, type: 'native_exit', exitCode: 3 }]
    }),
    one({ events: [{ seq: 1, type: 'harness_error', stage: 'dependencies' }, { seq: 2, type: 'assertion_pass', assertionId: 'a1' }] })
  ];
  for (const entry of cases) {
    assert.equal(entry.case.class, 'conflicting_evidence');
    assert.equal(entry.result.status, 'fail');
    assert.equal(entry.result.findings[0].code, 'CONFLICTING_EVIDENCE');
  }
  assert.ok(cases[0].case.reasons.includes('provider_success_with_failure_events'));
  assert.ok(cases[4].case.reasons.includes('provider_failure_with_all_phases_success'));
});

const start = (seq) => ({ seq, type: 'case_start' });
const end = (seq) => ({ seq, type: 'case_end' });
const pass = (seq, assertionId) => ({ seq, type: 'assertion_pass', assertionId });
const exit0 = (seq) => ({ seq, type: 'native_exit', exitCode: 0 });

test('all-pass completed case with captured expected assertions and a verified exit passes', () => {
  const r = one({
    expectedAssertions: ['a1', 'a2'],
    phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [0]),
    events: [start(1), pass(2, 'a1'), pass(3, 'a2'), exit0(4), end(5)]
  });
  assert.equal(r.case.class, 'passed');
  assert.equal(r.result.status, 'pass');
  assert.deepEqual(r.result.findings, []);
  assert.deepEqual(r.case.assertions, { passed: 2, failed: 0 });
  assert.deepEqual(r.case.assertionProof, { mode: 'expected_assertions', expected: 2, captured: 2, missing: 0 });

  const exitProof = one({ events: [start(1), pass(2, 'a1'), exit0(3), end(4)] });
  assert.equal(exitProof.case.class, 'passed');
  assert.equal(exitProof.case.assertionProof.mode, 'native_exit_zero');

  const receiptProof = one({
    phaseTriage: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [0]),
    events: [start(1), pass(2, 'a1'), end(3)]
  });
  assert.equal(receiptProof.case.class, 'passed');
});

test('a lone assertion_pass is unknown, not a pass', () => {
  const r = evaluate({ schemaVersion: 1, cases: [{ caseId: 'c1', events: [{ seq: 0, type: 'assertion_pass', assertionId: 'a1' }] }] });
  assert.equal(r.status, 'unknown');
  const c = r.details.cases[0];
  assert.equal(c.class, 'no_native_assertion_data');
  assert.deepEqual(c.reasons, ['case_start_missing', 'case_completion_missing', 'assertion_completeness_unproven']);
  assert.equal(r.findings[0].code, 'NO_NATIVE_ASSERTION_DATA');
});

test('partial capture of a passing case stays unknown', () => {
  const cases = {
    noEnd: [start(1), pass(2, 'a1'), exit0(3)],
    noStart: [pass(1, 'a1'), exit0(2), end(3)],
    endBefore: [start(1), end(2), pass(3, 'a1'), exit0(4)],
    startAfter: [pass(1, 'a1'), start(2), end(3), exit0(4)],
    noProof: [start(1), pass(2, 'a1'), end(3)]
  };
  for (const [name, events] of Object.entries(cases)) {
    const r = one({ events });
    assert.equal(r.case.class, 'no_native_assertion_data', name);
    assert.equal(r.result.status, 'unknown', name);
  }
  assert.ok(one({ events: cases.noEnd }).case.reasons.includes('case_completion_missing'));
  assert.ok(one({ events: cases.noStart }).case.reasons.includes('case_start_missing'));
  assert.ok(one({ events: cases.endBefore }).case.reasons.includes('case_end_before_assertions'));
  assert.ok(one({ events: cases.startAfter }).case.reasons.includes('case_start_after_assertions'));
  assert.deepEqual(one({ events: cases.noProof }).case.reasons, ['assertion_completeness_unproven']);

  const missingExpected = one({
    expectedAssertions: ['a1', 'a2'],
    events: [start(1), pass(2, 'a1'), exit0(3), end(4)]
  });
  assert.equal(missingExpected.case.class, 'no_native_assertion_data');
  assert.deepEqual(missingExpected.case.reasons, ['expected_assertions_not_all_captured']);
  assert.deepEqual(missingExpected.case.assertionProof, { mode: 'expected_assertions', expected: 2, captured: 1, missing: 1 });

  const unverifiedTestPhase = one({
    phaseTriage: { receipt: { status: 'SUCCESS', stepStatuses: ['SUCCESS', 'SUCCESS'] } },
    events: [start(1), pass(2, 'a1'), end(3)]
  });
  assert.equal(unverifiedTestPhase.case.class, 'no_native_assertion_data');
  assert.ok(unverifiedTestPhase.case.reasons.includes('test_phase_not_verified_reached'));
});

test('a complete passing case contradicted by bound test-phase failure or exit never passes', () => {
  const complete = [start(1), pass(2, 'a1'), exit0(3), end(4)];
  const variants = {
    phaseFailedAndExit: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE'], [1]),
    phaseFailedNoExit: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'FAILURE']),
    successWithFailedPhase: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'FAILURE']),
    receiptExitNonzero: receipt('SUCCESS', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [2]),
    providerFailureAllSteps: receipt('FAILURE', ['SUCCESS', 'SUCCESS', 'SUCCESS'], [0]),
    stepExitNonzero: {
      receipt: { status: 'SUCCESS', stepStatuses: ['SUCCESS', 'SUCCESS', 'SUCCESS'], stepExitCodes: [null, null, 3], nativeTestExit: [0] }
    },
    earlierStepExitNonzero: {
      receipt: { status: 'SUCCESS', stepStatuses: ['SUCCESS', 'SUCCESS', 'SUCCESS'], stepExitCodes: [1, null, null], nativeTestExit: [0] }
    }
  };
  for (const [name, phaseTriage] of Object.entries(variants)) {
    const r = one({ expectedAssertions: ['a1'], phaseTriage, events: complete });
    assert.notEqual(r.case.class, 'passed', name);
    assert.equal(r.case.class, 'conflicting_evidence', name);
    assert.equal(r.result.status, 'fail', name);
  }
  const reasons = (name) => one({ phaseTriage: variants[name], events: complete }).case.reasons;
  assert.ok(reasons('phaseFailedNoExit').includes('test_phase_failed_with_passing_assertions'));
  assert.ok(reasons('phaseFailedAndExit').includes('receipt_and_event_exit_differ'));
  assert.ok(reasons('stepExitNonzero').includes('provider_step_exit_nonzero_with_passing_assertions'));
  assert.ok(reasons('providerFailureAllSteps').includes('provider_not_success_with_passing_assertions'));
  assert.ok(reasons('receiptExitNonzero').includes('receipt_and_event_exit_differ'));
});

test('failure, harness, skipped and timeout verdicts stay separate when a case is fully captured', () => {
  assert.equal(
    one({ events: [start(1), pass(2, 'a1'), { seq: 3, type: 'assertion_fail', assertionId: 'a2' }, end(4)] }).case.class,
    'assertion_failure'
  );
  assert.equal(one({ events: [start(1), { seq: 2, type: 'harness_error', stage: 'source' }, end(3)] }).case.class, 'harness_failure');
  assert.equal(one({ events: [start(1), { seq: 2, type: 'skipped' }, end(3)] }).case.class, 'skipped');
  assert.equal(one({ events: [start(1), { seq: 2, type: 'timeout', stage: 'test' }, end(3)] }).case.class, 'timeout');
});

test('output never echoes provider identifiers or event reason codes', () => {
  const r = evaluate({
    schemaVersion: 1,
    cases: [{
      caseId: 'c1',
      phaseTriage: { receipt: { requestId: 'req-secret-marker', id: 'build-secret-marker', status: 'FAILURE', stepStatuses: ['FAILURE'] } },
      events: [{ seq: 1, type: 'harness_error', stage: 'source', reasonCode: 'reason-secret-marker' }]
    }]
  });
  assert.ok(!JSON.stringify(r).includes('secret-marker'));
});

test('expectedAssertions is validated with FixtureInputError', () => {
  const bad = (expectedAssertions) => () => evaluate({ schemaVersion: 1, cases: [{ caseId: 'c1', expectedAssertions }] });
  assert.throws(bad([]), FixtureInputError);
  assert.throws(bad('a1'), /expectedAssertions/);
  assert.throws(bad(['a1', 'a1']), /duplicates/);
  assert.throws(bad(['bad id']), FixtureInputError);
});

test('structural violations throw field-specific TypeError', () => {
  const cases = (c) => ({ schemaVersion: 1, cases: [{ caseId: 'c1', ...c }] });
  assert.throws(() => evaluate({ schemaVersion: 1 }), /cases/);
  assert.throws(() => evaluate({ schemaVersion: 1, cases: [] }), /cases/);
  assert.throws(() => evaluate({ schemaVersion: 1, cases: [{ caseId: 'c1' }, { caseId: 'c1' }] }), /duplicates/);
  assert.throws(() => evaluate(cases({ rawLog: 'stack' })), /unsupported field/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 2, type: 'case_start' }, { seq: 2, type: 'case_end' }] })), /seq must increase/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'bogus' }] })), /type/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'harness_error' }] })), /stage is required/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'assertion_fail' }] })), /assertionId/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'native_exit' }] })), /exitCode/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'case_start', exitCode: 0 }] })), /only valid/);
  assert.throws(() => evaluate(cases({ events: [{ seq: 1, type: 'case_start', stack: 'at x' }] })), /unsupported field/);
  assert.throws(() => evaluate(cases({ phaseTriage: { receipt: { stepStatuses: [] } } })), /status/);
  assert.throws(() => evaluate(cases({ phaseTriage: { receipt: { status: 'FAILURE', log: 'x' } } })), /unsupported field/);
  assert.throws(() => evaluate(cases({ phaseTriage: { receipt: { status: 'FAILURE', nativeTestExit: ['1'] } } })), /nativeTestExit/);
  assert.throws(() => evaluate(cases({ phaseTriage: { receipt: { status: 'FAILURE', stepStatuses: [1] } } })), /stepStatuses/);
});
