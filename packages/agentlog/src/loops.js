function canonicalizeValue(value, depth = 0) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 300 ? trimmed.slice(0, 300) : trimmed;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (depth > 4) return "[max-depth]";
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalizeValue(item, depth + 1)).join(",") + "]";
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return (
      "{" +
      keys
        .map((k) => JSON.stringify(k) + ":" + canonicalizeValue(value[k], depth + 1))
        .join(",") +
      "}"
    );
  }
  return String(value);
}

export function buildToolSignature(toolName, args) {
  const name = String(toolName || "tool").trim() || "tool";
  let parsedArgs = args;
  if (typeof args === "string") {
    const trimmed = args.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parsedArgs = JSON.parse(trimmed);
      } catch {
        parsedArgs = trimmed;
      }
    }
  }
  return `${name}:${canonicalizeValue(parsedArgs)}`;
}

export function createLoopDetector(threshold = 3) {
  let totalCalls = 0;
  let errorCount = 0;
  let consecutiveErrors = 0;
  let maxConsecutiveErrors = 0;
  let consecutiveStreakLoops = 0;
  let identicalFailLoops = 0;
  const failCountsBySig = new Map();
  const reasons = [];

  return {
    recordToolCall() {
      totalCalls += 1;
    },

    recordOutcome({ toolName = "tool", args = null, isError = false, countCall = false }) {
      if (countCall) {
        totalCalls += 1;
      }
      const cleanName = String(toolName || "tool").trim() || "tool";
      if (isError) {
        errorCount += 1;
        consecutiveErrors += 1;
        if (consecutiveErrors > maxConsecutiveErrors) {
          maxConsecutiveErrors = consecutiveErrors;
        }
        if (consecutiveErrors === threshold) {
          consecutiveStreakLoops += 1;
          reasons.push(`${threshold}+ consecutive errors (${cleanName})`);
        }

        const sig = buildToolSignature(cleanName, args);
        const nextCount = (failCountsBySig.get(sig) || 0) + 1;
        failCountsBySig.set(sig, nextCount);
        if (nextCount === threshold) {
          identicalFailLoops += 1;
          reasons.push(`${threshold}+ identical failing calls (${cleanName})`);
        }
      } else {
        consecutiveErrors = 0;
      }
    },

    finish() {
      const hasLoop = maxConsecutiveErrors >= threshold || identicalFailLoops > 0;
      const loopCount = hasLoop
        ? Math.max(1, consecutiveStreakLoops + identicalFailLoops)
        : 0;
      const uniqueReasons = Array.from(new Set(reasons));
      return {
        totalCalls,
        errorCount,
        maxConsecutiveErrors,
        hasLoop,
        loopCount,
        loopReason: uniqueReasons.join("; "),
      };
    },
  };
}
