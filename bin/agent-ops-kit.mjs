#!/usr/bin/env node
// Single entry point: `agent-ops-kit <tool> [args...]` runs the matching package's own CLI.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// entry: path inside packages/<tool>; sub: the tool's CLI expects its own name as the first argument;
// python: run with Python 3 instead of Node; build: run "npm run build" first.
const tools = {
  "agentlog": {"entry":"bin/agentlog.js","about":"Read-only local session, token, prompt-cache, and retry-loop ledger for Claude Code, Codex CLI, and Antigravity"},
  "toolparity": {"entry":"bin/toolparity.js","about":"Check which model and reasoning effort arguments a host schema accepts"},
  "ctx-pack": {"entry":"bin/ctx-pack.js","about":"Deterministic, prompt-cache-friendly repo context and diff packer for Codex, Claude, and Gemini"},
  "handoff-sync": {"entry":"bin/handoff-sync.js","about":"Local-only Gemini-to-Codex handoff manifest packager, SHA-256 verifier, and copy-ready prompt generator"},
  "skillsync": {"entry":"bin/skillsync.js","about":"Audit, diff, and sync local AI agent skill directories across Codex, Gemini, and Claude"},
  "tool-menu-audit": {"entry":"cli.mjs","sub":true,"about":"Measure UTF-8 schema bytes and separate used from unobserved definitions by server"},
  "skill-trigger-tests": {"entry":"cli.mjs","sub":true,"about":"Compare actual activation to expected selection and report misses, false activation and collisions"},
  "host-readback": {"entry":"cli.mjs","sub":true,"about":"Summarize explicitly observed MCP and CLI outcomes by client and fixture"},
  "failed-approach-index": {"entry":"cli.mjs","sub":true,"about":"Find applicable failed approaches with exact evidence and identify changed assumptions"},
  "decision-queue": {"entry":"cli.mjs","sub":true,"about":"Rank unresolved decisions by tasks they directly unblock, with ties stable and other blockers visible"},
  "runway-fit": {"entry":"cli.mjs","sub":true,"about":"Return estimated fit, shortfall or unknown by route using the earliest supported risk window"},
  "edit-collision-check": {"entry":"cli.mjs","sub":true,"about":"Find pairwise intersections within one repository, including shared declared resources and ancestor paths"},
  "task-resource-receipt": {"entry":"cli.mjs","sub":true,"about":"Summarize observed process-tree memory and scratch estimates by phase and timestamp, labeling missing measurements"},
  "eval-case-pack": {"entry":"cli.mjs","sub":true,"about":"Package pinned evaluation inputs and export public-format fields separately from grader metadata"},
  "grader-negative-control": {"entry":"cli.mjs","sub":true,"about":"Check that the same grader rejects broken and shortcut controls and accepts the reference"},
  "rubric-agreement-check": {"entry":"cli.mjs","sub":true,"about":"Compare ratings by criterion and preserve missing scores separately from zero"},
  "eval-failure-attribution": {"entry":"cli.mjs","sub":true,"about":"Attribute captured case outcomes to harness, assertion, timeout, skip, or verified completion"},
  "prefixtrials": {"entry":"prefixtrials.py","python":true,"about":"Plan controlled A/A and A/B trials on tool ordering or compare explicitly supplied cache-read observations"},
  "kvdiff-ledger": {"entry":"bin/kvdiff-ledger.js","about":"Local telemetry ledger unifying kvdiff prompt-cache logs and CydeWorks v2 receipts with 90-day API credit pace alerts"},
};

function usage() {
  const width = Math.max(...Object.keys(tools).map((name) => name.length));
  console.log('Usage: agent-ops-kit <tool> [args...]\n       agent-ops-kit <tool> --help\n\nTools:');
  for (const [name, tool] of Object.entries(tools)) console.log(`  ${name.padEnd(width)}  ${tool.about}`);
}

const [name, ...args] = process.argv.slice(2);
if (!name || name === '--help' || name === '-h' || name === '--list') {
  usage();
  process.exit(name ? 0 : 1);
}

const tool = tools[name];
if (!tool) {
  console.error(`Unknown tool: ${name}\n`);
  usage();
  process.exit(1);
}

const packageDir = join(root, 'packages', name);
const entry = join(packageDir, tool.entry);
if (!existsSync(entry)) {
  console.error(tool.build
    ? `${name} is not built yet. Run "npm run build" in ${root} first.`
    : `Missing entry point: ${entry}`);
  process.exit(1);
}

const command = tool.python ? (process.platform === 'win32' ? 'python' : 'python3') : process.execPath;
// A bare --help goes to the CLI without the tool name, because those CLIs print usage only at the top level.
const helpOnly = args.length === 1 && (args[0] === '--help' || args[0] === '-h');
const result = spawnSync(command, [entry, ...(tool.sub && !helpOnly ? [name] : []), ...args], {
  cwd: process.cwd(),
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
