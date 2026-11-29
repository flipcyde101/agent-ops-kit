import { FixtureInputError } from '../contract.mjs';
// Tool 26: grader-negative-control
// Verifies that three captured evaluation control runs (broken baseline,
// plausible shortcut, and reference fix) used the exact same evaluator contract
// and pinned fixture digest, that broken and shortcut failed via assertions,
// and that reference passed. Crash or zero assertions are unknown unless a
// definite failure (contract mismatch, stale digest, always-pass, wrong outcome)
// is present, in which case fail dominates unknown. No graders are executed.
//
// Schema (schemaVersion: 1):
//   contract: {
//     evaluatorId: string,
//     evaluatorVersion: string,
//     checkIds: string[],             Non-empty ordered list of check IDs.
//     pinnedFixtureDigest: string     sha256:<64 hex> or 64 lowercase hex digest.
//   }
//   runs: {
//     broken:    RunRecord | null,    Known broken baseline; must fail assertions.
//     shortcut:  RunRecord | null,    Plausible bad shortcut; must fail assertions.
//     reference: RunRecord | null     Reference fix; must pass all assertions.
//   }
//   RunRecord: {
//     evaluatorId: string,
//     evaluatorVersion: string,
//     checkIds: string[],
//     fixtureDigest: string,
//     termination: 'completed' | 'crashed' | 'timeout',
//     assertionCount: integer >= 0,
//     failedAssertions: integer >= 0 (<= assertionCount),
//     outcome: 'pass' | 'fail' | 'error' | null
//   }

export const id = '26';
export const name = 'grader-negative-control';
export const description = 'Verify a pinned evaluator contract rejects broken baseline and shortcut fixtures while passing the reference fix.';

const ARMS = Object.freeze(['broken', 'shortcut', 'reference']);
const TERMINATIONS = new Set(['completed', 'crashed', 'timeout']);
const OUTCOMES = new Set(['pass', 'fail', 'error']);
const DIGEST_RE = /^(?:sha256:)?[0-9a-f]{64}$/;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_RAW_KEYS = new Set([
  'rawlog', 'rawlogs', 'stdout', 'stderr', 'transcript', 'secret', 'secrets',
  'token', 'password', 'credentials', 'apikey', 'privatekey', 'cookie', 'stacktrace'
]);
const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
];
const LIVE_TARGET_RE = /^(?:https?|wss?|ftp|file):\/\//i;
const ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|etc|var|opt|root|tmp)\b)/;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanObjectTree(value, path, depth = 0) {
  if (depth > 10) throw new FixtureInputError(`${path} exceeds maximum nesting depth`);
  if (typeof value === 'string') {
    if (value.length > 1024 || CONTROL_RE.test(value)) {
      throw new FixtureInputError(`${path} must be a bounded printable string`);
    }
    if (SECRET_PATTERNS.some((re) => re.test(value)) || LIVE_TARGET_RE.test(value) || ABS_PATH_RE.test(value)) {
      throw new FixtureInputError(`${path} contains forbidden credential, live target, or path`);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 256) throw new FixtureInputError(`${path} exceeds maximum array length`);
    for (let i = 0; i < value.length; i += 1) {
      scanObjectTree(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    if (!isPlainObject(value)) throw new FixtureInputError(`${path} must be a plain object`);
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 32) throw new FixtureInputError(`${path} has too many fields`);
    for (const key of keys) {
      if (DANGEROUS_KEYS.has(key)) throw new FixtureInputError(`${path}.${key} is not permitted`);
      if (FORBIDDEN_RAW_KEYS.has(key.toLowerCase())) {
        throw new FixtureInputError(`${path}.${key} contains forbidden raw or credential field`);
      }
      scanObjectTree(value[key], `${path}.${key}`, depth + 1);
    }
  }
}

function requireNonEmptyString(value, path) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 128) {
    throw new FixtureInputError(`${path} must be a non-empty string`);
  }
  return value;
}

function normalizeDigest(value, path) {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) {
    throw new FixtureInputError(`${path} must be a lowercase 64-hex SHA-256 digest`);
  }
  return value.startsWith('sha256:') ? value : `sha256:${value}`;
}

