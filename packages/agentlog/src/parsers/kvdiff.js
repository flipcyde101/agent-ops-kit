import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { num } from "./common.js";

function toPct(rateOrPct) {
  const v = num(rateOrPct);
  if (v <= 0) return 0;
  // kvdiff stores cache_hit_rate in 0..1, whereas pre-aggregated tables may store 0..100
  return v <= 1 ? v * 100 : Math.min(100, v);
}

function getTableColumns(db, tableName) {
  const rows = db.prepare(`PRAGMA table_info(${JSON.stringify(tableName)})`).all();
  return new Set(rows.map((r) => String(r.name)));
}

export function importKvdiffDatabase(kvdiffDbPath) {
  if (!kvdiffDbPath) {
    return { skipped: true, reason: "not_configured", importedSessions: 0, rows: [] };
  }
  const resolved = resolve(kvdiffDbPath);
  if (!existsSync(resolved)) {
    return { skipped: true, reason: "not_found", importedSessions: 0, rows: [] };
  }

  let db;
  try {
    db = new DatabaseSync(resolved, { readOnly: true });
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => String(r.name))
    );

    const hasSessions = tables.has("sessions");
    const hasTurns = tables.has("turns");

    if (hasSessions && hasTurns) {
      const turnCols = getTableColumns(db, "turns");
      const sessionCols = getTableColumns(db, "sessions");
      if (
        sessionCols.has("id") &&
        turnCols.has("session_id") &&
        turnCols.has("cache_hit_rate") &&
        turnCols.has("wasted_usd")
      ) {
        const hasLabel = sessionCols.has("label");
        const hasCreated = sessionCols.has("created_at_ms");
        const hasModel = turnCols.has("model");
        const hasCost = turnCols.has("cost_usd");
        const hasBreakKind = turnCols.has("break_kind");
        const hasTurnIndex = turnCols.has("turn_index");

        const avgRateExpr = hasTurnIndex
          ? "COALESCE(AVG(CASE WHEN t.turn_index > 1 THEN t.cache_hit_rate ELSE t.cache_hit_rate END), 0)"
          : "COALESCE(AVG(t.cache_hit_rate), 0)";

        const rawRows = db
          .prepare(
            `SELECT
              s.id AS session_id,
              ${hasLabel ? "s.label" : "s.id"} AS label,
              ${hasCreated ? "s.created_at_ms" : "0"} AS created_at_ms,
              COUNT(t.session_id) AS turn_count,
              ${hasModel ? "COALESCE(MAX(t.model), 'unknown')" : "'unknown'"} AS model,
              ${avgRateExpr} AS avg_hit_rate,
              ${hasCost ? "COALESCE(SUM(t.cost_usd), 0)" : "0"} AS total_cost_usd,
              COALESCE(SUM(t.wasted_usd), 0) AS total_wasted_usd,
              ${
                hasBreakKind
                  ? "COALESCE(SUM(CASE WHEN t.break_kind NOT IN ('NONE', 'FIRST_TURN') THEN 1 ELSE 0 END), 0)"
                  : "0"
              } AS break_count
            FROM sessions s
            LEFT JOIN turns t ON t.session_id = s.id
            GROUP BY s.id`
          )
          .all();

        const rows = rawRows.map((r) => ({
          sessionId: String(r.session_id),
          label: String(r.label ?? r.session_id),
          model: String(r.model ?? "unknown"),
          createdAtMs: num(r.created_at_ms) || Date.now(),
          turnCount: num(r.turn_count),
          cacheHitPct: toPct(r.avg_hit_rate),
          costUsd: num(r.total_cost_usd),
          wastedUsd: num(r.total_wasted_usd),
          breakCount: num(r.break_count),
        }));

        return { skipped: false, reason: null, importedSessions: rows.length, rows };
      }
    }

    if (hasTurns) {
      const turnCols = getTableColumns(db, "turns");
      if (turnCols.has("cache_hit_rate") && turnCols.has("wasted_usd")) {
        const groupCol = turnCols.has("session_id") ? "session_id" : "'default'";
        const hasModel = turnCols.has("model");
        const hasCost = turnCols.has("cost_usd");
        const hasTs = turnCols.has("timestamp_ms");

        const rawRows = db
          .prepare(
            `SELECT
              ${groupCol} AS session_id,
              COUNT(*) AS turn_count,
              ${hasModel ? "COALESCE(MAX(model), 'unknown')" : "'unknown'"} AS model,
              ${hasTs ? "COALESCE(MIN(timestamp_ms), 0)" : "0"} AS created_at_ms,
              COALESCE(AVG(cache_hit_rate), 0) AS avg_hit_rate,
              ${hasCost ? "COALESCE(SUM(cost_usd), 0)" : "0"} AS total_cost_usd,
              COALESCE(SUM(wasted_usd), 0) AS total_wasted_usd
            FROM turns
            GROUP BY session_id`
          )
          .all();

        const rows = rawRows.map((r) => ({
          sessionId: String(r.session_id),
          label: String(r.session_id),
          model: String(r.model ?? "unknown"),
          createdAtMs: num(r.created_at_ms) || Date.now(),
          turnCount: num(r.turn_count),
          cacheHitPct: toPct(r.avg_hit_rate),
          costUsd: num(r.total_cost_usd),
          wastedUsd: num(r.total_wasted_usd),
          breakCount: 0,
        }));

        return { skipped: false, reason: null, importedSessions: rows.length, rows };
      }
    }

    if (hasSessions) {
      const sessionCols = getTableColumns(db, "sessions");
      const rateCol = sessionCols.has("avg_cache_hit_rate")
        ? "avg_cache_hit_rate"
        : sessionCols.has("cache_hit_rate")
          ? "cache_hit_rate"
          : null;
      const wasteCol = sessionCols.has("total_wasted_usd")
        ? "total_wasted_usd"
        : sessionCols.has("wasted_usd")
          ? "wasted_usd"
          : null;

      if (sessionCols.has("id") && rateCol && wasteCol) {
        const rawRows = db
          .prepare(
            `SELECT
              id AS session_id,
              ${sessionCols.has("label") ? "label" : "id"} AS label,
              ${sessionCols.has("model") ? "model" : "'unknown'"} AS model,
              ${sessionCols.has("created_at_ms") ? "created_at_ms" : "0"} AS created_at_ms,
              COALESCE(${rateCol}, 0) AS avg_hit_rate,
              COALESCE(${wasteCol}, 0) AS total_wasted_usd
            FROM sessions`
          )
          .all();

        const rows = rawRows.map((r) => ({
          sessionId: String(r.session_id),
          label: String(r.label ?? r.session_id),
          model: String(r.model ?? "unknown"),
          createdAtMs: num(r.created_at_ms) || Date.now(),
          turnCount: 0,
          cacheHitPct: toPct(r.avg_hit_rate),
          costUsd: 0,
          wastedUsd: num(r.total_wasted_usd),
          breakCount: 0,
        }));

        return { skipped: false, reason: null, importedSessions: rows.length, rows };
      }
    }

    return { skipped: true, reason: "unsupported_schema", importedSessions: 0, rows: [] };
  } catch {
    return { skipped: true, reason: "read_error", importedSessions: 0, rows: [] };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
}
