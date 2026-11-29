import { basename, resolve, sep } from "node:path";
import { computeCostAndCache } from "../pricing.js";
import { normalizeProjectName } from "../project.js";
import { createLoopDetector } from "../loops.js";
import { num, parseTimestampMs, streamJsonlFile, walkJsonlFiles } from "./common.js";

export function findCodexFiles(codexDir) {
  return walkJsonlFiles(codexDir);
}

function extractUsageTuple(u) {
  if (!u || typeof u !== "object") return null;
  const rawInput = num(u.input_tokens ?? u.prompt_tokens);
  const cacheRead = num(
    u.cached_input_tokens ??
      u.cache_read_tokens ??
      u.cache_read_input_tokens ??
      u.prompt_tokens_details?.cached_tokens ??
      u.input_tokens_details?.cached_tokens
  );
  const cacheWrite = num(u.cache_write_input_tokens ?? u.cache_creation_input_tokens ?? u.cache_write_tokens);
  const output = num(u.output_tokens ?? u.completion_tokens);
  return { rawInput, cacheRead, cacheWrite, output };
}

function normalizeOpenAiInput({ rawInput, cacheRead, cacheWrite, output }) {
  const uncachedInput =
    rawInput >= cacheRead + cacheWrite ? rawInput - cacheRead - cacheWrite : rawInput;
  return {
    inputTokens: Math.max(0, uncachedInput),
    cacheReadTokens: Math.max(0, cacheRead),
    cacheWriteTokens: Math.max(0, cacheWrite),
    outputTokens: Math.max(0, output),
  };
}

function isCodexOutputError(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.is_error === true || payload.status === "failed" || payload.status === "error") {
    return true;
  }
  if (typeof payload.exit_code === "number" && payload.exit_code !== 0) {
    return true;
  }
  const out = payload.output ?? payload.result ?? payload.error;
  if (out && typeof out === "object") {
    const code = out.exit_code ?? out.metadata?.exit_code;
    if (typeof code === "number" && code !== 0) return true;
    if (out.is_error === true || Boolean(out.error)) return true;
  }
  if (typeof out === "string") {
    const trimmed = out.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        const code = parsed?.exit_code ?? parsed?.metadata?.exit_code;
        if (typeof code === "number" && code !== 0) return true;
        if (parsed?.is_error === true || Boolean(parsed?.error)) return true;
      } catch {
        // fall through to text checks
      }
    }
    if (/^(?:Exit code:\s*[1-9]\d*|Process exited with code\s+[1-9]\d*|Error:|Command failed)/im.test(trimmed)) {
      return true;
    }
  }
  return false;
}

