# agentlog

Read-only local session, token, prompt-cache, and retry-loop ledger across Claude Code, Codex CLI, and Antigravity.

Built for Node.js 24+ ESM with zero runtime dependencies (`node:sqlite`, `node:fs`, `node:http`, `node:test`).

## Features

- **Incremental JSONL sync**: Streams session transcripts from Claude Code (`~/.claude/projects/**/*.jsonl`), Codex CLI (`~/.codex/sessions/**/*.jsonl`), and Antigravity (`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`), tracking file `mtime` and byte size so repeat syncs skip unchanged files.
- **Optional `kvdiff` import**: Imports prompt-cache hit rates and wasted USD from `~/.kvdiff/kvdiff.db` in read-only mode when present, skipping cleanly if absent or using a different schema.
- **Project normalization**: Maps workspace paths under `<projects>\<name>` directly to `<name>`, with clean fallbacks for other repositories.
- **Retry-loop detection**: Flags sessions with `>= 3` consecutive tool/step errors or `>= 3` identical failing tool calls.
- **Aggregated CLI reports & local UI**: Group token usage, cache hit percentage, estimated USD spend, and retry loops by `project`, `harness`, `model`, or `day`, or inspect them in a zero-CDN `127.0.0.1` dark HTML dashboard.

## Requirements

- Node.js `>= 24.0.0` (uses built-in `node:sqlite`)
- Note for Windows PowerShell users: use `npm.cmd` instead of `npm` when PowerShell execution policy blocks `npm.ps1`.

## Usage

```bash
# Sync local session logs into ~/.agentlog/agentlog.db
node ./bin/agentlog.js sync

# Sync custom directories and emit JSON summary
node ./bin/agentlog.js sync \
  --claude-dir ~/.claude/projects \
  --codex-dir ~/.codex/sessions \
  --antigravity-dir ~/.gemini/antigravity/brain \
  --kvdiff-db ~/.kvdiff/kvdiff.db \
  --json

# Print 7-day spend and cache report grouped by project (default)
node ./bin/agentlog.js report --days 7 --by project

# Group by harness, model, or day, or filter to retry-loop sessions
node ./bin/agentlog.js report --by harness
node ./bin/agentlog.js report --by model --loops-only --json

# Launch read-only dark HTML dashboard on http://127.0.0.1:4322
node ./bin/agentlog.js ui --port 4322
```

## Outcomes mode (read-only)

```bash
node ./bin/agentlog.js outcomes --receipts ./receipts --scope factory-2026-11 [--receipts more.jsonl] [--json]
```

`outcomes` reads only the files or directories named by `--receipts` (non-recursive `.json` or `.jsonl`), counts only receipts whose `scope` equals `--scope`, and writes nothing. It never opens the ledger database, never reads `~/.agentlog`, `~/.claude`, `~/.codex` or other default paths, and rejects `--db`. Exit code is 1 when `--receipts` or `--scope` is missing or no receipt file is readable.

Every receipt carries `"schema": "agentlog.outcome.v1"`, a `kind`, and a `scope`. Ids match `[A-Za-z0-9._:-]{1,120}`. Any key outside the allowlist rejects the receipt (the report names the key, never its value), so free text, prompts, paths and emails cannot ride along. Missing or `null` means unobserved; `0` is an observed zero.

```jsonc
{ "schema": "agentlog.outcome.v1", "kind": "job_received", "scope": "s", "job_id": "j1", "worker": "w1", "cohort": "c1" }
{ "schema": "agentlog.outcome.v1", "kind": "job_attempt", "scope": "s", "job_id": "j1", "attempt_id": "a1", "attempt": 1,
  "returned": true, "usable": true, "accepted": true, "accepted_by": "reviewer1", "rework": false, "review_seconds": 60,
  "provider_tokens": 1200, "reset": false, "dollars": 0.5, "elapsed_seconds": 300, "operator_seconds": 20 }
{ "schema": "agentlog.outcome.v1", "kind": "transfer_result", "scope": "s", "worker": "w1", "rule_id": "r1", "case_id": "k1",
  "eligible": true, "observed": true, "correct": true, "next_attempt_id": "a1" }
```

Rules:

- Unique jobs are `job_received` ids. Exact duplicate receipts and attempts collapse and never inflate counts.
- An attempt with no `job_received` is unmatched: listed, not counted. Two different records for one `attempt_id`, conflicting worker or cohort, ambiguous attempt order (several attempts need distinct integer `attempt`), or `usable` or `accepted` after a failed return make the job contradictory: its outcome fields are unknown and it is listed.
- Job outcome comes from the latest attempt; `rework` and `reset` are true if any attempt says so. Numeric fields sum across attempts only when every attempt observed them; otherwise the job is `partial` and excluded from the total.
- `accepted` counts only when `accepted_by` is present and differs from the worker; otherwise it is unknown and counted under `acceptance_not_independent_jobs`.
- Each cohort (`cohort`, default `unspecified`) reports yes/no/unknown plus coverage for returned, usable, accepted, rework, reset, and observed/partial/missing jobs plus coverage for `review_seconds`, `provider_tokens`, `dollars`, `elapsed_seconds`, `operator_seconds`. A cohort total of `null` means unobserved, not zero. Compare rates only within a cohort.
- Review Finding Merge transfer (extension X3, optional): per worker, `eligible` counts eligible cases, `observed` counts observed ones, and credit goes only to `correct: true` results bound by `next_attempt_id` to exactly one attempt of the same worker. No binding, an unmatched, foreign or ambiguous attempt, an attempt with conflicting records, an attempt on a contradictory job (`unproven_next_attempt_contradictory`), or `correct` without `observed` earns no credit (`unproven` or `contradictory`), and one next attempt credits at most one case, so repeats are `duplicate_binding_no_credit`. Rows keep `rule_id`, `case_id`, binding and status.

## Configuration

- `--db <path>` or `AGENTLOG_DB=<path>`: Override the ledger SQLite file location (defaults to `~/.agentlog/agentlog.db`).

## Testing

```bash
node --test
```

## License

MIT
