import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

function normalizeSkillList(rawList, label) {
  if (rawList === null || rawList === undefined) {
    return { missing: true, unique: [], duplicates: [] };
  }
  const arr = requireArray(rawList, label);
  const seen = new Set();
  const duplicates = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const skill = requireText(arr[i], `${label}[${i}]`, 256).trim();
    if (!skill) {
      throw new InputError(`${label}[${i}] must be non-empty text.`);
    }
    if (seen.has(skill)) {
      duplicates.add(skill);
    } else {
      seen.add(skill);
    }
  }
  return {
    missing: false,
    unique: [...seen].sort(),
    duplicates: [...duplicates].sort(),
  };
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawCases = requireArray(root.cases, 'cases');

  const seenIds = new Set();
  const results = [];
  const collisions = [];

  let passedCount = 0;
  let failedCount = 0;
  let unverifiedCount = 0;
  let totalMisses = 0;
  let totalFalseActivations = 0;
  let collisionCaseCount = 0;
  let nearMissPassCount = 0;
  let nearMissFailCount = 0;

  for (let i = 0; i < rawCases.length; i += 1) {
    const testCase = requireRecord(rawCases[i], `cases[${i}]`);
    const caseId = requireText(testCase.id, `cases[${i}].id`, 256).trim();
    if (!caseId) {
      throw new InputError(`cases[${i}].id must be non-empty text.`);
    }
    if (seenIds.has(caseId)) {
      throw new InputError(`Duplicate case id: ${caseId}.`);
    }
    seenIds.add(caseId);

    const expectedInfo = normalizeSkillList(testCase.expected, `cases[${i}].expected`);
    const observedInfo = normalizeSkillList(testCase.observed, `cases[${i}].observed`);

    if (expectedInfo.missing || observedInfo.missing) {
      unverifiedCount += 1;
      const missingFields = [];
      if (expectedInfo.missing) missingFields.push('expected');
      if (observedInfo.missing) missingFields.push('observed');

      results.push({
        id: caseId,
        caseType: 'unknown',
        status: 'unverified',
        passed: false,
        missingFields,
        expected: expectedInfo.unique,
        observed: observedInfo.unique,
        misses: [],
        falseActivations: [],
        hasCollision: false,
        collidingSkills: [],
        duplicateExpected: expectedInfo.duplicates,
        duplicateObserved: observedInfo.duplicates,
      });
      continue;
    }

    const expectedSet = new Set(expectedInfo.unique);
    const observedSet = new Set(observedInfo.unique);

    const misses = expectedInfo.unique.filter(skill => !observedSet.has(skill));
    const falseActivations = observedInfo.unique.filter(skill => !expectedSet.has(skill));

    const hasMultiSkillCollision = observedInfo.unique.length > 1 && falseActivations.length > 0;
    const hasDuplicateObserved = observedInfo.duplicates.length > 0;
    const hasCollision = hasMultiSkillCollision || hasDuplicateObserved;
    const collidingSkills = hasMultiSkillCollision
      ? observedInfo.unique
      : hasDuplicateObserved
        ? observedInfo.duplicates
        : [];

    const caseType =
      expectedInfo.unique.length === 0
        ? 'near-miss'
        : expectedInfo.unique.length === 1
          ? 'single-trigger'
          : 'multi-trigger';

    const passed = misses.length === 0 && falseActivations.length === 0 && !hasDuplicateObserved;
    const status = passed ? 'pass' : 'fail';

    if (passed) {
      passedCount += 1;
      if (caseType === 'near-miss') nearMissPassCount += 1;
    } else {
      failedCount += 1;
      if (caseType === 'near-miss') nearMissFailCount += 1;
    }

    totalMisses += misses.length;
    totalFalseActivations += falseActivations.length;

    if (hasCollision) {
      collisionCaseCount += 1;
      collisions.push({
        caseId,
        expected: expectedInfo.unique,
        observed: observedInfo.unique,
        falseActivations,
        collidingSkills,
        duplicateObserved: observedInfo.duplicates,
      });
    }

    results.push({
      id: caseId,
      caseType,
      status,
      passed,
      missingFields: [],
      expected: expectedInfo.unique,
      observed: observedInfo.unique,
      misses,
      falseActivations,
      hasCollision,
      collidingSkills,
      duplicateExpected: expectedInfo.duplicates,
      duplicateObserved: observedInfo.duplicates,
    });
  }

  results.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  collisions.sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));

  const overallStatus =
    unverifiedCount > 0 ? 'unverified' : failedCount > 0 ? 'fail' : 'pass';

  const summary =
    `Evaluated ${rawCases.length} skill trigger case(s): ${passedCount} passed, ${failedCount} failed, ` +
    `${unverifiedCount} unverified (${totalMisses} miss(es), ${totalFalseActivations} false activation(s), ` +
    `${collisionCaseCount} collision(s)).`;

  return {
    summary,
    status: overallStatus,
    counts: {
      cases: rawCases.length,
      passed: passedCount,
      failed: failedCount,
      unverified: unverifiedCount,
      misses: totalMisses,
      falseActivations: totalFalseActivations,
      collisions: collisionCaseCount,
      nearMissPassed: nearMissPassCount,
      nearMissFailed: nearMissFailCount,
    },
    cases: results,
    collisions,
  };
}