export async function parseCodexSessionFile(filePath, { mtimeMs = Date.now() } = {}) {
  const resolvedPath = resolve(filePath);
  let sessionId = null;
  let cwd = null;
  let model = null;
  let startedAtMs = null;
  let endedAtMs = null;
  let stepCount = 0;

  let currentTotalUsage = null;
  const completedRolloutTotals = [];
  const incrementalTokenCounts = [];
  const fallbackUsages = [];

  const pendingCalls = new Map();
  const resolvedCallIds = new Set();
  let lastCall = null;
  const loopDetector = createLoopDetector(3);

  await streamJsonlFile(resolvedPath, (obj) => {
    stepCount += 1;
    const payload = obj.payload && typeof obj.payload === "object" ? obj.payload : null;

    const ts = parseTimestampMs(
      obj.timestamp ?? payload?.timestamp ?? payload?.started_at ?? obj.created_at
    );
    if (ts !== null) {
      if (startedAtMs === null || ts < startedAtMs) startedAtMs = ts;
      if (endedAtMs === null || ts > endedAtMs) endedAtMs = ts;
    }

    if (obj.type === "session_meta" && payload) {
      const sid = payload.session_id || payload.id;
      if (sid && !sessionId) sessionId = String(sid);
      if (typeof payload.cwd === "string" && payload.cwd.trim()) cwd = payload.cwd.trim();
      if (typeof payload.model === "string" && payload.model.trim()) model = payload.model.trim();
    } else {
      const sid = obj.session_id || obj.sessionId || payload?.session_id;
      if (sid && !sessionId) sessionId = String(sid);
    }

    const lineCwd = payload?.cwd || obj.cwd || obj.project;
    if (typeof lineCwd === "string" && lineCwd.trim()) {
      cwd = lineCwd.trim();
    }

    const lineModel = payload?.model || obj.model;
    if (typeof lineModel === "string" && lineModel.trim()) {
      model = lineModel.trim();
    }

    const pType = payload?.type || obj.type;

    if (pType === "token_count") {
      const info = payload?.info || obj.info || payload || obj;
      if (info?.total_token_usage) {
        const tuple = extractUsageTuple(info.total_token_usage);
        if (tuple) {
          if (currentTotalUsage && tuple.rawInput < currentTotalUsage.rawInput) {
            completedRolloutTotals.push(currentTotalUsage);
            currentTotalUsage = tuple;
          } else if (currentTotalUsage) {
            currentTotalUsage = {
              rawInput: Math.max(currentTotalUsage.rawInput, tuple.rawInput),
              cacheRead: Math.max(currentTotalUsage.cacheRead, tuple.cacheRead),
              cacheWrite: Math.max(currentTotalUsage.cacheWrite, tuple.cacheWrite),
              output: Math.max(currentTotalUsage.output, tuple.output),
            };
          } else {
            currentTotalUsage = tuple;
          }
        }
      } else if (info?.last_token_usage) {
        const tuple = extractUsageTuple(info.last_token_usage);
        if (tuple) incrementalTokenCounts.push(tuple);
      } else {
        const tuple = extractUsageTuple(info.usage || info);
        if (tuple) incrementalTokenCounts.push(tuple);
      }
    } else if (obj.usage || payload?.usage) {
      const tuple = extractUsageTuple(obj.usage || payload?.usage);
      if (tuple) fallbackUsages.push(tuple);
    }

    // Tool and command tracking
    if (pType === "function_call" || pType === "custom_tool_call" || pType === "tool_call") {
      const src = payload || obj;
      const callId = src.call_id || src.id ? String(src.call_id || src.id) : null;
      const name = src.name || src.tool_name || "exec";
      const args = src.arguments ?? src.input ?? src.command ?? src.args ?? null;
      const entry = { name, args };
      if (callId) pendingCalls.set(callId, entry);
      lastCall = entry;
      loopDetector.recordToolCall();

      if (
        src.is_error !== undefined ||
        src.status === "failed" ||
        src.status === "error" ||
        (typeof src.exit_code === "number" && src.exit_code !== 0)
      ) {
        if (callId) resolvedCallIds.add(callId);
        loopDetector.recordOutcome({
          toolName: name,
          args,
          isError: isCodexOutputError(src),
        });
      }
    } else if (
      pType === "function_call_output" ||
      pType === "custom_tool_call_output" ||
      pType === "tool_result" ||
      pType === "command_result"
    ) {
      const src = payload || obj;
      const callId = src.call_id || src.id ? String(src.call_id || src.id) : null;
      if (!callId || !resolvedCallIds.has(callId)) {
        if (callId) resolvedCallIds.add(callId);
        const linked =
          (callId && pendingCalls.get(callId)) || {
            name: src.name || src.tool_name || lastCall?.name || "exec",
            args: src.command ?? src.args ?? lastCall?.args ?? null,
          };
        loopDetector.recordOutcome({
          toolName: linked.name,
          args: linked.args,
          isError: isCodexOutputError(src),
        });
      }
    } else if (
      pType === "exec_command_end" ||
      pType === "command_execution" ||
      (pType === "item_completed" && payload?.item?.type === "command_execution")
    ) {
      const item = payload?.item || payload || obj;
      const callId = item.call_id || item.id ? String(item.call_id || item.id) : null;
      if (!callId || !resolvedCallIds.has(callId)) {
        const hadPending = callId ? pendingCalls.has(callId) : false;
        if (callId) resolvedCallIds.add(callId);
        loopDetector.recordOutcome({
          toolName: item.name || "exec_command",
          args: item.command ?? item.cmd ?? item.args ?? null,
          isError: isCodexOutputError(item),
          countCall: !hadPending,
        });
      }
    }
  });

  if (currentTotalUsage) {
    completedRolloutTotals.push(currentTotalUsage);
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;

  const chosenList =
    completedRolloutTotals.length > 0
      ? completedRolloutTotals
      : incrementalTokenCounts.length > 0
        ? incrementalTokenCounts
        : fallbackUsages;

  for (const tuple of chosenList) {
    const norm = normalizeOpenAiInput(tuple);
    inputTokens += norm.inputTokens;
    cacheReadTokens += norm.cacheReadTokens;
    cacheWriteTokens += norm.cacheWriteTokens;
    outputTokens += norm.outputTokens;
  }

  const baseName = basename(resolvedPath, ".jsonl");
  const uuidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(baseName);
  const finalSessionId = sessionId || (uuidMatch ? uuidMatch[1] : baseName);
  const project = normalizeProjectName(cwd, "codex");
  const finalModel = model || "gpt-5-codex";
  const fallbackTs = Math.trunc(mtimeMs || Date.now());

  const { totalPromptTokens, cacheHitPct, costUsd } = computeCostAndCache({
    model: finalModel,
    harness: "codex",
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
  });

  const loopStats = loopDetector.finish();
  const normalizedKeyPath = resolvedPath.split(sep).join("/");

  return {
    sessionKey: `codex:${normalizedKeyPath}`,
    sessionId: finalSessionId,
    harness: "codex",
    project,
    cwd,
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
