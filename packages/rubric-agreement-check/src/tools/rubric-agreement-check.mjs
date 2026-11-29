import { FixtureInputError } from '../contract.mjs';
export const description =
  'Compare independent rubric scores per stable criterion id, keeping missing ratings distinct from zero and surfacing disagreement hidden by equal totals.';

export const usage =
  'Supply schemaVersion 1 JSON with rubric {criteria[{id,min,max}], maxDisagreement?, requireJustification?} and raters[{raterId, scores[{criterionId, score|null, justification?}]}].';

const TOP_KEYS = new Set(['schemaVersion', 'rubric', 'raters']);
const RUBRIC_KEYS = new Set(['criteria', 'maxDisagreement', 'requireJustification']);
const CRITERION_KEYS = new Set(['id', 'min', 'max']);
const RATER_KEYS = new Set(['raterId', 'scores']);
const SCORE_KEYS = new Set(['criterionId', 'score', 'status', 'justification']);

const MAX_CRITERIA = 64;
const MAX_RATERS = 16;
const MAX_JUSTIFICATION = 4000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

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

function parseRubric(raw) {
  if (!isPlainObject(raw)) throw new FixtureInputError('rubric must be an object.');
  assertAllowedKeys(raw, RUBRIC_KEYS, 'rubric');
  if (!Array.isArray(raw.criteria) || raw.criteria.length < 1 || raw.criteria.length > MAX_CRITERIA) {
    throw new FixtureInputError('rubric.criteria must be a non-empty bounded array.');
  }
  const ids = new Set();
  const criteria = raw.criteria.map((item, i) => {
    const label = `rubric.criteria[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(item, CRITERION_KEYS, label);
    const id = safeId(item.id, `${label}.id`);
    if (ids.has(id)) throw new FixtureInputError(`${label}.id duplicates an earlier criterion.`);
    ids.add(id);
    if (!Number.isFinite(item.min) || !Number.isFinite(item.max) || item.min > item.max) {
      throw new FixtureInputError(`${label} must have finite min and max with min not above max.`);
    }
    return { index: i, id, min: item.min, max: item.max };
  });
  let maxDisagreement = 0;
  if (raw.maxDisagreement !== undefined) {
    if (!Number.isFinite(raw.maxDisagreement) || raw.maxDisagreement < 0) {
      throw new FixtureInputError('rubric.maxDisagreement must be a finite non-negative number.');
    }
    maxDisagreement = raw.maxDisagreement;
  }
  let requireJustification = true;
  if (raw.requireJustification !== undefined) {
    if (typeof raw.requireJustification !== 'boolean') {
      throw new FixtureInputError('rubric.requireJustification must be a boolean.');
    }
    requireJustification = raw.requireJustification;
  }
  return { criteria, maxDisagreement, requireJustification };
}

function parseRaters(raw, criterionIds) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_RATERS) {
    throw new FixtureInputError('raters must be an array of 2 to 16 independent raters.');
  }
  const raterIds = new Set();
  return raw.map((item, i) => {
    const label = `raters[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(item, RATER_KEYS, label);
    const raterId = safeId(item.raterId, `${label}.raterId`);
    if (raterIds.has(raterId)) throw new FixtureInputError(`${label}.raterId duplicates an earlier rater.`);
    raterIds.add(raterId);
    if (!Array.isArray(item.scores) || item.scores.length > MAX_CRITERIA * 2) {
      throw new FixtureInputError(`${label}.scores must be a bounded array.`);
    }
    const seen = new Set();
    const ratings = new Map();
    const unknownCriteria = [];
    item.scores.forEach((entry, j) => {
      const entryLabel = `${label}.scores[${j}]`;
      if (!isPlainObject(entry)) throw new FixtureInputError(`${entryLabel} must be an object.`);
      assertAllowedKeys(entry, SCORE_KEYS, entryLabel);
      const criterionId = safeId(entry.criterionId, `${entryLabel}.criterionId`);
      if (seen.has(criterionId)) throw new FixtureInputError(`${entryLabel}.criterionId duplicates an earlier score.`);
      seen.add(criterionId);
      if (entry.status !== undefined && entry.status !== 'rated' && entry.status !== 'missing') {
        throw new FixtureInputError(`${entryLabel}.status must be rated or missing.`);
      }
      const hasScore = entry.score !== undefined && entry.score !== null;
      if (hasScore && (typeof entry.score !== 'number' || !Number.isFinite(entry.score))) {
        throw new FixtureInputError(`${entryLabel}.score must be a finite number or null.`);
      }
      if (entry.status === 'missing' && hasScore) {
        throw new FixtureInputError(`${entryLabel} cannot be missing and carry a score.`);
      }
      if (entry.status === 'rated' && !hasScore) {
        throw new FixtureInputError(`${entryLabel} is rated but has no numeric score.`);
      }
      if (entry.justification !== undefined && entry.justification !== null) {
        if (typeof entry.justification !== 'string' || entry.justification.length > MAX_JUSTIFICATION) {
          throw new FixtureInputError(`${entryLabel}.justification must be a bounded string.`);
        }
      }
      const justificationPresent =
        typeof entry.justification === 'string' && entry.justification.trim().length > 0;
      if (!criterionIds.has(criterionId)) {
        unknownCriteria.push({ criterionId, path: entryLabel });
        return;
      }
      ratings.set(criterionId, {
        path: entryLabel,
        state: hasScore ? 'rated' : 'missing',
        missingKind: hasScore ? null : 'explicit',
        score: hasScore ? entry.score : null,
        justificationPresent
      });
    });
    return { index: i, raterId, ratings, unknownCriteria };
  });
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('Input must be a plain JSON object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');
  assertAllowedKeys(input, TOP_KEYS, 'rubric-agreement-check input');

  const rubric = parseRubric(input.rubric);
  const criterionIds = new Set(rubric.criteria.map((c) => c.id));
  const raters = parseRaters(input.raters, criterionIds);

  const findings = [];
  let failing = false;
  let missing = false;
  const fail = (code, path, message) => {
    failing = true;
    findings.push({ code, path, message });
  };
  const miss = (code, path, message) => {
    missing = true;
    findings.push({ code, path, message });
  };

  for (const rater of raters) {
    for (const unknown of rater.unknownCriteria) {
      fail('UNKNOWN_CRITERION', unknown.path, `Rater ${rater.raterId} scored criterion ${unknown.criterionId}, which the rubric does not define.`);
    }
  }

  const perCriterion = [];
  for (const criterion of rubric.criteria) {
    const ratings = raters.map((rater) => {
      const rating = rater.ratings.get(criterion.id);
      if (!rating) {
        return {
          raterId: rater.raterId,
          state: 'missing',
          missingKind: 'absent_entry',
          score: null,
          justificationPresent: false,
          path: `raters[${rater.index}]`
        };
      }
      return { raterId: rater.raterId, ...rating };
    });

    const rated = ratings.filter((r) => r.state === 'rated');
    const missingRaters = ratings.filter((r) => r.state === 'missing').map((r) => r.raterId);

    for (const rating of rated) {
      if (rating.score < criterion.min || rating.score > criterion.max) {
        fail(
          'SCORE_OUT_OF_RANGE',
          rating.path,
          `Rater ${rating.raterId} scored ${criterion.id} outside the allowed range ${criterion.min} to ${criterion.max}.`
        );
      }
      if (rubric.requireJustification && !rating.justificationPresent) {
        miss(
          'JUSTIFICATION_MISSING',
          rating.path,
          `Rater ${rating.raterId} recorded no justification for ${criterion.id}.`
        );
      }
    }
    for (const rating of ratings.filter((r) => r.state === 'missing')) {
      miss(
        'RATING_MISSING',
        rating.path,
        `Rater ${rating.raterId} has no rating for ${criterion.id} (${rating.missingKind === 'explicit' ? 'recorded as missing' : 'no entry'}); a missing rating is not zero.`
      );
    }

    let spread = null;
    let disagreement = false;
    if (rated.length >= 2) {
      const scores = rated.map((r) => r.score);
      spread = Math.max(...scores) - Math.min(...scores);
      disagreement = spread > rubric.maxDisagreement;
      if (disagreement) {
        fail(
          'CRITERION_DISAGREEMENT',
          `rubric.criteria[${criterion.index}]`,
          `Raters disagree on ${criterion.id}: spread ${spread} exceeds the allowed ${rubric.maxDisagreement}.`
        );
      }
    }

    perCriterion.push({
      criterionId: criterion.id,
      range: { min: criterion.min, max: criterion.max },
      comparableRaters: rated.length,
      spread,
      disagreement,
      missingRaters,
      ratings: ratings.map((r) => ({
        raterId: r.raterId,
        state: r.state,
        missingKind: r.missingKind,
        score: r.score,
        justificationPresent: r.justificationPresent
      }))
    });
  }

  // Aggregates are only comparable over raters who rated every criterion, so a missing rating is never summed as zero.
  const aggregates = raters.map((rater) => {
    let complete = true;
    let total = 0;
    for (const criterion of rubric.criteria) {
      const rating = rater.ratings.get(criterion.id);
      if (!rating || rating.state !== 'rated') {
        complete = false;
      } else {
        total += rating.score;
      }
    }
    return { raterId: rater.raterId, complete, total: complete ? total : null };
  });
  const comparable = aggregates.filter((a) => a.complete);
  const totalsEqual = comparable.length >= 2 && comparable.every((a) => a.total === comparable[0].total);
  const disagreeingCriteria = perCriterion.filter((c) => c.disagreement).map((c) => c.criterionId);

  const status = failing ? 'fail' : missing ? 'unknown' : 'pass';
  return {
    status,
    findings,
    details: {
      raterCount: raters.length,
      criterionCount: rubric.criteria.length,
      maxDisagreement: rubric.maxDisagreement,
      requireJustification: rubric.requireJustification,
      disagreeingCriteria,
      aggregate: {
        perRater: aggregates,
        comparableRaters: comparable.length,
        totalsEqual,
        aggregateMasksDisagreement: totalsEqual && disagreeingCriteria.length > 0
      },
      perCriterion
    }
  };
}
