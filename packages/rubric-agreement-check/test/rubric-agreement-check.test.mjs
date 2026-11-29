import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadFixture, validateResult } from '../src/contract.mjs';
import { description, usage, evaluate } from '../src/tools/rubric-agreement-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/rubric-agreement-check.json', import.meta.url));

const rubric = {
  maxDisagreement: 0,
  criteria: [
    { id: 'c1', min: 0, max: 4 },
    { id: 'c2', min: 0, max: 4 }
  ]
};

function rater(raterId, scores) {
  return { raterId, scores };
}

function s(criterionId, score, justification = 'because') {
  return { criterionId, score, justification };
}

test('description and usage are single line strings', () => {
  assert.equal(typeof description, 'string');
  assert.equal(typeof usage, 'string');
  assert.ok(!description.includes('\n') && !usage.includes('\n'));
});

test('saved example loads and catches a disagreement hidden by equal totals via evaluator and CLI', async () => {
  const fixture = await loadFixture(examplePath);
  const result = validateResult(evaluate(fixture));
  assert.equal(result.status, 'fail');
  assert.equal(result.details.raterCount, 2);
  assert.equal(result.details.aggregate.totalsEqual, true);
  assert.equal(result.details.aggregate.aggregateMasksDisagreement, true);
  assert.deepEqual(result.details.disagreeingCriteria, ['scope-discipline', 'explanation-clarity']);
  assert.equal(result.details.perCriterion[0].disagreement, false);

  const cli = spawnSync(process.execPath, ['cli.mjs', 'rubric-agreement-check', 'examples/rubric-agreement-check.json'], {
    cwd: root, encoding: 'utf8', timeout: 8000, windowsHide: true
  });
  assert.equal(cli.status, 1);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.tool, 'rubric-agreement-check');
  assert.equal(parsed.status, 'fail');
});

test('identical scores pass with zero spread', () => {
  const r = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 3), s('c2', 2)]), rater('b', [s('c1', 3), s('c2', 2)])]
  });
  assert.equal(r.status, 'pass');
  assert.deepEqual(r.details.disagreeingCriteria, []);
  assert.equal(r.details.aggregate.totalsEqual, true);
  assert.equal(r.details.aggregate.aggregateMasksDisagreement, false);
});

test('per-criterion disagreement is surfaced even when totals are equal', () => {
  const r = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 1), s('c2', 3)]), rater('b', [s('c1', 3), s('c2', 1)])]
  });
  assert.equal(r.status, 'fail');
  assert.equal(r.details.aggregate.totalsEqual, true);
  assert.equal(r.details.aggregate.aggregateMasksDisagreement, true);
  assert.deepEqual(r.details.disagreeingCriteria, ['c1', 'c2']);
  assert.equal(r.findings.filter((f) => f.code === 'CRITERION_DISAGREEMENT').length, 2);
  assert.equal(r.findings[0].path, 'rubric.criteria[0]');
});

test('a missing rating is not zero and is not summed as zero', () => {
  const zero = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 0), s('c2', 2)]), rater('b', [s('c1', 0), s('c2', 2)])]
  });
  assert.equal(zero.status, 'pass');

  const explicitMissing = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 0), s('c2', 2)]), rater('b', [{ criterionId: 'c1', score: null }, s('c2', 2)])]
  });
  assert.equal(explicitMissing.status, 'unknown');
  assert.ok(explicitMissing.findings.some((f) => f.code === 'RATING_MISSING' && f.path === 'raters[1].scores[0]'));
  const c1 = explicitMissing.details.perCriterion[0];
  assert.equal(c1.spread, null);
  assert.equal(c1.disagreement, false);
  assert.deepEqual(c1.missingRaters, ['b']);
  assert.equal(c1.ratings[1].missingKind, 'explicit');
  assert.equal(c1.ratings[1].score, null);
  assert.equal(explicitMissing.details.aggregate.perRater[1].total, null);
  assert.equal(explicitMissing.details.aggregate.perRater[0].total, 2);
  assert.equal(explicitMissing.details.aggregate.totalsEqual, false);

  const absent = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 0), s('c2', 2)]), rater('b', [s('c2', 2)])]
  });
  assert.equal(absent.status, 'unknown');
  assert.equal(absent.details.perCriterion[0].ratings[1].missingKind, 'absent_entry');

  const statusMissing = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [rater('a', [s('c1', 1), s('c2', 2)]), rater('b', [{ criterionId: 'c1', status: 'missing' }, s('c2', 2)])]
  });
  assert.equal(statusMissing.status, 'unknown');
});

