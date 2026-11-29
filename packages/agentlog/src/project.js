const CODEX_PROJECTS_PATH_RE =
  /(?:^[A-Za-z]:[\\/]+|^\/(?:mnt\/)?[A-Za-z]\/)Codex[\\/]+Projects[\\/]+([^\\/:\r\n"'`<>|?*]+)/i;

const CODEX_PROJECTS_INLINE_RE =
  /[A-Za-z]:[\\/]+Codex[\\/]+Projects[\\/]+([A-Za-z0-9._-]+)/gi;

const CLAUDE_ENCODED_CODEX_RE = /^[A-Za-z]--Codex-Projects-(.+)$/i;

export function normalizeProjectName(rawInput, fallback = "unknown") {
  const raw = String(rawInput || "").trim();
  if (!raw) return fallback;

  const unquoted = raw.replace(/^["']+|["']+$/g, "").trim();
  if (!unquoted) return fallback;

  const codexMatch = CODEX_PROJECTS_PATH_RE.exec(unquoted);
  if (codexMatch && codexMatch[1]) {
    return codexMatch[1];
  }

  const inlineMatch = /[A-Za-z]:[\\/]+Codex[\\/]+Projects[\\/]+([^\\/:\r\n"'`<>|?*]+)/i.exec(unquoted);
  if (inlineMatch && inlineMatch[1]) {
    return inlineMatch[1];
  }

  const encodedMatch = CLAUDE_ENCODED_CODEX_RE.exec(unquoted);
  if (encodedMatch && encodedMatch[1]) {
    return encodedMatch[1];
  }

  // If it already looks like a bare project slug without path separators
  if (!unquoted.includes("/") && !unquoted.includes("\\") && !/^[A-Za-z]:$/.test(unquoted)) {
    if (/^[A-Za-z]--/.test(unquoted)) {
      // Encoded Claude folder outside D:\Codex\Projects, take tail after last double-dash or return fallback
      const parts = unquoted.split("--").filter(Boolean);
      return parts[parts.length - 1] || fallback;
    }
    return unquoted;
  }

  const cleaned = unquoted.replace(/[\\/]+$/, "");
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0) return fallback;

  const last = segments[segments.length - 1];
  if (/^[A-Za-z]:$/.test(last)) return fallback;
  return last || fallback;
}

export function extractProjectFromText(text) {
  if (typeof text !== "string" || !text) return null;
  CODEX_PROJECTS_INLINE_RE.lastIndex = 0;
  const match = CODEX_PROJECTS_INLINE_RE.exec(text);
  return match && match[1] ? match[1] : null;
}

export function inferProjectFromCounts(projectCounts, fallback = "unknown") {
  let bestName = null;
  let bestCount = 0;
  for (const [name, count] of projectCounts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestName = name;
    }
  }
  return bestName || fallback;
}
