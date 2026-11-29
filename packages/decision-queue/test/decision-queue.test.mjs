import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../tools/decision-queue.mjs';
import { InputError } from '../src/common.mjs';

test('decision shared by three sole-blocker tasks ranks above one unblocking two and excludes paused work', () => {
  const result = analyze({
    decisions: [
      { id: 'd-two', question: 'Select cache directory?', state: 'open', evidence: null },
      { id: 'd-three', question: 'Confirm schema v2 freeze?', state: 'open', evidence: 'bench-report.json' },
      { id: 'd-resolved', question: 'Use Node 24?', state: 'resolved', evidence: 'package.json' },
    ],
    tasks: [
      { id: 't1', state: 'blocked', decisionIds: ['d-three'] },
      { id: 't2', state: 'blocked', decisionIds: ['d-three', 'd-resolved'] },
      { id: 't3', state: 'waiting', decisionIds: ['d-three'] },
      { id: 't4', state: 'blocked', decisionIds: ['d-two'] },
      { id: 't5', state: 'blocked', decisionIds: ['d-two'] },
      { id: 't6-paused', state: 'paused', decisionIds: ['d-two'] },
      { id: 't7-paused', state: 'paused', decisionIds: ['d-two'] },
    ],
  });

  assert.equal(result.queue.length, 2);
  assert.equal(result.queue[0].id, 'd-three');
  assert.equal(result.queue[0].directUnblockCount, 3);
  assert.deepEqual(result.queue[0].directUnblockTasks, ['t1', 't2', 't3']);

  assert.equal(result.queue[1].id, 'd-two');
  assert.equal(result.queue[1].directUnblockCount, 2);
  assert.deepEqual(result.queue[1].directUnblockTasks, ['t4', 't5']);
  assert.deepEqual(result.queue[1].excludedTaskIds, ['t6-paused', 't7-paused']);
  assert.equal(result.counts.excludedTasks, 2);
  assert.equal(result.resolvedDecisions.length, 1);
});

test('ties remain stable and multi-blocker tasks keep other blockers visible', () => {
  const result = analyze({
    decisions: [
      { id: 'd-first', question: 'First tie?', state: 'open', evidence: null },
      { id: 'd-second', question: 'Second tie?', state: 'open', evidence: 'note' },
      { id: 'd-aux', question: 'Auxiliary choice?', state: 'open', evidence: null },
    ],
    tasks: [
      { id: 'task-a', state: 'blocked', decisionIds: ['d-first'] },
      { id: 'task-b', state: 'blocked', decisionIds: ['d-second'] },
      { id: 'task-multi', state: 'blocked', decisionIds: ['d-second', 'd-aux'] },
    ],
  });

  assert.deepEqual(result.queue.map(item => item.id), ['d-first', 'd-second', 'd-aux']);
  const second = result.queue[1];
  assert.equal(second.directUnblockCount, 1);
  assert.equal(second.multiBlockerCount, 1);
  assert.deepEqual(second.otherBlockers, ['d-aux']);
  assert.deepEqual(second.multiBlockerTasks, [
    { taskId: 'task-multi', otherBlockers: ['d-aux'] },
  ]);
});

test('missing referenced decision is reported and duplicate IDs throw InputError', () => {
  const result = analyze({
    decisions: [{ id: 'd1', question: 'Known?', state: 'open', evidence: null }],
    tasks: [{ id: 't1', state: 'blocked', decisionIds: ['d1', 'd-missing'] }],
  });
  assert.equal(result.status, 'incomplete-evidence');
  assert.equal(result.queue[0].directUnblockCount, 0);
  assert.deepEqual(result.queue[0].otherBlockers, ['d-missing']);
  assert.deepEqual(result.missingDecisions, [{ id: 'd-missing', referencedByTasks: ['t1'] }]);

  assert.throws(() => analyze({
    decisions: [
      { id: 'dup', question: 'Q1', state: 'open', evidence: null },
      { id: 'dup', question: 'Q2', state: 'open', evidence: null },
    ],
    tasks: [],
  }), InputError);
});