test('a definite disagreement still fails when another rating is missing', () => {
  const r = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [
      rater('a', [s('c1', 0), s('c2', 2)]),
      rater('b', [s('c1', 4), s('c2', 2)]),
      rater('c', [{ criterionId: 'c1', score: null }, s('c2', 2)])
    ]
  });
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.details.disagreeingCriteria, ['c1']);
  assert.ok(r.findings.some((f) => f.code === 'RATING_MISSING'));
});

test('justification presence is recorded and never echoed', () => {
  const secret = 'private justification text 12345';
  const r = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [
      rater('a', [s('c1', 2, secret), { criterionId: 'c2', score: 2 }]),
      rater('b', [s('c1', 2, '   '), s('c2', 2)])
    ]
  });
  assert.equal(r.status, 'unknown');
  assert.equal(r.findings.filter((f) => f.code === 'JUSTIFICATION_MISSING').length, 2);
  assert.equal(r.details.perCriterion[0].ratings[0].justificationPresent, true);
  assert.equal(r.details.perCriterion[0].ratings[1].justificationPresent, false);
  assert.ok(!JSON.stringify(r).includes(secret));

  const relaxed = evaluate({
    schemaVersion: 1,
    rubric: { ...rubric, requireJustification: false },
    raters: [rater('a', [{ criterionId: 'c1', score: 2 }, { criterionId: 'c2', score: 2 }]), rater('b', [s('c1', 2), s('c2', 2)])]
  });
  assert.equal(relaxed.status, 'pass');
});

test('out-of-range scores and unknown criteria fail', () => {
  const r = evaluate({
    schemaVersion: 1,
    rubric,
    raters: [
      rater('a', [s('c1', 5), s('c2', 2), s('ghost', 1)]),
      rater('b', [s('c1', 5), s('c2', 2)])
    ]
  });
  assert.equal(r.status, 'fail');
  assert.equal(r.findings.filter((f) => f.code === 'SCORE_OUT_OF_RANGE').length, 2);
  assert.ok(r.findings.some((f) => f.code === 'UNKNOWN_CRITERION' && f.path === 'raters[0].scores[2]'));
});

test('tolerance allows bounded spread', () => {
  const r = evaluate({
    schemaVersion: 1,
    rubric: { ...rubric, maxDisagreement: 1 },
    raters: [rater('a', [s('c1', 2), s('c2', 2)]), rater('b', [s('c1', 3), s('c2', 2)])]
  });
  assert.equal(r.status, 'pass');
  assert.equal(r.details.perCriterion[0].spread, 1);
});

test('structural violations throw field-specific TypeError', () => {
  const ok = () => ({
    schemaVersion: 1,
    rubric: structuredClone(rubric),
    raters: [rater('a', [s('c1', 1)]), rater('b', [s('c1', 1)])]
  });
  const mutate = (fn) => {
    const input = ok();
    fn(input);
    return input;
  };
  assert.throws(() => evaluate([]), TypeError);
  assert.throws(() => evaluate({ ...ok(), extra: 1 }), /unsupported field/);
  assert.throws(() => evaluate(mutate((i) => { i.raters.pop(); })), /raters/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[1].raterId = 'a'; })), /raterId duplicates/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[0].scores.push(s('c1', 2)); })), /criterionId duplicates/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[0].scores[0].score = '3'; })), /score must be a finite number/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[0].scores[0].score = Number.NaN; })), /score/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[0].scores[0].status = 'missing'; })), /cannot be missing/);
  assert.throws(() => evaluate(mutate((i) => { i.rubric.criteria[1].id = 'c1'; })), /duplicates/);
  assert.throws(() => evaluate(mutate((i) => { i.rubric.criteria[0].min = 9; })), /min and max/);
  assert.throws(() => evaluate(mutate((i) => { i.rubric.maxDisagreement = -1; })), /maxDisagreement/);
  assert.throws(() => evaluate(mutate((i) => { i.raters[0].scores[0].criterionId = 'bad id'; })), /criterionId/);
});
