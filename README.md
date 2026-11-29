# agent-ops-kit

Local CLI tools for people running coding agents: usage logs, context packs, skill sync, handoffs, eval cases and grader controls. 19 tools behind one command; everything runs locally on Node 24 (plus Python 3 for prefixtrials).

```bash
git clone https://github.com/flipcyde101/agent-ops-kit.git
cd agent-ops-kit
npm install
node bin/agent-ops-kit.mjs --list
```

Run any tool as `node bin/agent-ops-kit.mjs <tool> [args]`, or `npm link` once to get a global `agent-ops-kit` command. Each tool also supports `--help`.

## Tools

| Tool | What it does | Try it |
|---|---|---|
| **agentlog** | Read-only local session, token, prompt-cache, and retry-loop ledger for Claude Code, Codex CLI, and Antigravity | `agent-ops-kit agentlog --help` |
| **toolparity** | Check which model and reasoning effort arguments a host schema accepts | `agent-ops-kit toolparity --input packages/toolparity/fixtures/demo.json` |
| **ctx-pack** | Deterministic, prompt-cache-friendly repo context and diff packer for Codex, Claude, and Gemini | `agent-ops-kit ctx-pack --help` |
| **handoff-sync** | Local-only Gemini-to-Codex handoff manifest packager, SHA-256 verifier, and copy-ready prompt generator | `agent-ops-kit handoff-sync --help` |
| **skillsync** | Audit, diff, and sync local AI agent skill directories across Codex, Gemini, and Claude | `agent-ops-kit skillsync --help` |
| **tool-menu-audit** | Measure UTF-8 schema bytes and separate used from unobserved definitions by server | `agent-ops-kit tool-menu-audit --input packages/tool-menu-audit/examples/tool-menu-audit.json --json` |
| **skill-trigger-tests** | Compare actual activation to expected selection and report misses, false activation and collisions | `agent-ops-kit skill-trigger-tests --input packages/skill-trigger-tests/examples/skill-trigger-tests.json --json` |
| **host-readback** | Summarize explicitly observed MCP and CLI outcomes by client and fixture | `agent-ops-kit host-readback --input packages/host-readback/examples/host-readback-skillsync.json --json` |
| **failed-approach-index** | Find applicable failed approaches with exact evidence and identify changed assumptions | `agent-ops-kit failed-approach-index --input packages/failed-approach-index/examples/failed-approach-index.json --json` |
| **decision-queue** | Rank unresolved decisions by tasks they directly unblock, with ties stable and other blockers visible | `agent-ops-kit decision-queue --input packages/decision-queue/examples/decision-queue.json --json` |
| **runway-fit** | Return estimated fit, shortfall or unknown by route using the earliest supported risk window | `agent-ops-kit runway-fit --input packages/runway-fit/examples/runway-fit.json --json` |
| **edit-collision-check** | Find pairwise intersections within one repository, including shared declared resources and ancestor paths | `agent-ops-kit edit-collision-check --input packages/edit-collision-check/examples/edit-collision-check.json --json` |
| **task-resource-receipt** | Summarize observed process-tree memory and scratch estimates by phase and timestamp, labeling missing measurements | `agent-ops-kit task-resource-receipt --input packages/task-resource-receipt/examples/task-resource-receipt.json --json` |
| **eval-case-pack** | Package pinned evaluation inputs and export public-format fields separately from grader metadata | `agent-ops-kit eval-case-pack packages/eval-case-pack/examples/eval-case-pack.json` |
| **grader-negative-control** | Check that the same grader rejects broken and shortcut controls and accepts the reference | `agent-ops-kit grader-negative-control packages/grader-negative-control/examples/grader-negative-control.json` |
| **rubric-agreement-check** | Compare ratings by criterion and preserve missing scores separately from zero | `agent-ops-kit rubric-agreement-check packages/rubric-agreement-check/examples/rubric-agreement-check.json` |
| **eval-failure-attribution** | Attribute captured case outcomes to harness, assertion, timeout, skip, or verified completion | `agent-ops-kit eval-failure-attribution packages/eval-failure-attribution/examples/eval-failure-attribution.json` |
| **prefixtrials** | Plan controlled A/A and A/B trials on tool ordering or compare explicitly supplied cache-read observations (Python 3) | `agent-ops-kit prefixtrials --input packages/prefixtrials/fixtures/demo.json` |
| **kvdiff-ledger** | Local telemetry ledger unifying kvdiff prompt-cache logs and CydeWorks v2 receipts with 90-day API credit pace alerts | `agent-ops-kit kvdiff-ledger --help` |

Every command in the "Try it" column was run from the repository root before publishing. Fixture-based tools read a JSON file and usually exit `0` pass, `1` fail, `2` unknown or inconclusive, and `3` or higher for invalid input or internal errors, so they drop into CI.

## Related tools

These have their own repositories:

- [commitbench](https://github.com/flipcyde101/commitbench): Turn your own private git history into a leak-proof SWE-bench to A/B test coding agents, models, and AGENTS.md prompts (zero deps)
- [swarmprof](https://github.com/flipcyde101/swarmprof): Zero-dependency local Perfetto-style concurrency flamegraph, OTLP receiver, and token-waste autopsy CLI for multi-agent coding swarms
- [kvdiff](https://github.com/flipcyde101/kvdiff): Zero-code local proxy that pinpoints the exact UTF-8 byte breaking your LLM prompt cache (Anthropic, OpenAI, Gemini/Antigravity, llama.cpp/vLLM) and optionally auto-heals prefixes live
- [provider-usage-mcp](https://github.com/flipcyde101/provider-usage-mcp): MCP server and local web monitor for AI provider quotas, usage and reset forecasts
- [local-ai-monitor](https://github.com/flipcyde101/local-ai-monitor): Lightweight always-on-top CPU/GPU/VRAM/Ollama monitor and task killer for running local AI on Windows

## Layout and tests

Each tool lives in `packages/<tool>` with its own README and tests. `npm test` runs all of them (169 tests). CI runs the build and tests on Ubuntu and Windows.

The tools were developed in separate repositories, which keep their full history. `SOURCES.json` lists the exact commit each package was imported from.

## License

MIT