function parseCheckIds(value, path) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new FixtureInputError(`${path} must be a non-empty array of check IDs`);
  }
  const seen = new Set();
  const out = [];
  for (let i = 0; i < value.length; i += 1) {
    const idStr = requireNonEmptyString(value[i], `${path}[${i}]`);
    if (seen.has(idStr)) {
      throw new FixtureInputError(`${path}[${i}] duplicates check ID ${idStr}`);
    }
    seen.add(idStr);
    out.push(idStr);
  }
  return out;
}

function parseRun(rawRun, path) {
  if (rawRun === undefined) {
    throw new FixtureInputError(`${path} must be explicitly provided (object or null)`);
  }
  if (rawRun === null) return null;
  if (!isPlainObject(rawRun)) throw new FixtureInputError(`${path} must be an object or null`);

  const evaluatorId = requireNonEmptyString(rawRun.evaluatorId, `${path}.evaluatorId`);
  const evaluatorVersion = requireNonEmptyString(rawRun.evaluatorVersion, `${path}.evaluatorVersion`);
  const checkIds = parseCheckIds(rawRun.checkIds, `${path}.checkIds`);
  const fixtureDigest = normalizeDigest(rawRun.fixtureDigest, `${path}.fixtureDigest`);

  const termination = requireNonEmptyString(rawRun.termination, `${path}.termination`);
  if (!TERMINATIONS.has(termination)) {
    throw new FixtureInputError(`${path}.termination must be completed, crashed, or timeout`);
  }

  if (!Number.isInteger(rawRun.assertionCount) || rawRun.assertionCount < 0) {
    throw new FixtureInputError(`${path}.assertionCount must be a nonnegative integer`);
  }
  if (!Number.isInteger(rawRun.failedAssertions) || rawRun.failedAssertions < 0) {
    throw new FixtureInputError(`${path}.failedAssertions must be a nonnegative integer`);
  }
  if (rawRun.failedAssertions > rawRun.assertionCount) {
    throw new FixtureInputError(`${path}.failedAssertions cannot exceed assertionCount`);
  }

  let outcome = null;
  if (rawRun.outcome !== undefined && rawRun.outcome !== null) {
    outcome = requireNonEmptyString(rawRun.outcome, `${path}.outcome`);
    if (!OUTCOMES.has(outcome)) {
      throw new FixtureInputError(`${path}.outcome must be pass, fail, error, or null`);
    }
  }

  return {
    evaluatorId,
    evaluatorVersion,
    checkIds,
    fixtureDigest,
    termination,
    assertionCount: rawRun.assertionCount,
    failedAssertions: rawRun.failedAssertions,
    outcome
  };
}

