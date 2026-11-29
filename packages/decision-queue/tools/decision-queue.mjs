import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const RESOLVED_DECISION_STATES = new Set([
  'resolved',
  'decided',
  'closed',
  'answered',
  'approved',
  'rejected',
  'waived',
  'cancelled',
  'canceled',
]);

const UNRESOLVED_DECISION_STATES = new Set([
  'open',
  'unresolved',
  'pending',
  'blocked',
  'needs-decision',
  'needs_decision',
  'unknown',
]);

const PAUSED_TASK_STATES = new Set([
  'paused',
  'on-hold',
  'on_hold',
  'hold',
  'deferred',
  'snoozed',
  'suspended',
  'parked',
]);

const TERMINAL_TASK_STATES = new Set([
  'done',
  'completed',
  'closed',
  'cancelled',
  'canceled',
  'archived',
]);

const ACTIVE_TASK_STATES = new Set([
  'blocked',
  'waiting',
  'pending',
  'open',
  'active',
  'in-progress',
  'in_progress',
  'queued',
  'ready',
  'running',
  'todo',
]);

function normalizeEvidence(rawEvidence, label) {
  if (rawEvidence === null || rawEvidence === undefined) return null;
  if (typeof rawEvidence === 'string') {
    const text = requireText(rawEvidence, label, 4096).trim();
    return text || null;
  }
  if (Array.isArray(rawEvidence)) {
    const arr = requireArray(rawEvidence, label, 256);
    const items = [];
    for (let i = 0; i < arr.length; i += 1) {
      const text = requireText(arr[i], `${label}[${i}]`, 1024).trim();
      if (text) items.push(text);
    }
    return items.length > 0 ? items : null;
  }
  if (typeof rawEvidence === 'object') {
    const rec = requireRecord(rawEvidence, label);
    return Object.keys(rec).length > 0 ? rec : null;
  }
  throw new InputError(label + ' must be text, an array, an object, or null.');
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawTasks = requireArray(root.tasks, 'tasks');
  const rawDecisions = requireArray(root.decisions, 'decisions');

  const decisionMap = new Map();
  const orderedDecisionIds = [];

  for (let i = 0; i < rawDecisions.length; i += 1) {
    const rec = requireRecord(rawDecisions[i], `decisions[${i}]`);
    const id = requireText(rec.id, `decisions[${i}].id`, 256).trim();
    if (!id) throw new InputError(`decisions[${i}].id must be non-empty text.`);
    if (decisionMap.has(id)) throw new InputError(`Duplicate decision id: ${id}.`);

    const question = requireText(rec.question, `decisions[${i}].question`, 2048).trim();
    if (!question) throw new InputError(`decisions[${i}].question must be non-empty text.`);

    const rawState = requireText(rec.state, `decisions[${i}].state`, 64).trim().toLowerCase();
    if (!rawState) throw new InputError(`decisions[${i}].state must be non-empty text.`);

    const evidence = normalizeEvidence(rec.evidence, `decisions[${i}].evidence`);
    const resolved = RESOLVED_DECISION_STATES.has(rawState);
    const stateKnown = resolved || UNRESOLVED_DECISION_STATES.has(rawState);

    decisionMap.set(id, {
      index: i,
      id,
      question,
      state: rawState,
      stateKnown,
      resolved,
      evidence,
      hasEvidence: evidence !== null,
      directUnblockTasks: [],
      multiBlockerTasks: [],
      excludedTaskIds: [],
    });
    orderedDecisionIds.push(id);
  }

  const seenTaskIds = new Set();
  const missingDecisionRefs = new Map();
  const excludedTasks = [];
  let activeTaskCount = 0;

  for (let i = 0; i < rawTasks.length; i += 1) {
    const rec = requireRecord(rawTasks[i], `tasks[${i}]`);
    const id = requireText(rec.id, `tasks[${i}].id`, 256).trim();
    if (!id) throw new InputError(`tasks[${i}].id must be non-empty text.`);
    if (seenTaskIds.has(id)) throw new InputError(`Duplicate task id: ${id}.`);
    seenTaskIds.add(id);

    const state = requireText(rec.state, `tasks[${i}].state`, 64).trim().toLowerCase();
    if (!state) throw new InputError(`tasks[${i}].state must be non-empty text.`);

    const rawDecisionIds = requireArray(rec.decisionIds, `tasks[${i}].decisionIds`);
    const uniqueDecisionIds = [];
    const taskDecisionSeen = new Set();
    for (let j = 0; j < rawDecisionIds.length; j += 1) {
      const dId = requireText(rawDecisionIds[j], `tasks[${i}].decisionIds[${j}]`, 256).trim();
      if (!dId) throw new InputError(`tasks[${i}].decisionIds[${j}] must be non-empty text.`);
      if (!taskDecisionSeen.has(dId)) {
        taskDecisionSeen.add(dId);
        uniqueDecisionIds.push(dId);
      }
    }

    const isPaused = PAUSED_TASK_STATES.has(state);
    const isTerminal = TERMINAL_TASK_STATES.has(state);
    const isActive = ACTIVE_TASK_STATES.has(state);

    if (isPaused || isTerminal || !isActive) {
      const exclusionReason = isPaused ? 'paused' : isTerminal ? 'terminal' : 'unknown-task-state';
      excludedTasks.push({
        id,
        state,
        reason: exclusionReason,
        decisionIds: uniqueDecisionIds,
      });
      for (const dId of uniqueDecisionIds) {
        const dec = decisionMap.get(dId);
        if (dec) dec.excludedTaskIds.push(id);
      }
      continue;
    }

    activeTaskCount += 1;

    const unresolvedBlockers = [];
    for (const dId of uniqueDecisionIds) {
      const dec = decisionMap.get(dId);
      if (!dec) {
        unresolvedBlockers.push(dId);
        let refTasks = missingDecisionRefs.get(dId);
        if (!refTasks) {
          refTasks = [];
          missingDecisionRefs.set(dId, refTasks);
        }
        refTasks.push(id);
      } else if (!dec.resolved) {
        unresolvedBlockers.push(dId);
      }
    }

    if (unresolvedBlockers.length === 1) {
      const soleId = unresolvedBlockers[0];
      const dec = decisionMap.get(soleId);
      if (dec) {
        dec.directUnblockTasks.push(id);
      }
    } else if (unresolvedBlockers.length > 1) {
      for (const dId of unresolvedBlockers) {
        const dec = decisionMap.get(dId);
        if (!dec) continue;
        const otherBlockers = unresolvedBlockers.filter(otherId => otherId !== dId);
        dec.multiBlockerTasks.push({
          taskId: id,
          otherBlockers,
        });
      }
    }
  }

  const unresolvedDecisions = [];
  const resolvedDecisions = [];

  for (const id of orderedDecisionIds) {
    const dec = decisionMap.get(id);
    if (dec.resolved) {
      resolvedDecisions.push({
        id: dec.id,
        question: dec.question,
        state: dec.state,
        evidence: dec.evidence,
        hasEvidence: dec.hasEvidence,
      });
    } else {
      unresolvedDecisions.push({
        index: dec.index,
        id: dec.id,
        question: dec.question,
        state: dec.state,
        stateKnown: dec.stateKnown,
        evidence: dec.evidence,
        hasEvidence: dec.hasEvidence,
        directUnblockCount: dec.directUnblockTasks.length,
        directUnblockTasks: dec.directUnblockTasks,
        multiBlockerCount: dec.multiBlockerTasks.length,
        multiBlockerTasks: dec.multiBlockerTasks,
        otherBlockers: [...new Set(dec.multiBlockerTasks.flatMap(item => item.otherBlockers))],
        excludedTaskCount: dec.excludedTaskIds.length,
        excludedTaskIds: dec.excludedTaskIds,
      });
    }
  }

  unresolvedDecisions.sort((a, b) => {
    if (a.directUnblockCount !== b.directUnblockCount) {
      return b.directUnblockCount - a.directUnblockCount;
    }
    return a.index - b.index;
  });

  const rankedQueue = unresolvedDecisions.map((item, rankIndex) => ({
    rank: rankIndex + 1,
    id: item.id,
    question: item.question,
    state: item.state,
    stateKnown: item.stateKnown,
    evidence: item.evidence,
    hasEvidence: item.hasEvidence,
    directUnblockCount: item.directUnblockCount,
    directUnblockTasks: item.directUnblockTasks,
    multiBlockerCount: item.multiBlockerCount,
    multiBlockerTasks: item.multiBlockerTasks,
    otherBlockers: item.otherBlockers,
    excludedTaskCount: item.excludedTaskCount,
    excludedTaskIds: item.excludedTaskIds,
  }));

  const missingDecisions = [...missingDecisionRefs.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id, taskIds]) => ({ id, referencedByTasks: taskIds }));

  const top = rankedQueue[0] || null;
  const summary =
    rankedQueue.length === 0
      ? `No unresolved decisions queued (${resolvedDecisions.length} resolved, ${excludedTasks.length} excluded task(s)).`
      : `Ranked ${rankedQueue.length} unresolved decision(s) across ${activeTaskCount} active task(s) ` +
        `(${excludedTasks.length} excluded); top '${top.id}' directly unblocks ${top.directUnblockCount} task(s).`;

  return {
    summary,
    status: missingDecisions.length > 0 ? 'incomplete-evidence' : 'ready',
    counts: {
      tasks: rawTasks.length,
      activeTasks: activeTaskCount,
      excludedTasks: excludedTasks.length,
      decisions: rawDecisions.length,
      unresolvedDecisions: rankedQueue.length,
      resolvedDecisions: resolvedDecisions.length,
      missingDecisions: missingDecisions.length,
    },
    queue: rankedQueue,
    resolvedDecisions,
    excludedTasks,
    missingDecisions,
  };
}
