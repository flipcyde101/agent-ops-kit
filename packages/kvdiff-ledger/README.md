# kvdiff-ledger

Dependency-free Node.js CLI that combines normalized cache-event rows and flat v2 cost rows into a unified efficiency and 90-day API credit pace report.

## Features

- Safe-integer micros accounting (`1 USD = 1,000,000 micros`) with zero floating-point drift.
- Prompt-cache hit rate breakdown by tool (`codex`, `claude-code`, `gemini-cli`) and top cache-break causes.
- 90-day API credit pace alerts (`ON_PACE`, `WATCH`, `ALERT`) with no hard spending cap.
- Outputs plain text, deterministic JSON, or a standalone dark-theme static HTML report.

## Input Contract

- Cache input is JSON or JSONL with `tool`, `cacheHit` (true, false, or unknown), and optional `savedTokens` and `breakReason`.
- Spend input uses flat rows with `formatVersion: 2`, `schemaVersion: 1`, `costMicros`, and optional `provider` and stable `runId`. A missing cost is unknown. Repeated run IDs are flagged. Without run IDs, callers must deduplicate.
- The native kvdiff SQLite database and nested CydeWorks run receipt exports require an explicit adapter. Select files covering the intended credit window. This tool does not look up billing or assign records to a credit window.
- Rejected rows are visible in all reports. Spend values may be unavailable, and pace is withheld when receipt input is incomplete. The cache hit rate uses measured outcomes only. Saved-token totals show how many events lacked a measurement.

## Quick Start (`<projects>\kvdiff-ledger`)

```powershell
cd <projects>\kvdiff-ledger
npm test

node .\bin\kvdiff-ledger.js `
  --kvdiff <projects>\my-fixtures\cache-events.jsonl `
  --receipts <projects>\my-fixtures\flat-costs.json `
  --credit-micros 100000000 `
  --term-days 90 `
  --days-elapsed 15 `
  --format html `
  --out .\ledger-report.html
```