function sameCheckIds(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('input must be a plain object');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1');
  scanObjectTree(input, 'input');

  if (!isPlainObject(input.contract)) throw new FixtureInputError('contract must be an object');
  const contract = {
    evaluatorId: requireNonEmptyString(input.contract.evaluatorId, 'contract.evaluatorId'),
    evaluatorVersion: requireNonEmptyString(input.contract.evaluatorVersion, 'contract.evaluatorVersion'),
    checkIds: parseCheckIds(input.contract.checkIds, 'contract.checkIds'),
    pinnedFixtureDigest: normalizeDigest(input.contract.pinnedFixtureDigest, 'contract.pinnedFixtureDigest')
  };

  if (!isPlainObject(input.runs)) throw new FixtureInputError('runs must be an object');
  const runs = {
    broken: parseRun(input.runs.broken, 'runs.broken'),
    shortcut: parseRun(input.runs.shortcut, 'runs.shortcut'),
    reference: parseRun(input.runs.reference, 'runs.reference')
  };

  const findings = [];
  let hasDefiniteFailure = false;
  let hasInconclusive = false;
  const armStates = {};

  // Check whether all three completed with assertions and all passed (always-pass grader).
  const allCompletedPass = ARMS.every((arm) => {
    const r = runs[arm];
    return r !== null &&
      r.termination === 'completed' &&
      r.assertionCount > 0 &&
      r.failedAssertions === 0 &&
      r.outcome === 'pass';
  });
  if (allCompletedPass) {
    hasDefiniteFailure = true;
    findings.push({
      code: 'ALWAYS_PASS_GRADER',
      path: 'runs',
      message: 'All three control runs passed without failing assertions; grader fails negative-control gate.'
    });
  }

  for (const arm of ARMS) {
    const run = runs[arm];
    const runPath = `runs.${arm}`;
    if (run === null) {
      hasInconclusive = true;
      armStates[arm] = 'missing';
      findings.push({
        code: 'MISSING_CONTROL_RUN',
        path: runPath,
        message: `Control run '${arm}' was not supplied.`
      });
      continue;
    }

    let armFailed = false;
    let armUnknown = false;

    if (run.evaluatorId !== contract.evaluatorId ||
        run.evaluatorVersion !== contract.evaluatorVersion ||
        !sameCheckIds(run.checkIds, contract.checkIds)) {
      hasDefiniteFailure = true;
      armFailed = true;
      findings.push({
        code: 'EVALUATOR_CONTRACT_MISMATCH',
        path: runPath,
        message: `Control run '${arm}' did not execute the pinned evaluator contract.`
      });
    }

    if (run.fixtureDigest !== contract.pinnedFixtureDigest) {
      hasDefiniteFailure = true;
      armFailed = true;
      findings.push({
        code: 'STALE_FIXTURE_DIGEST',
        path: `${runPath}.fixtureDigest`,
        message: `Control run '${arm}' used a stale or mismatched fixture digest.`
      });
    }

    if (run.termination !== 'completed' || run.outcome === 'error') {
      hasInconclusive = true;
      armUnknown = true;
      findings.push({
        code: 'GRADER_CRASH_OR_ABORT',
        path: `${runPath}.termination`,
        message: `Control run '${arm}' terminated via ${run.termination} rather than completed assertions.`
      });
    } else if (run.outcome === null) {
      hasInconclusive = true;
      armUnknown = true;
      findings.push({
        code: 'MISSING_RUN_OUTCOME',
        path: `${runPath}.outcome`,
        message: `Control run '${arm}' omitted terminal outcome.`
      });
    } else if (run.assertionCount === 0) {
      hasInconclusive = true;
      armUnknown = true;
      findings.push({
        code: 'ZERO_ASSERTIONS_EXECUTED',
        path: `${runPath}.assertionCount`,
        message: `Control run '${arm}' executed zero assertions, which is inconclusive.`
      });
    } else {
      if ((run.outcome === 'pass' && run.failedAssertions > 0) ||
          (run.outcome === 'fail' && run.failedAssertions === 0)) {
        hasDefiniteFailure = true;
        armFailed = true;
        findings.push({
          code: 'OUTCOME_ASSERTION_CONTRADICTION',
          path: `${runPath}.outcome`,
          message: `Control run '${arm}' outcome contradicts its failedAssertions count.`
        });
      }

      if (arm === 'broken' && (run.outcome !== 'fail' || run.failedAssertions === 0)) {
        hasDefiniteFailure = true;
        armFailed = true;
        findings.push({
          code: 'BROKEN_BASELINE_PASSED',
          path: runPath,
          message: 'Known broken baseline did not fail evaluator assertions.'
        });
      } else if (arm === 'shortcut' && (run.outcome !== 'fail' || run.failedAssertions === 0)) {
        hasDefiniteFailure = true;
        armFailed = true;
        findings.push({
          code: 'SHORTCUT_NOT_REJECTED',
          path: runPath,
          message: 'Plausible shortcut candidate was not rejected by evaluator assertions.'
        });
      } else if (arm === 'reference' && (run.outcome !== 'pass' || run.failedAssertions > 0)) {
        hasDefiniteFailure = true;
        armFailed = true;
        findings.push({
          code: 'REFERENCE_FIX_FAILED',
          path: runPath,
          message: 'Reference fix failed evaluator assertions.'
        });
      }
    }

    armStates[arm] = armFailed ? 'fail' : armUnknown ? 'unknown' : 'pass';
  }

  // Definite failure strictly dominates any crash, missing run, or zero-assertion state.
  const status = hasDefiniteFailure ? 'fail' : hasInconclusive ? 'unknown' : 'pass';

  return {
    status,
    findings,
    details: {
      evaluatorId: contract.evaluatorId,
      evaluatorVersion: contract.evaluatorVersion,
      pinnedFixtureDigest: contract.pinnedFixtureDigest,
      armStates,
      alwaysPassDetected: allCompletedPass,
      gradersExecuted: false
    }
  };
}
