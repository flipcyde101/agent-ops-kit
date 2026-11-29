import { readFileSync } from "node:fs";
import { AgentLogDb } from "./db.js";
import { formatSyncSummary, getDefaultSourcePaths, syncAllSources } from "./sync.js";
import { formatReportTable } from "./report.js";
import { startUiServer } from "./ui.js";
import { runOutcomes } from "./outcomes.js";

const pkgUrl = new URL("../package.json", import.meta.url);
const pkg = JSON.parse(readFileSync(pkgUrl, "utf8"));

export const VERSION = pkg.version;

export const HELP_TEXT = `agentlog v${VERSION}
Read-only local session, token, prompt-cache, and retry-loop ledger.

Usage:
  agentlog sync [options]
  agentlog report [options]
  agentlog ui [options]
  agentlog outcomes --receipts <file|dir> --scope <id> [options]
  agentlog --help | --version

Commands:
  sync      Incrementally parse Claude Code, Codex CLI, Antigravity, and kvdiff logs
  report    Print aggregated spend, token, cache hit %, and retry-loop metrics
  ui        Start read-only local HTTP dashboard bound to 127.0.0.1
  outcomes  Read-only job outcome counts from explicit sanitized receipts (no ledger, no default paths)

Sync Options:
  --claude-dir <dir>        Claude Code projects directory (default: ~/.claude/projects)
  --codex-dir <dir>         Codex CLI sessions directory (default: ~/.codex/sessions)
  --antigravity-dir <dir>   Antigravity brain directory (default: ~/.gemini/antigravity/brain)
  --kvdiff-db <file>        Optional kvdiff SQLite file (default: ~/.kvdiff/kvdiff.db)
  --include-defaults        Also scan default directories when custom source flags are set
  --json                    Emit machine-readable JSON output

Report Options:
  --days <n>                Lookback window in days, 0 for all time (default: 7)
  --by <dimension>          Group by: project | harness | model | day (default: project)
  --loops-only              Show only sessions flagged with retry loops
  --json                    Emit machine-readable JSON output

UI Options:
  --port <port>             Local TCP port on 127.0.0.1, 0 for ephemeral (default: 4322)
  --days <n>                Default lookback window in days (default: 30)

Outcomes Options:
  --receipts <file|dir>     Receipt .json/.jsonl file or directory (required, repeatable)
  --scope <id>              Only receipts with this scope are counted (required)
  --json                    Emit machine-readable JSON output

Global Options:
  --db <file>               SQLite ledger path (overrides AGENTLOG_DB, default: ~/.agentlog/agentlog.db)
  -h, --help                Show help
  -v, --version             Show version
`;

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  const booleanFlags = new Set([
    "help",
    "version",
    "json",
    "loops-only",
    "include-defaults",
  ]);
  const valueFlags = new Set([
    "db",
    "claude-dir",
    "codex-dir",
    "antigravity-dir",
    "kvdiff-db",
    "days",
    "by",
    "port",
    "receipts",
    "scope",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      flags.help = true;
      continue;
    }
    if (token === "-v" || token === "--version") {
      flags.version = true;
      continue;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-")) {
        throw new Error(`Unknown option: ${token}`);
      }
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf("=");
    const rawName = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

    if (booleanFlags.has(rawName)) {
      flags[rawName] = inlineVal !== undefined ? inlineVal !== "false" : true;
      continue;
    }
    if (valueFlags.has(rawName)) {
      let value;
      if (inlineVal !== undefined) {
        value = inlineVal;
      } else {
        if (i + 1 >= argv.length) {
          throw new Error(`Missing value for --${rawName}`);
        }
        value = argv[i + 1];
        i += 1;
      }
      if (rawName === "receipts") {
        (flags.receipts ??= []).push(value);
      } else {
        flags[rawName] = value;
      }
      continue;
    }

    throw new Error(`Unknown option: --${rawName}`);
  }

  return { command: positionals[0] || null, extraPositionals: positionals.slice(1), flags };
}

export async function runCli(argv, io = { stdout: console.log, stderr: console.error }) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    io.stderr(`Error: ${err.message}`);
    return 1;
  }

  const { command, flags } = parsed;

  if (flags.version) {
    io.stdout(VERSION);
    return 0;
  }

  if (flags.help || !command || command === "help") {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  if (command === "sync") {
    const anyExplicitSource =
      flags["claude-dir"] !== undefined ||
      flags["codex-dir"] !== undefined ||
      flags["antigravity-dir"] !== undefined ||
      flags["kvdiff-db"] !== undefined;

    const defaults = getDefaultSourcePaths();
    const useDefaults = !anyExplicitSource || Boolean(flags["include-defaults"]);

    const syncOpts = {
      claudeDir: flags["claude-dir"] ?? (useDefaults ? defaults.claudeDir : null),
      codexDir: flags["codex-dir"] ?? (useDefaults ? defaults.codexDir : null),
      antigravityDir: flags["antigravity-dir"] ?? (useDefaults ? defaults.antigravityDir : null),
      kvdiffDb: flags["kvdiff-db"] ?? (useDefaults ? defaults.kvdiffDb : null),
    };

    const db = new AgentLogDb(flags.db);
    try {
      const result = await syncAllSources(db, syncOpts);
      if (flags.json) {
        io.stdout(JSON.stringify(result, null, 2));
      } else {
        io.stdout(formatSyncSummary(result));
      }
      return 0;
    } catch (err) {
      io.stderr(`Sync failed: ${err.message}`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "report") {
    const days = flags.days !== undefined ? Number(flags.days) : 7;
    if (!Number.isFinite(days) || days < 0) {
      io.stderr(`Error: --days must be a non-negative number (received "${flags.days}")`);
      return 1;
    }
    const by = flags.by || "project";

    const db = new AgentLogDb(flags.db);
    try {
      const report = db.queryReport({
        days,
        by,
        loopsOnly: Boolean(flags["loops-only"]),
      });
      if (flags.json) {
        io.stdout(JSON.stringify(report, null, 2));
      } else {
        io.stdout(formatReportTable(report));
      }
      return 0;
    } catch (err) {
      io.stderr(`Error: ${err.message}`);
      return 1;
    } finally {
      db.close();
    }
  }

  if (command === "outcomes") {
    return runOutcomes(flags, io);
  }

  if (command === "ui") {
    const port = flags.port !== undefined ? Number(flags.port) : 4322;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      io.stderr(`Error: --port must be an integer between 0 and 65535 (received "${flags.port}")`);
      return 1;
    }
    const days = flags.days !== undefined ? Number(flags.days) : 30;
    if (!Number.isFinite(days) || days < 0) {
      io.stderr(`Error: --days must be a non-negative number (received "${flags.days}")`);
      return 1;
    }

    try {
      const handle = await startUiServer({ dbPath: flags.db, port, days });
      io.stdout(`agentlog dashboard listening on ${handle.url}`);
      const shutdown = async () => {
        await handle.close();
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
      return 0;
    } catch (err) {
      io.stderr(`Failed to start UI server: ${err.message}`);
      return 1;
    }
  }

  io.stderr(`Unknown command: "${command}". Run "agentlog --help" for usage.`);
  return 1;
}
