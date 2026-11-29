import { basename, dirname, relative, resolve, sep } from "node:path";
import { computeCostAndCache } from "../pricing.js";
import { normalizeProjectName } from "../project.js";
import { createLoopDetector } from "../loops.js";
import { num, parseTimestampMs, streamJsonlFile, walkJsonlFiles } from "./common.js";

export function findClaudeFiles(claudeDir) {
  return walkJsonlFiles(claudeDir);
}

function inferEncodedProjectDir(filePath, claudeDir) {
  if (!claudeDir) return basename(dirname(filePath));
  const rel = relative(resolve(claudeDir), resolve(filePath));
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (parts.length >= 2) {
    return parts[0];
  }
  return basename(dirname(filePath));
}

export async function parseClaudeSessionFile(filePath, { mtimeMs = Date.now(), claudeDir = "" } = {}) {
  const resolvedPath = resolve(filePath);
  let sessionId = null;
  let cwd = null;
  let model = null;
  let startedAtMs = null;
  let endedAtMs = null;
  let stepCount = 0;

  const usageByRequest = new Map();
  const unkeyedUsages = [];
  const pendingTools = new Map();
  const seenToolUseIds = new Set();
  let lastTool = null;
  const loopDetector = createLoopDetector(3);

  await streamJsonlFile(resolvedPath, (obj) => {
    if (obj.type === "api-request-blob") {
      return;
    }
    stepCount += 1;

    const sid = obj.sessionId || obj.session_id;
    if (sid && !sessionId) {
      sessionId = String(sid);
    }

    const lineCwd = obj.cwd || obj.projectPath || obj.project;
    if (typeof lineCwd === "string" && lineCwd.trim()) {
      cwd = lineCwd.trim();
    }

    const ts = parseTimestampMs(obj.timestamp ?? obj.created_at ?? obj.createdAt);
    if (ts !== null) {
      if (startedAtMs === null || ts < startedAtMs) startedAtMs = ts;
      if (endedAtMs === null || ts > endedAtMs) endedAtMs = ts;
    }

    const candidateModel = obj.message?.model || obj.model;
    if (
      typeof candidateModel === "string" &&
      candidateModel.trim() &&
      candidateModel.trim() !== "<synthetic>"
    ) {
      model = candidateModel.trim();
    }

    const usage = obj.message?.usage || obj.usage;
    if (usage && typeof usage === "object") {
      const extracted = {
        inputTokens: num(usage.input_tokens),
        cacheReadTokens: num(usage.cache_read_input_tokens ?? usage.cached_tokens ?? usage.cache_read_tokens),
        cacheWriteTokens: num(
          usage.cache_creation_input_tokens ?? usage.cache_write_tokens ?? usage.cache_creation_tokens
        ),
        outputTokens: num(usage.output_tokens ?? usage.completion_tokens),
      };
      const reqKey = obj.requestId || obj.request_id || obj.message?.id || null;
      if (reqKey) {
        const prev = usageByRequest.get(reqKey);
        if (prev) {
          prev.inputTokens = Math.max(prev.inputTokens, extracted.inputTokens);
          prev.cacheReadTokens = Math.max(prev.cacheReadTokens, extracted.cacheReadTokens);
          prev.cacheWriteTokens = Math.max(prev.cacheWriteTokens, extracted.cacheWriteTokens);
          prev.outputTokens = Math.max(prev.outputTokens, extracted.outputTokens);
        } else {
          usageByRequest.set(reqKey, extracted);
        }
      } else {
        unkeyedUsages.push(extracted);
      }
    }

    const contentBlocks = Array.isArray(obj.message?.content)
      ? obj.message.content
      : Array.isArray(obj.content)
        ? obj.content
        : null;

    if (contentBlocks) {
      for (const block of contentBlocks) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "tool_use") {
          const toolName = block.name || "tool";
          const toolArgs = block.input ?? block.arguments ?? null;
          const id = block.id ? String(block.id) : null;
          if (!id || !seenToolUseIds.has(id)) {
            if (id) {
              seenToolUseIds.add(id);
              pendingTools.set(id, { name: toolName, args: toolArgs });
            }
            loopDetector.recordToolCall();
            lastTool = { name: toolName, args: toolArgs };
          }
        } else if (block.type === "tool_result") {
          const refId = block.tool_use_id ? String(block.tool_use_id) : null;
          const linked =
            (refId && pendingTools.get(refId)) || {
              name: block.name || lastTool?.name || "tool",
              args: block.input ?? lastTool?.args ?? null,
            };
          const isError = Boolean(block.is_error || block.error || obj.is_error);
          loopDetector.recordOutcome({
            toolName: linked.name,
            args: linked.args,
            isError,
          });
        }
      }
    } else if (obj.type === "tool_use" || obj.type === "tool_call") {
      const toolName = obj.name || obj.tool_name || "tool";
      const toolArgs = obj.input ?? obj.arguments ?? obj.args ?? null;
      const id = obj.id ? String(obj.id) : null;
      if (id) pendingTools.set(id, { name: toolName, args: toolArgs });
      lastTool = { name: toolName, args: toolArgs };
      loopDetector.recordToolCall();
      if (obj.is_error !== undefined || obj.status === "error" || obj.error) {
        loopDetector.recordOutcome({
          toolName,
          args: toolArgs,
          isError: Boolean(obj.is_error || obj.status === "error" || obj.error),
        });
      }
    } else if (obj.type === "tool_result") {
      const refId = obj.tool_use_id ? String(obj.tool_use_id) : null;
      const linked =
        (refId && pendingTools.get(refId)) || {
          name: obj.name || lastTool?.name || "tool",
          args: obj.input ?? lastTool?.args ?? null,
        };
      loopDetector.recordOutcome({
        toolName: linked.name,
        args: linked.args,
        isError: Boolean(obj.is_error || obj.error || obj.status === "error"),
      });
    }
  });

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;

  for (const u of usageByRequest.values()) {
    inputTokens += u.inputTokens;
    cacheReadTokens += u.cacheReadTokens;
    cacheWriteTokens += u.cacheWriteTokens;
    outputTokens += u.outputTokens;
  }
  for (const u of unkeyedUsages) {
    inputTokens += u.inputTokens;
    cacheReadTokens += u.cacheReadTokens;
    cacheWriteTokens += u.cacheWriteTokens;
    outputTokens += u.outputTokens;
  }

  const fallbackId = basename(resolvedPath, ".jsonl");
  const finalSessionId = sessionId || fallbackId;
  const projectHint = cwd || inferEncodedProjectDir(resolvedPath, claudeDir);
  const project = normalizeProjectName(projectHint, "claude");
  const finalModel = model || "claude-unknown";
  const fallbackTs = Math.trunc(mtimeMs || Date.now());

  const { totalPromptTokens, cacheHitPct, costUsd } = computeCostAndCache({
    model: finalModel,
    harness: "claude",
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
  });

  const loopStats = loopDetector.finish();
  const normalizedKeyPath = resolvedPath.split(sep).join("/");

  return {
    sessionKey: `claude:${normalizedKeyPath}`,
    sessionId: finalSessionId,
    harness: "claude",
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
