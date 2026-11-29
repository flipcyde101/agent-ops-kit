import { createServer } from "node:http";
import { AgentLogDb } from "./db.js";
import { formatInt, formatPct, formatUsd } from "./report.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTimestamp(ms) {
  if (!ms || !Number.isFinite(ms)) return "-";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function buildDashboardPayload(db, { days = 30, nowMs = Date.now() } = {}) {
  const byProject = db.queryReport({ days, by: "project", loopsOnly: false, nowMs });
  const byHarness = db.queryReport({ days, by: "harness", loopsOnly: false, nowMs });
  const loopSessions = db.queryLoopSessions({ days, limit: 50, nowMs });
  return {
    days,
    dbPath: db.dbPath,
    totals: byProject.totals,
    byProject: byProject.rows,
    byHarness: byHarness.rows,
    loopSessions,
    kvdiff: byProject.kvdiff,
  };
}

export function renderDashboardHtml(payload) {
  const { days, dbPath, totals, byProject, byHarness, loopSessions, kvdiff } = payload;
  const windowLabel = days > 0 ? `Last ${days} Days` : "All Time";

  const projectRowsHtml =
    byProject.length === 0
      ? `<tr><td colspan="8" class="empty">No sessions recorded in this window. Run <code>agentlog sync</code> first.</td></tr>`
      : byProject
          .map(
            (r) => `<tr>
              <td class="mono strong">${escapeHtml(r.key)}</td>
              <td class="num">${formatInt(r.sessions)}</td>
              <td class="num">${formatInt(r.inputTokens)}</td>
              <td class="num">${formatInt(r.outputTokens)}</td>
              <td class="num">${formatInt(r.cachedTokens)}</td>
              <td class="num">${formatPct(r.cacheHitPct)}</td>
              <td class="num accent">${formatUsd(r.estUsd)}</td>
              <td class="num">${
                r.loopCount > 0
                  ? `<span class="badge warn">${formatInt(r.loopCount)}</span>`
                  : `<span class="muted">0</span>`
              }</td>
            </tr>`
          )
          .join("\n");

  const harnessRowsHtml =
    byHarness.length === 0
      ? `<tr><td colspan="7" class="empty">No harness activity in this window.</td></tr>`
      : byHarness
          .map(
            (r) => `<tr>
              <td><span class="badge harness">${escapeHtml(r.key)}</span></td>
              <td class="num">${formatInt(r.sessions)}</td>
              <td class="num">${formatInt(r.inputTokens)}</td>
              <td class="num">${formatInt(r.outputTokens)}</td>
              <td class="num">${formatPct(r.cacheHitPct)}</td>
              <td class="num accent">${formatUsd(r.estUsd)}</td>
              <td class="num">${formatInt(r.loopCount)}</td>
            </tr>`
          )
          .join("\n");

  const loopRowsHtml =
    loopSessions.length === 0
      ? `<tr><td colspan="8" class="empty">Zero retry loops detected in this window.</td></tr>`
      : loopSessions
          .map(
            (s) => `<tr>
              <td class="mono">${escapeHtml(s.sessionId.slice(0, 20))}</td>
              <td><span class="badge harness">${escapeHtml(s.harness)}</span></td>
              <td class="mono strong">${escapeHtml(s.project)}</td>
              <td class="mono muted">${escapeHtml(s.model)}</td>
              <td class="num">${formatInt(s.toolCalls)} / <span class="err">${formatInt(
                s.errorCount
              )} err</span></td>
              <td class="warn-text">${escapeHtml(s.loopReason || "Retry loop flagged")}</td>
              <td class="num">${formatUsd(s.costUsd)}</td>
              <td class="mono muted">${escapeHtml(formatTimestamp(s.endedAtMs))}</td>
            </tr>`
          )
          .join("\n");

  const kvdiffNote =
    kvdiff && kvdiff.importedSessions > 0
      ? `<div class="kv-banner">
          <strong>kvdiff prompt-cache import:</strong>
          ${formatInt(kvdiff.importedSessions)} session(s) |
          Avg Hit ${formatPct(kvdiff.avgCacheHitPct)} |
          Wasted ${formatUsd(kvdiff.totalWastedUsd)}
        </div>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>agentlog - Local Session & Token Ledger</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #121826;
      --border: #1f293d;
      --text: #e5e9f0;
      --muted: #8a96ad;
      --accent: #38bdf8;
      --green: #34d399;
      --warn: #fbbf24;
      --danger: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 24px 56px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    .wrap { max-width: 1180px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 22px;
    }
    h1 { margin: 0; font-size: 1.35rem; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 0.85rem; margin-top: 2px; }
    .nav-pills { display: flex; gap: 8px; }
    .pill {
      text-decoration: none;
      color: var(--muted);
      background: var(--panel);
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 6px;
      font-size: 0.82rem;
    }
    .pill.active, .pill:hover { color: var(--text); border-color: var(--accent); }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px 18px;
    }
    .card-label { color: var(--muted); font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .card-value { font-size: 1.7rem; font-weight: 700; margin-top: 6px; }
    .card-foot { color: var(--muted); font-size: 0.8rem; margin-top: 4px; }
    .kv-banner {
      background: rgba(56, 189, 248, 0.08);
      border: 1px solid rgba(56, 189, 248, 0.3);
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 22px;
      font-size: 0.86rem;
    }
    section {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      margin-bottom: 22px;
      overflow: hidden;
    }
    .sec-head {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    h2 { margin: 0; font-size: 1rem; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { padding: 10px 16px; border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-weight: 600; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.04em; }
    tr:last-child td { border-bottom: none; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.83rem; }
    .strong { font-weight: 600; color: #fff; }
    .muted { color: var(--muted); }
    .accent { color: var(--accent); font-weight: 600; }
    .err { color: var(--danger); }
    .warn-text { color: var(--warn); }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
    }
    .badge.warn { background: rgba(251, 191, 36, 0.16); color: var(--warn); }
    .badge.harness { background: rgba(56, 189, 248, 0.14); color: var(--accent); }
    .empty { text-align: center; color: var(--muted); padding: 24px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--accent); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>agentlog</h1>
        <div class="sub">Read-only local ledger (${escapeHtml(windowLabel)}) | <code>${escapeHtml(dbPath)}</code></div>
      </div>
      <nav class="nav-pills">
        <a class="pill ${days === 7 ? "active" : ""}" href="/?days=7">7 Days</a>
        <a class="pill ${days === 30 ? "active" : ""}" href="/?days=30">30 Days</a>
        <a class="pill ${days === 0 ? "active" : ""}" href="/?days=0">All Time</a>
      </nav>
    </header>

    <div class="cards">
      <div class="card">
        <div class="card-label">Total Sessions</div>
        <div class="card-value">${formatInt(totals.sessions)}</div>
        <div class="card-foot">${formatInt(byProject.length)} active project(s)</div>
      </div>
      <div class="card">
        <div class="card-label">Estimated Spend</div>
        <div class="card-value accent">${formatUsd(totals.estUsd)}</div>
        <div class="card-foot">${formatInt(totals.outputTokens)} output tokens</div>
      </div>
      <div class="card">
        <div class="card-label">Prompt Cache Hit %</div>
        <div class="card-value" style="color: var(--green)">${formatPct(totals.cacheHitPct)}</div>
        <div class="card-foot">${formatInt(totals.cachedTokens)} cached / ${formatInt(totals.inputTokens)} uncached</div>
      </div>
      <div class="card">
        <div class="card-label">Flagged Retry Loops</div>
        <div class="card-value" style="color: ${totals.loopCount > 0 ? "var(--warn)" : "var(--text)"}">${formatInt(totals.loopCount)}</div>
        <div class="card-foot">Sessions with >= 3 consecutive or identical errors</div>
      </div>
    </div>

    ${kvdiffNote}

    <section>
      <div class="sec-head">
        <h2>Per-Project Spend</h2>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Project</th>
              <th class="num">Sessions</th>
              <th class="num">Input</th>
              <th class="num">Output</th>
              <th class="num">Cached</th>
              <th class="num">Cache Hit %</th>
              <th class="num">Est. USD</th>
              <th class="num">Loops</th>
            </tr>
          </thead>
          <tbody>
            ${projectRowsHtml}
          </tbody>
        </table>
      </div>
    </section>

    <section>
      <div class="sec-head">
        <h2>By Harness</h2>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Harness</th>
              <th class="num">Sessions</th>
              <th class="num">Input</th>
              <th class="num">Output</th>
              <th class="num">Cache Hit %</th>
              <th class="num">Est. USD</th>
              <th class="num">Loops</th>
            </tr>
          </thead>
          <tbody>
            ${harnessRowsHtml}
          </tbody>
        </table>
      </div>
    </section>

    <section>
      <div class="sec-head">
        <h2>Flagged Retry-Loop Sessions</h2>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Session</th>
              <th>Harness</th>
              <th>Project</th>
              <th>Model</th>
              <th class="num">Calls / Errors</th>
              <th>Loop Diagnosis</th>
              <th class="num">Est. USD</th>
              <th>Ended</th>
            </tr>
          </thead>
          <tbody>
            ${loopRowsHtml}
          </tbody>
        </table>
      </div>
    </section>
  </div>
</body>
</html>`;
}

export async function startUiServer({ dbPath, port = 4322, days = 30, nowMs } = {}) {
  const db = new AgentLogDb(dbPath);

  const server = createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const daysParam = reqUrl.searchParams.get("days");
      const activeDays =
        daysParam !== null && daysParam !== "" && Number.isFinite(Number(daysParam))
          ? Math.max(0, Number(daysParam))
          : days;

      if (reqUrl.pathname === "/healthz") {
        const body = JSON.stringify({ ok: true });
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(body);
        return;
      }

      if (reqUrl.pathname === "/api/summary") {
        const payload = buildDashboardPayload(db, {
          days: activeDays,
          nowMs: nowMs ?? Date.now(),
        });
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (reqUrl.pathname === "/") {
        const payload = buildDashboardPayload(db, {
          days: activeDays,
          nowMs: nowMs ?? Date.now(),
        });
        const html = renderDashboardHtml(payload);
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(html);
        return;
      }

      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Internal Server Error: ${err?.message || String(err)}`);
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}`;

  let closed = false;
  const close = () =>
    new Promise((resolveClose) => {
      if (closed) {
        resolveClose();
        return;
      }
      closed = true;
      server.close(() => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolveClose();
      });
    });

  return { server, port: actualPort, url, close };
}
