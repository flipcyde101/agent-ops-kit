import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

export function resolveDbPath(explicitPath) {
  if (explicitPath && String(explicitPath).trim()) {
    const raw = String(explicitPath).trim();
    return raw === ":memory:" ? ":memory:" : resolve(raw);
  }
  if (process.env.AGENTLOG_DB && process.env.AGENTLOG_DB.trim()) {
    const envRaw = process.env.AGENTLOG_DB.trim();
    return envRaw === ":memory:" ? ":memory:" : resolve(envRaw);
  }
  return join(homedir(), ".agentlog", "agentlog.db");
}

const VALID_GROUP_BY = new Set(["project", "harness", "model", "day"]);

export class AgentLogDb {
  constructor(dbPath) {
    this.dbPath = resolveDbPath(dbPath);
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS synced_files (
        file_path TEXT PRIMARY KEY,
        harness TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size_bytes INTEGER NOT NULL,
        session_key TEXT NOT NULL,
        synced_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_key TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        harness TEXT NOT NULL,
        project TEXT NOT NULL,
        cwd TEXT,
        model TEXT NOT NULL,
        source_file TEXT NOT NULL,
        started_at_ms INTEGER NOT NULL,
        ended_at_ms INTEGER NOT NULL,
        step_count INTEGER NOT NULL DEFAULT 0,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_prompt_tokens INTEGER NOT NULL DEFAULT 0,
        cache_hit_pct REAL NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        wasted_usd REAL NOT NULL DEFAULT 0,
        has_loop INTEGER NOT NULL DEFAULT 0,
        loop_count INTEGER NOT NULL DEFAULT 0,
        loop_reason TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS kvdiff_imports (
        session_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        turn_count INTEGER NOT NULL DEFAULT 0,
        cache_hit_pct REAL NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        wasted_usd REAL NOT NULL DEFAULT 0,
        break_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions (ended_at_ms);
      CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions (project);
      CREATE INDEX IF NOT EXISTS idx_sessions_harness ON sessions (harness);
      CREATE INDEX IF NOT EXISTS idx_sessions_loop ON sessions (has_loop);
    `);
  }

  getSyncedFile(filePath) {
    return (
      this.db
        .prepare(
          "SELECT file_path, harness, mtime_ms, size_bytes, session_key, synced_at_ms FROM synced_files WHERE file_path = ?"
        )
        .get(filePath) ?? null
    );
  }

  runInTransaction(fn) {
    this.db.exec("BEGIN;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  upsertSyncedSession(fileMeta, session) {
    this.db
      .prepare(
        `INSERT INTO sessions (
          session_key, session_id, harness, project, cwd, model, source_file,
          started_at_ms, ended_at_ms, step_count, tool_calls, error_count,
          input_tokens, cache_read_tokens, cache_write_tokens, output_tokens,
          total_prompt_tokens, cache_hit_pct, cost_usd, wasted_usd,
          has_loop, loop_count, loop_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_key) DO UPDATE SET
          session_id = excluded.session_id,
          harness = excluded.harness,
          project = excluded.project,
          cwd = excluded.cwd,
          model = excluded.model,
          source_file = excluded.source_file,
          started_at_ms = excluded.started_at_ms,
          ended_at_ms = excluded.ended_at_ms,
          step_count = excluded.step_count,
          tool_calls = excluded.tool_calls,
          error_count = excluded.error_count,
          input_tokens = excluded.input_tokens,
          cache_read_tokens = excluded.cache_read_tokens,
          cache_write_tokens = excluded.cache_write_tokens,
          output_tokens = excluded.output_tokens,
          total_prompt_tokens = excluded.total_prompt_tokens,
          cache_hit_pct = excluded.cache_hit_pct,
          cost_usd = excluded.cost_usd,
          wasted_usd = excluded.wasted_usd,
          has_loop = excluded.has_loop,
          loop_count = excluded.loop_count,
          loop_reason = excluded.loop_reason`
      )
      .run(
        session.sessionKey,
        session.sessionId,
        session.harness,
        session.project,
        session.cwd ?? null,
        session.model,
        session.sourceFile,
        session.startedAtMs,
        session.endedAtMs,
        session.stepCount,
        session.toolCalls,
        session.errorCount,
        session.inputTokens,
        session.cacheReadTokens,
        session.cacheWriteTokens,
        session.outputTokens,
        session.totalPromptTokens,
        session.cacheHitPct,
        session.costUsd,
        session.wastedUsd ?? 0,
        session.hasLoop ? 1 : 0,
        session.loopCount,
        session.loopReason || ""
      );

    this.db
      .prepare(
        `INSERT INTO synced_files (file_path, harness, mtime_ms, size_bytes, session_key, synced_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_path) DO UPDATE SET
           harness = excluded.harness,
           mtime_ms = excluded.mtime_ms,
           size_bytes = excluded.size_bytes,
           session_key = excluded.session_key,
           synced_at_ms = excluded.synced_at_ms`
      )
      .run(
        fileMeta.filePath,
        fileMeta.harness,
        fileMeta.mtimeMs,
        fileMeta.sizeBytes,
        session.sessionKey,
        fileMeta.syncedAtMs
      );
  }

  replaceKvdiffImports(rows) {
    this.runInTransaction(() => {
      this.db.exec("DELETE FROM kvdiff_imports;");
      const stmt = this.db.prepare(
        `INSERT INTO kvdiff_imports (
          session_id, label, model, created_at_ms, turn_count,
          cache_hit_pct, cost_usd, wasted_usd, break_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const r of rows) {
        stmt.run(
          r.sessionId,
          r.label,
          r.model,
          r.createdAtMs,
          r.turnCount,
          r.cacheHitPct,
          r.costUsd,
          r.wastedUsd,
          r.breakCount
        );
      }
    });
  }

