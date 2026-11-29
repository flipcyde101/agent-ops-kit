import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { findClaudeFiles, parseClaudeSessionFile } from "./parsers/claude.js";
import { findCodexFiles, parseCodexSessionFile } from "./parsers/codex.js";
import { findAntigravityFiles, parseAntigravitySessionFile } from "./parsers/antigravity.js";
import { importKvdiffDatabase } from "./parsers/kvdiff.js";

export function getDefaultSourcePaths(home = homedir()) {
  return {
    claudeDir: join(home, ".claude", "projects"),
    codexDir: join(home, ".codex", "sessions"),
    antigravityDir: join(home, ".gemini", "antigravity", "brain"),
    kvdiffDb: join(home, ".kvdiff", "kvdiff.db"),
  };
}

function isFileUnchanged(existing, stat) {
  if (!existing) return false;
  return (
    Number(existing.size_bytes) === stat.size &&
    Math.abs(Number(existing.mtime_ms) - stat.mtimeMs) < 1
  );
}

async function collectHarnessUpdates(db, harness, files, parseFn) {
  const stats = {
    scanned: files.length,
    synced: 0,
    skipped: 0,
    loops: 0,
  };
  const pendingWrites = [];
  const nowMs = Date.now();

  for (const rawFile of files) {
    const resolvedFile = resolve(rawFile);
    let st;
    try {
      st = statSync(resolvedFile);
    } catch {
      continue;
    }

    const existing = db.getSyncedFile(resolvedFile);
    if (isFileUnchanged(existing, st)) {
      stats.skipped += 1;
      continue;
    }

    const session = await parseFn(resolvedFile, st);
    stats.synced += 1;
    if (session.hasLoop) {
      stats.loops += 1;
    }

    pendingWrites.push({
      fileMeta: {
        filePath: resolvedFile,
        harness,
        mtimeMs: st.mtimeMs,
        sizeBytes: st.size,
        syncedAtMs: nowMs,
      },
      session,
    });
  }

  return { stats, pendingWrites };
}

export async function syncAllSources(
  db,
  { claudeDir, codexDir, antigravityDir, kvdiffDb } = {}
) {
  const claudeFiles = claudeDir ? findClaudeFiles(claudeDir) : [];
  const codexFiles = codexDir ? findCodexFiles(codexDir) : [];
  const antigravityFiles = antigravityDir ? findAntigravityFiles(antigravityDir) : [];

  const claudeResult = await collectHarnessUpdates(
    db,
    "claude",
    claudeFiles,
    (file, st) => parseClaudeSessionFile(file, { mtimeMs: st.mtimeMs, claudeDir })
  );
  const codexResult = await collectHarnessUpdates(
    db,
    "codex",
    codexFiles,
    (file, st) => parseCodexSessionFile(file, { mtimeMs: st.mtimeMs })
  );
  const antigravityResult = await collectHarnessUpdates(
    db,
    "antigravity",
    antigravityFiles,
    (file, st) => parseAntigravitySessionFile(file, { mtimeMs: st.mtimeMs })
  );

  const allWrites = [
    ...claudeResult.pendingWrites,
    ...codexResult.pendingWrites,
    ...antigravityResult.pendingWrites,
  ];

  if (allWrites.length > 0) {
    db.runInTransaction(() => {
      for (const item of allWrites) {
        db.upsertSyncedSession(item.fileMeta, item.session);
      }
    });
  }

  let kvdiffStatus = { skipped: true, reason: "not_configured", importedSessions: 0 };
  if (kvdiffDb) {
    const kvRes = importKvdiffDatabase(kvdiffDb);
    kvdiffStatus = {
      skipped: kvRes.skipped,
      reason: kvRes.reason,
      importedSessions: kvRes.importedSessions,
    };
    if (!kvRes.skipped) {
      db.replaceKvdiffImports(kvRes.rows);
    }
  }

  const kvSummary = db.getKvdiffSummary();
  const filesScanned =
    claudeResult.stats.scanned + codexResult.stats.scanned + antigravityResult.stats.scanned;
  const filesSynced =
    claudeResult.stats.synced + codexResult.stats.synced + antigravityResult.stats.synced;
  const filesSkipped =
    claudeResult.stats.skipped + codexResult.stats.skipped + antigravityResult.stats.skipped;
  const loopsDetected =
    claudeResult.stats.loops + codexResult.stats.loops + antigravityResult.stats.loops;

  return {
    dbPath: db.dbPath,
    filesScanned,
    filesSynced,
    filesSkipped,
    sessionsUpserted: allWrites.length,
    loopsDetected,
    byHarness: {
      claude: claudeResult.stats,
      codex: codexResult.stats,
      antigravity: antigravityResult.stats,
    },
    kvdiff: {
      ...kvdiffStatus,
      ...kvSummary,
    },
  };
}

export function formatSyncSummary(result) {
  const lines = [
    `Ledger: ${result.dbPath}`,
    `Synced ${result.filesSynced} file(s), skipped ${result.filesSkipped} unchanged (scanned ${result.filesScanned}).`,
    `  claude:      ${result.byHarness.claude.synced} synced, ${result.byHarness.claude.skipped} unchanged, ${result.byHarness.claude.loops} loop(s)`,
    `  codex:       ${result.byHarness.codex.synced} synced, ${result.byHarness.codex.skipped} unchanged, ${result.byHarness.codex.loops} loop(s)`,
    `  antigravity: ${result.byHarness.antigravity.synced} synced, ${result.byHarness.antigravity.skipped} unchanged, ${result.byHarness.antigravity.loops} loop(s)`,
  ];

  if (!result.kvdiff.skipped) {
    lines.push(
      `  kvdiff:      imported ${result.kvdiff.importedSessions} session(s), avg hit ${result.kvdiff.avgCacheHitPct.toFixed(1)}%, wasted $${result.kvdiff.totalWastedUsd.toFixed(2)}`
    );
  }
  return lines.join("\n");
}
