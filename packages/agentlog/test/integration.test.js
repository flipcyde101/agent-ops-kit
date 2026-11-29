import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { runCli } from "../src/cli.js";
import { startUiServer } from "../src/ui.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = resolve(__dirname, "..", "bin", "agentlog.js");

function writeJsonl(filePath, objects) {
  mkdirSync(join(filePath, ".."), { recursive: true });
  const text = objects.map((o) => JSON.stringify(o)).join("\n") + "\n";
  writeFileSync(filePath, text, "utf8");
}

function createCliCapture() {
  const out = [];
  const err = [];
  return {
    io: {
      stdout: (msg) => out.push(String(msg)),
      stderr: (msg) => err.push(String(msg)),
    },
    getStdout: () => out.join("\n"),
    getStderr: () => err.join("\n"),
  };
}

describe("end-to-end sync, report, kvdiff import, and HTTP UI", () => {
  let rootDir;
  let dbPath;
  let claudeDir;
  let codexDir;
  let antigravityDir;
  let kvdiffPath;
  let badKvdiffPath;

  const nowIso = new Date().toISOString();

  before(() => {
    rootDir = mkdtempSync(join(tmpdir(), "agentlog-test-"));
    dbPath = join(rootDir, "ledger", "agentlog.db");
    claudeDir = join(rootDir, "claude");
    codexDir = join(rootDir, "codex");
    antigravityDir = join(rootDir, "antigravity");
    kvdiffPath = join(rootDir, "kvdiff", "kvdiff.db");
    badKvdiffPath = join(rootDir, "kvdiff", "bad.db");

    // 1. Claude Code fixture (project foo, requestId deduplication, 3 identical failing Bash calls)
    writeJsonl(join(claudeDir, "D--Codex-Projects-foo", "claude-sess-1.jsonl"), [
      {
        type: "user",
        sessionId: "claude-sess-1",
        cwd: "D:\\Codex\\Projects\\foo\\src",
        timestamp: nowIso,
        message: { role: "user", content: "Run tests" },
      },
      // Two streaming blocks sharing req_1: should NOT double-count tokens
      {
        type: "assistant",
        sessionId: "claude-sess-1",
        requestId: "req_1",
        timestamp: nowIso,
        message: {
          model: "claude-sonnet-4",
          usage: {
            input_tokens: 500,
            cache_creation_input_tokens: 500,
            cache_read_input_tokens: 4000,
            output_tokens: 200,
          },
          content: [{ type: "thinking", thinking: "Checking..." }],
        },
      },
      {
        type: "assistant",
        sessionId: "claude-sess-1",
        requestId: "req_1",
        timestamp: nowIso,
        message: {
          model: "claude-sonnet-4",
          usage: {
            input_tokens: 500,
            cache_creation_input_tokens: 500,
            cache_read_input_tokens: 4000,
            output_tokens: 200,
          },
          content: [{ type: "tool_use", id: "tu_1", name: "Bash", input: { command: "npm test" } }],
        },
      },
      {
        type: "user",
        sessionId: "claude-sess-1",
        timestamp: nowIso,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: true, content: "Exit 1" }],
        },
      },
      {
        type: "assistant",
        sessionId: "claude-sess-1",
        requestId: "req_2",
        timestamp: nowIso,
        message: {
          model: "claude-sonnet-4",
          usage: {
            input_tokens: 200,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 4800,
            output_tokens: 100,
          },
          content: [{ type: "tool_use", id: "tu_2", name: "Bash", input: { command: "npm test" } }],
        },
      },
      {
        type: "user",
        sessionId: "claude-sess-1",
        timestamp: nowIso,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_2", is_error: true, content: "Exit 1" }],
        },
      },
      {
        type: "assistant",
        sessionId: "claude-sess-1",
        requestId: "req_3",
        timestamp: nowIso,
        message: {
          model: "claude-sonnet-4",
          usage: {
            input_tokens: 300,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 5000,
            output_tokens: 100,
          },
          content: [{ type: "tool_use", id: "tu_3", name: "Bash", input: { command: "npm test" } }],
        },
      },
      {
        type: "user",
        sessionId: "claude-sess-1",
        timestamp: nowIso,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_3", is_error: true, content: "Exit 1" }],
        },
      },
    ]);

    // 2. Codex CLI fixture A (project foo, clean session with cumulative token_count)
    writeJsonl(join(codexDir, "2026", "11", "rollout-codex-1.jsonl"), [
      {
        timestamp: nowIso,
        type: "session_meta",
        payload: {
          session_id: "codex-sess-1",
          cwd: "D:\\Codex\\Projects\\foo",
        },
      },
      {
        timestamp: nowIso,
        type: "turn_context",
        payload: {
          cwd: "D:\\Codex\\Projects\\foo",
          model: "gpt-5-codex",
        },
      },
      {
        timestamp: nowIso,
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "call_ok_1",
          name: "exec",
          input: "node -v",
        },
      },
      {
        timestamp: nowIso,
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          call_id: "call_ok_1",
          output: JSON.stringify({ output: "v24.19.0", metadata: { exit_code: 0 } }),
        },
      },
      {
        timestamp: nowIso,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 10000,
              cached_input_tokens: 8000,
              cache_write_input_tokens: 0,
              output_tokens: 500,
            },
          },
        },
      },
    ]);

    // 3. Codex CLI fixture B (project bar, 3 consecutive non-zero command failures)
    writeJsonl(join(codexDir, "2026", "11", "rollout-codex-2.jsonl"), [
      {
        timestamp: nowIso,
        type: "session_meta",
        payload: {
          session_id: "codex-sess-2",
          cwd: "D:\\Codex\\Projects\\bar",
          model: "gpt-5.1-codex-mini",
        },
      },
      {
        timestamp: nowIso,
        type: "event_msg",
        payload: { type: "exec_command_end", call_id: "c1", command: "cargo check", exit_code: 101 },
      },
      {
        timestamp: nowIso,
        type: "event_msg",
        payload: { type: "exec_command_end", call_id: "c2", command: "cargo build", exit_code: 101 },
      },
      {
        timestamp: nowIso,
        type: "event_msg",
        payload: { type: "exec_command_end", call_id: "c3", command: "cargo test", exit_code: 101 },
      },
      {
        timestamp: nowIso,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 5000,
              cached_input_tokens: 2500,
              cache_write_input_tokens: 0,
              output_tokens: 250,
            },
          },
        },
      },
    ]);

    // 4. Antigravity fixture (brain/<conv-id>/.system_generated/logs/transcript.jsonl + transcript_full.jsonl)
    const agLogsDir = join(antigravityDir, "conv-ag-42", ".system_generated", "logs");
    const agSteps = [
      {
        step_index: 0,
        type: "USER_INPUT",
        status: "DONE",
        created_at: nowIso,
        content: "Fix bug in D:\\Codex\\Projects\\bar\\src\\index.js",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: nowIso,
        model: "gemini-4-carbon-high",
        input_tokens: 2000,
        cache_read_tokens: 6000,
        output_tokens: 400,
        tool_calls: [
          { name: "edit_file", args: { Path: "D:/Codex/Projects/bar/src/index.js" } },
          { name: "edit_file", args: { Path: "D:/Codex/Projects/bar/src/index.js" } },
          { name: "edit_file", args: { Path: "D:/Codex/Projects/bar/src/index.js" } },
        ],
      },
      {
        step_index: 2,
        type: "GENERIC",
        status: "DONE",
        created_at: nowIso,
        content: "Encountered error in tool execution: Target not found",
      },
      {
        step_index: 3,
        type: "GENERIC",
        status: "DONE",
        created_at: nowIso,
        content: "Encountered error in tool execution: Target not found",
      },
      {
        step_index: 4,
        type: "GENERIC",
        status: "DONE",
        created_at: nowIso,
        content: "Encountered error in tool execution: Target not found",
      },
    ];
    writeJsonl(join(agLogsDir, "transcript.jsonl"), agSteps);
    // Write transcript_full.jsonl next to it to prove we do NOT double-count it
    writeJsonl(join(agLogsDir, "transcript_full.jsonl"), agSteps);

    // 5. Optional kvdiff SQLite databases (one valid, one incompatible schema)
    mkdirSync(join(kvdiffPath, ".."), { recursive: true });
    const kvDb = new DatabaseSync(kvdiffPath);
    kvDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        command TEXT,
        healed INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL
      );
      CREATE TABLE turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        model TEXT NOT NULL,
        cost_usd REAL NOT NULL,
        cache_hit_rate REAL NOT NULL,
        wasted_usd REAL NOT NULL,
        break_kind TEXT NOT NULL
      );
      INSERT INTO sessions (id, label, command, healed, created_at_ms)
        VALUES ('kvs-1', 'claude-code', 'claude', 0, ${Date.now()});
      INSERT INTO turns (session_id, turn_index, model, cost_usd, cache_hit_rate, wasted_usd, break_kind)
        VALUES ('kvs-1', 1, 'claude-sonnet-4', 0.12, 0.25, 0.38, 'TOOL_REORDER'),
               ('kvs-1', 2, 'claude-sonnet-4', 0.04, 0.95, 0.00, 'NONE');
    `);
    kvDb.close();

    const badDb = new DatabaseSync(badKvdiffPath);
    badDb.exec("CREATE TABLE something_else (id INTEGER PRIMARY KEY, note TEXT);");
    badDb.close();
  });

  after(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("supports --help and --version and rejects unknown flags", async () => {
    const helpCap = createCliCapture();
    const helpCode = await runCli(["--help"], helpCap.io);
    assert.equal(helpCode, 0);
    assert.match(helpCap.getStdout(), /agentlog v0\.1\.0/);
    assert.match(helpCap.getStdout(), /agentlog sync/);

    const verCap = createCliCapture();
    const verCode = await runCli(["--version"], verCap.io);
    assert.equal(verCode, 0);
    assert.equal(verCap.getStdout().trim(), "0.1.0");

    const badCap = createCliCapture();
    const badCode = await runCli(["report", "--unknown-flag"], badCap.io);
    assert.equal(badCode, 1);
    assert.match(badCap.getStderr(), /Unknown option/);
  });

  it("incrementally syncs Claude, Codex, Antigravity, and kvdiff logs", async () => {
    // First sync with missing kvdiff file should gracefully skip kvdiff
    const cap1 = createCliCapture();
    const code1 = await runCli(
      [
        "sync",
        "--db",
        dbPath,
        "--claude-dir",
        claudeDir,
        "--codex-dir",
        codexDir,
        "--antigravity-dir",
        antigravityDir,
        "--kvdiff-db",
        join(rootDir, "missing-kvdiff.db"),
        "--json",
      ],
      cap1.io
    );
    assert.equal(code1, 0, cap1.getStderr());
    const sync1 = JSON.parse(cap1.getStdout());
    assert.equal(sync1.filesScanned, 4);
    assert.equal(sync1.filesSynced, 4);
    assert.equal(sync1.filesSkipped, 0);
    assert.equal(sync1.loopsDetected, 3);
    assert.equal(sync1.kvdiff.skipped, true);
    assert.equal(sync1.kvdiff.reason, "not_found");

    // Second sync without file changes should skip all 4 JSONL files, and gracefully skip bad kvdiff schema
    const cap2 = createCliCapture();
    const code2 = await runCli(
      [
        "sync",
        "--db",
        dbPath,
        "--claude-dir",
        claudeDir,
        "--codex-dir",
        codexDir,
        "--antigravity-dir",
        antigravityDir,
        "--kvdiff-db",
        badKvdiffPath,
        "--json",
      ],
      cap2.io
    );
    assert.equal(code2, 0);
    const sync2 = JSON.parse(cap2.getStdout());
    assert.equal(sync2.filesScanned, 4);
    assert.equal(sync2.filesSynced, 0);
    assert.equal(sync2.filesSkipped, 4);
    assert.equal(sync2.kvdiff.skipped, true);
    assert.equal(sync2.kvdiff.reason, "unsupported_schema");

    // Modify 1 Codex JSONL file (append new cumulative token_count) + pass valid kvdiff.db
    const codexFile1 = join(codexDir, "2026", "11", "rollout-codex-1.jsonl");
    appendFileSync(
      codexFile1,
      JSON.stringify({
        timestamp: nowIso,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 15000,
              cached_input_tokens: 12000,
              cache_write_input_tokens: 0,
              output_tokens: 800,
            },
          },
        },
      }) + "\n",
      "utf8"
    );
    const futureDate = new Date(Date.now() + 5000);
    utimesSync(codexFile1, futureDate, futureDate);

    const cap3 = createCliCapture();
    const code3 = await runCli(
      [
        "sync",
        "--db",
        dbPath,
        "--claude-dir",
        claudeDir,
        "--codex-dir",
        codexDir,
        "--antigravity-dir",
        antigravityDir,
        "--kvdiff-db",
        kvdiffPath,
        "--json",
      ],
      cap3.io
    );
    assert.equal(code3, 0);
    const sync3 = JSON.parse(cap3.getStdout());
    assert.equal(sync3.filesSynced, 1);
    assert.equal(sync3.filesSkipped, 3);
    assert.equal(sync3.kvdiff.skipped, false);
    assert.equal(sync3.kvdiff.importedSessions, 1);
    assert.ok(Math.abs(sync3.kvdiff.totalWastedUsd - 0.38) < 1e-6);
  });

  it("aggregates reports accurately by project, harness, model, day, and --loops-only", async () => {
    // Report by project
    const projCap = createCliCapture();
    const projCode = await runCli(
      ["report", "--db", dbPath, "--days", "7", "--by", "project", "--json"],
      projCap.io
    );
    assert.equal(projCode, 0);
    const projReport = JSON.parse(projCap.getStdout());
    assert.equal(projReport.totals.sessions, 4);
    assert.equal(projReport.totals.loopCount, 3);

    const foo = projReport.rows.find((r) => r.key === "foo");
    const bar = projReport.rows.find((r) => r.key === "bar");
    assert.ok(foo, "Expected normalized project foo");
    assert.ok(bar, "Expected normalized project bar");

    // foo = Claude (uncached 500+200+300=1000, cacheWrite 500 -> input 1500, cached 4000+4800+5000=13800, out 400)
    //     + Codex 1 updated (raw 15000 - cached 12000 = input 3000, cached 12000, out 800)
    assert.equal(foo.sessions, 2);
    assert.equal(foo.inputTokens, 4500);
    assert.equal(foo.cachedTokens, 25800);
    assert.equal(foo.outputTokens, 1200);
    assert.equal(foo.loopCount, 1);

    // bar = Codex 2 (input 2500, cached 2500, out 250, loop) + Antigravity (input 2000, cached 6000, out 400, loop)
    assert.equal(bar.sessions, 2);
    assert.equal(bar.inputTokens, 4500);
    assert.equal(bar.cachedTokens, 8500);
    assert.equal(bar.outputTokens, 650);
    assert.equal(bar.loopCount, 2);

    // Report by harness (table text + JSON)
    const harnessCap = createCliCapture();
    const harnessCode = await runCli(
      ["report", "--db", dbPath, "--by", "harness", "--json"],
      harnessCap.io
    );
    assert.equal(harnessCode, 0);
    const harnessReport = JSON.parse(harnessCap.getStdout());
    const harnessMap = new Map(harnessReport.rows.map((r) => [r.key, r]));
    assert.equal(harnessMap.get("claude")?.sessions, 1);
    assert.equal(harnessMap.get("codex")?.sessions, 2);
    assert.equal(harnessMap.get("antigravity")?.sessions, 1);

    // Human-readable table output with AGENTLOG_DB env var and --loops-only
    const prevEnv = process.env.AGENTLOG_DB;
    process.env.AGENTLOG_DB = dbPath;
    try {
      const tableCap = createCliCapture();
      const tableCode = await runCli(["report", "--by", "model", "--loops-only"], tableCap.io);
      assert.equal(tableCode, 0);
      const tableText = tableCap.getStdout();
      assert.match(tableText, /Model/);
      assert.match(tableText, /claude-sonnet-4/);
      assert.match(tableText, /gemini-4-carbon-high/);
      assert.match(tableText, /kvdiff summary:/);
    } finally {
      if (prevEnv === undefined) delete process.env.AGENTLOG_DB;
      else process.env.AGENTLOG_DB = prevEnv;
    }
  });

  it("serves dark HTML dashboard and JSON API on 127.0.0.1 ephemeral port 0", async () => {
    const ui = await startUiServer({ dbPath, port: 0, days: 30 });
    try {
      assert.ok(ui.port > 0);
      assert.match(ui.url, /^http:\/\/127\.0\.0\.1:\d+$/);

      const htmlRes = await fetch(`${ui.url}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.headers.get("content-type") || "", /text\/html/);
      const html = await htmlRes.text();

      assert.match(html, /Per-Project Spend/);
      assert.match(html, /Flagged Retry-Loop Sessions/);
      assert.match(html, /foo/);
      assert.match(html, /bar/);
      assert.match(html, /3\+ identical failing calls \(Bash\)/);
      assert.match(html, /kvdiff prompt-cache import:/);
      assert.equal(html.includes("https://"), false, "Expected zero external CDN URLs");
      assert.equal(html.includes(String.fromCharCode(0x2014)), false, "Expected zero U+2014 in UI");

      const apiRes = await fetch(`${ui.url}/api/summary`);
      assert.equal(apiRes.status, 200);
      const summary = await apiRes.json();
      assert.equal(summary.totals.sessions, 4);
      assert.equal(summary.loopSessions.length, 3);

      const healthRes = await fetch(`${ui.url}/healthz`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
    } finally {
      await ui.close();
    }
  });

  it("executes bin/agentlog.js directly for report --by day and --help", () => {
    const helpOut = execFileSync(process.execPath, [BIN_PATH, "--help"], { encoding: "utf8" });
    assert.match(helpOut, /agentlog v0\.1\.0/);

    const dayJson = execFileSync(
      process.execPath,
      [BIN_PATH, "report", "--db", dbPath, "--by", "day", "--json"],
      { encoding: "utf8" }
    );
    const dayReport = JSON.parse(dayJson);
    assert.equal(dayReport.by, "day");
    assert.equal(dayReport.totals.sessions, 4);
    assert.ok(dayReport.rows.length >= 1);
    assert.match(dayReport.rows[0].key, /^\d{4}-\d{2}-\d{2}$/);
  });
});