  getKvdiffSummary() {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) AS imported_sessions,
          COALESCE(AVG(cache_hit_pct), 0) AS avg_cache_hit_pct,
          COALESCE(SUM(cost_usd), 0) AS total_cost_usd,
          COALESCE(SUM(wasted_usd), 0) AS total_wasted_usd,
          COALESCE(SUM(break_count), 0) AS total_breaks
         FROM kvdiff_imports`
      )
      .get();
    return {
      importedSessions: Number(row?.imported_sessions ?? 0),
      avgCacheHitPct: Number(row?.avg_cache_hit_pct ?? 0),
      totalCostUsd: Number(row?.total_cost_usd ?? 0),
      totalWastedUsd: Number(row?.total_wasted_usd ?? 0),
      totalBreaks: Number(row?.total_breaks ?? 0),
    };
  }

  queryReport({ days = 7, by = "project", loopsOnly = false, nowMs = Date.now() } = {}) {
    if (!VALID_GROUP_BY.has(by)) {
      throw new Error(`Invalid --by value "${by}". Expected project, harness, model, or day.`);
    }

    const groupExpr =
      by === "day"
        ? "strftime('%Y-%m-%d', ended_at_ms / 1000, 'unixepoch')"
        : by;

    const whereClauses = [];
    const params = [];

    if (days !== null && days !== undefined && Number(days) > 0) {
      const cutoffMs = nowMs - Number(days) * 86_400_000;
      whereClauses.push("ended_at_ms >= ?");
      params.push(cutoffMs);
    }
    if (loopsOnly) {
      whereClauses.push("has_loop = 1");
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const orderSql = by === "day" ? "ORDER BY group_key DESC" : "ORDER BY est_usd DESC, sessions DESC, group_key ASC";

    const rows = this.db
      .prepare(
        `SELECT
          ${groupExpr} AS group_key,
          COUNT(*) AS sessions,
          COALESCE(SUM(input_tokens + cache_write_tokens), 0) AS input_tokens,
          COALESCE(SUM(input_tokens), 0) AS raw_input_tokens,
          COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(cache_read_tokens), 0) AS cached_tokens,
          COALESCE(SUM(total_prompt_tokens), 0) AS total_prompt_tokens,
          COALESCE(SUM(cost_usd), 0) AS est_usd,
          COALESCE(SUM(has_loop), 0) AS loop_count
        FROM sessions
        ${whereSql}
        GROUP BY group_key
        ${orderSql}`
      )
      .all(...params);

    const mappedRows = rows.map((r) => {
      const totalPrompt = Number(r.total_prompt_tokens ?? 0);
      const cached = Number(r.cached_tokens ?? 0);
      const cacheHitPct = totalPrompt > 0 ? (cached / totalPrompt) * 100 : 0;
      return {
        key: String(r.group_key ?? "unknown"),
        sessions: Number(r.sessions ?? 0),
        inputTokens: Number(r.input_tokens ?? 0),
        rawInputTokens: Number(r.raw_input_tokens ?? 0),
        cacheWriteTokens: Number(r.cache_write_tokens ?? 0),
        outputTokens: Number(r.output_tokens ?? 0),
        cachedTokens: cached,
        totalPromptTokens: totalPrompt,
        cacheHitPct,
        estUsd: Number(r.est_usd ?? 0),
        loopCount: Number(r.loop_count ?? 0),
      };
    });

    const totals = mappedRows.reduce(
      (acc, r) => {
        acc.sessions += r.sessions;
        acc.inputTokens += r.inputTokens;
        acc.rawInputTokens += r.rawInputTokens;
        acc.cacheWriteTokens += r.cacheWriteTokens;
        acc.outputTokens += r.outputTokens;
        acc.cachedTokens += r.cachedTokens;
        acc.totalPromptTokens += r.totalPromptTokens;
        acc.estUsd += r.estUsd;
        acc.loopCount += r.loopCount;
        return acc;
      },
      {
        sessions: 0,
        inputTokens: 0,
        rawInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        totalPromptTokens: 0,
        cacheHitPct: 0,
        estUsd: 0,
        loopCount: 0,
      }
    );
    totals.cacheHitPct =
      totals.totalPromptTokens > 0 ? (totals.cachedTokens / totals.totalPromptTokens) * 100 : 0;

    return {
      by,
      days: Number(days),
      loopsOnly: Boolean(loopsOnly),
      rows: mappedRows,
      totals,
      kvdiff: this.getKvdiffSummary(),
    };
  }

  queryLoopSessions({ days = 30, limit = 50, nowMs = Date.now() } = {}) {
    const whereClauses = ["has_loop = 1"];
    const params = [];
    if (days !== null && days !== undefined && Number(days) > 0) {
      whereClauses.push("ended_at_ms >= ?");
      params.push(nowMs - Number(days) * 86_400_000);
    }
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT
          session_id, harness, project, model, started_at_ms, ended_at_ms,
          tool_calls, error_count, input_tokens + cache_write_tokens AS input_tokens,
          cache_read_tokens AS cached_tokens, output_tokens, cache_hit_pct,
          cost_usd, loop_count, loop_reason
         FROM sessions
         WHERE ${whereClauses.join(" AND ")}
         ORDER BY ended_at_ms DESC
         LIMIT ?`
      )
      .all(...params);

    return rows.map((r) => ({
      sessionId: String(r.session_id),
      harness: String(r.harness),
      project: String(r.project),
      model: String(r.model),
      startedAtMs: Number(r.started_at_ms),
      endedAtMs: Number(r.ended_at_ms),
      toolCalls: Number(r.tool_calls),
      errorCount: Number(r.error_count),
      inputTokens: Number(r.input_tokens),
      cachedTokens: Number(r.cached_tokens),
      outputTokens: Number(r.output_tokens),
      cacheHitPct: Number(r.cache_hit_pct),
      costUsd: Number(r.cost_usd),
      loopCount: Number(r.loop_count),
      loopReason: String(r.loop_reason || ""),
    }));
  }

  close() {
    this.db.close();
  }
}
