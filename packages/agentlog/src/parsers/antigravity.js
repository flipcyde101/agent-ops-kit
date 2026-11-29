import { basename, dirname, resolve, sep } from "node:path";
import { computeCostAndCache } from "../pricing.js";
import { extractProjectFromText, inferProjectFromCounts, normalizeProjectName } from "../project.js";
import { createLoopDetector } from "../loops.js";
import { num, parseTimestampMs, streamJsonlFile, walkJsonlFiles } from "./common.js";

export function findAntigravityFiles(antigravityDir) {
  return walkJsonlFiles(antigravityDir, (_fullPath, name) => name.toLowerCase() === "transcript.jsonl");
}

function inferConversationIdFromPath(resolvedPath) {
  const normalized = resolvedPath.split(/[\\/]+/);
  const sysIdx = normalized.lastIndexOf(".system_generated");
  if (sysIdx > 0) {
    return normalized[sysIdx - 1];
  }
  return basename(dirname(resolvedPath));
}

function recordProjectCandidate(projectCounts, candidateText) {
  const found = extractProjectFromText(candidateText);
  if (found) {
    projectCounts.set(found, (projectCounts.get(found) || 0) + 1);
  }
}

function isAntigravityStepError(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (obj.status === "ERROR" || obj.is_error === true || Boolean(obj.error)) {
    return true;
  }
  if (typeof obj.content === "string") {
    const trimmed = obj.content.trim();
    if (
      /^(?:Encountered error in tool execution:|Error executing tool|Tool execution failed)/i.test(
        trimmed
      )
    ) {
      return true;
    }
    if (/Command exited with code\s+[1-9]\d*/i.test(trimmed)) {
      return true;
    }
  }
  return false;
}

export async function parseAntigravitySessionFile(filePath, { mtimeMs = Date.now() } = {}) {
  const resolvedPath = resolve(filePath);
  let conversationId = null;
  let explicitCwd = null;
  let model = null;
  let startedAtMs = null;
  let endedAtMs = null;
  let stepCount = 0;

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;

  const seenPlannerSteps = new Set();
  const projectCounts = new Map();
  const pendingCallsQueue = [];
  const loopDetector = createLoopDetector(3);

  await streamJsonlFile(resolvedPath, (obj) => {
    stepCount += 1;

    const cid = obj.conversation_id || obj.conversationId || obj.session_id || obj.sessionId;
    if (cid && !conversationId) {
      conversationId = String(cid);
    }

    const lineCwd = obj.cwd || obj.project || obj.workspace;
    if (typeof lineCwd === "string" && lineCwd.trim()) {
      explicitCwd = lineCwd.trim();
    }

    const ts = parseTimestampMs(obj.created_at ?? obj.timestamp ?? obj.createdAt);
    if (ts !== null) {
      if (startedAtMs === null || ts < startedAtMs) startedAtMs = ts;
      if (endedAtMs === null || ts > endedAtMs) endedAtMs = ts;
    }

    if (typeof obj.content === "string") {
      recordProjectCandidate(projectCounts, obj.content);
    }

    if (typeof obj.model === "string" && obj.model.trim()) {
      model = obj.model.trim();
    }

    const stepKey = obj.step_index !== undefined ? String(obj.step_index) : null;
    const hasTokenFields =
      obj.input_tokens !== undefined ||
      obj.output_tokens !== undefined ||
      obj.cache_read_tokens !== undefined ||
      obj.usage !== undefined;

    if (hasTokenFields && (!stepKey || !seenPlannerSteps.has(stepKey))) {
      if (stepKey) seenPlannerSteps.add(stepKey);
      const u = obj.usage && typeof obj.usage === "object" ? obj.usage : obj;
      inputTokens += num(u.input_tokens ?? u.prompt_tokens);
      cacheReadTokens += num(u.cache_read_tokens ?? u.cached_tokens ?? u.cache_read_input_tokens);
      cacheWriteTokens += num(u.cache_creation_tokens ?? u.cache_write_tokens);
      outputTokens += num(u.output_tokens ?? u.completion_tokens);
    }

    if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) {
      for (const tc of obj.tool_calls) {
        if (!tc || typeof tc !== "object") continue;
        const name = tc.name || tc.tool_name || tc.function?.name || "tool";
        const args = tc.args ?? tc.arguments ?? tc.input ?? tc.function?.arguments ?? null;
        if (args) {
          recordProjectCandidate(
            projectCounts,
            typeof args === "string" ? args : JSON.stringify(args)
          );
        }
        loopDetector.recordToolCall();

        if (tc.status === "ERROR" || tc.is_error === true || Boolean(tc.error)) {
          loopDetector.recordOutcome({ toolName: name, args, isError: true });
        } else if (tc.status === "DONE" || tc.is_error === false) {
          loopDetector.recordOutcome({ toolName: name, args, isError: false });
        } else {
          pendingCallsQueue.push({ name, args });
        }
      }
    } else if (obj.type === "PLANNER_RESPONSE" && obj.status === "ERROR") {
      loopDetector.recordOutcome({
        toolName: "planner_response",
        args: obj.model || null,
        isError: true,
        countCall: true,
      });
    } else if (
      obj.type === "GENERIC" ||
      obj.type === "TOOL_RESPONSE" ||
      obj.type === "TOOL_RESULT" ||
      obj.source === "TOOL"
    ) {
      if (pendingCallsQueue.length > 0) {
        const nextCall = pendingCallsQueue.shift();
        loopDetector.recordOutcome({
          toolName: nextCall.name,
          args: nextCall.args,
          isError: isAntigravityStepError(obj),
        });
      } else if (obj.tool_name || obj.name || isAntigravityStepError(obj)) {
        loopDetector.recordOutcome({
          toolName: obj.tool_name || obj.name || "tool",
          args: obj.args ?? null,
          isError: isAntigravityStepError(obj),
          countCall: Boolean(obj.tool_name || obj.name),
        });
      }
    }
  });

  const finalConversationId = conversationId || inferConversationIdFromPath(resolvedPath);
  const project = explicitCwd
    ? normalizeProjectName(explicitCwd, "antigravity")
    : inferProjectFromCounts(projectCounts, "antigravity");
  const finalModel = model || "gemini-unknown";
  const fallbackTs = Math.trunc(mtimeMs || Date.now());

  const { totalPromptTokens, cacheHitPct, costUsd } = computeCostAndCache({
    model: finalModel,
    harness: "antigravity",
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
  });

  const loopStats = loopDetector.finish();
  const normalizedKeyPath = resolvedPath.split(sep).join("/");

  return {
    sessionKey: `antigravity:${normalizedKeyPath}`,
    sessionId: finalConversationId,
    harness: "antigravity",
    project,
    cwd: explicitCwd,
    model: finalModel,
    sourceFile: resolvedPath,
    startedAtMs: startedAtMs ?? fallbackTs,
    endedAtMs: endedAtMs ?? startedAtMs ?? fallbackTs,
    stepCount,
    toolCalls: loopStats.totalCalls,
    errorCount: loopStats.errorCount,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalPromptTokens,
    cacheHitPct,
    costUsd,
    wastedUsd: 0,
    hasLoop: loopStats.hasLoop,
    loopCount: loopStats.loopCount,
    loopReason: loopStats.loopReason,
  };
}
