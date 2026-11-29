import { createReadStream, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function parseTimestampMs(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1e11) return Math.trunc(value);
    if (value > 1e9) return Math.trunc(value * 1000);
    return null;
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return parseTimestampMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function walkJsonlFiles(rootDir, filterFn = null) {
  if (!rootDir || !existsSync(rootDir)) return [];
  const resolvedRoot = resolve(rootDir);
  const results = [];

  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const fullPath = join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(fullPath);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".jsonl")) {
        if (!filterFn || filterFn(fullPath, ent.name)) {
          results.push(fullPath);
        }
      }
    }
  };

  visit(resolvedRoot);
  return results;
}

export async function streamJsonlFile(filePath, onObject) {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  let lineIndex = 0;
  for await (const rawLine of rl) {
    const line = lineIndex === 0 ? rawLine.replace(/^\uFEFF/, "").trim() : rawLine.trim();
    lineIndex += 1;
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed && typeof parsed === "object") {
      onObject(parsed, lineIndex);
    }
  }
}
