import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeProjectName, extractProjectFromText } from "../src/project.js";
import { lookupModelPricing, computeCostAndCache } from "../src/pricing.js";
import { createLoopDetector } from "../src/loops.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");

describe("project normalization", () => {
  it("maps paths under D:\\Codex\\Projects\\<name> to <name>", () => {
    assert.equal(normalizeProjectName("D:\\Codex\\Projects\\foo"), "foo");
    assert.equal(normalizeProjectName("D:\\Codex\\Projects\\foo\\src\\cli.js"), "foo");
    assert.equal(normalizeProjectName("d:/codex/projects/agentlog/test"), "agentlog");
    assert.equal(normalizeProjectName("/mnt/d/Codex/Projects/kvdiff/src"), "kvdiff");
    assert.equal(normalizeProjectName("D--Codex-Projects-repodoctor"), "repodoctor");
  });

  it("extracts project name from inline text and falls back cleanly for non-Codex paths", () => {
    assert.equal(
      extractProjectFromText("Inspect file D:\\Codex\\Projects\\alpha-svc\\package.json please"),
      "alpha-svc"
    );
    assert.equal(normalizeProjectName("C:\\Users\\alice\\repos\\my-web-app"), "my-web-app");
    assert.equal(normalizeProjectName("/home/dev/work/backend-api/"), "backend-api");
    assert.equal(normalizeProjectName("", "fallback-proj"), "fallback-proj");
  });
});

describe("model pricing and cache hit calculation", () => {
  it("resolves Claude, Codex/OpenAI, Gemini, and local $0 model pricing", () => {
    const opus = lookupModelPricing("claude-opus-5-5");
    assert.equal(opus.inputPer1M, 15);
    assert.equal(opus.cacheReadPer1M, 1.5);

    const sonnet = lookupModelPricing("claude-sonnet-4-20250514");
    assert.equal(sonnet.inputPer1M, 3);

    const codexMini = lookupModelPricing("gpt-5.1-codex-mini");
    assert.equal(codexMini.inputPer1M, 0.4);

    const codex = lookupModelPricing("gpt-5-codex");
    assert.equal(codex.inputPer1M, 2.0);

    const gemini = lookupModelPricing("gemini-4-carbon-high");
    assert.equal(gemini.inputPer1M, 1.25);

    const localModel = lookupModelPricing("local/claude-sonnet-4");
    assert.equal(localModel.inputPer1M, 0);
    assert.equal(localModel.outputPer1M, 0);
  });

  it("computes prompt cache hit % and USD cost accurately", () => {
    const res = computeCostAndCache({
      model: "claude-sonnet-4",
      harness: "claude",
      inputTokens: 1_000,
      cacheWriteTokens: 1_000,
      cacheReadTokens: 8_000,
      outputTokens: 500,
    });
    assert.equal(res.totalPromptTokens, 10_000);
    assert.equal(res.cacheHitPct, 80);
    // (1000*3 + 8000*0.3 + 1000*3.75 + 500*15) / 1_000_000 = 16650 / 1_000_000 = 0.01665
    assert.ok(Math.abs(res.costUsd - 0.01665) < 1e-9);
  });
});

describe("retry-loop detector", () => {
  it("does not flag fewer than 3 errors or non-identical interrupted streaks", () => {
    const det = createLoopDetector(3);
    det.recordOutcome({ toolName: "Bash", args: { cmd: "cmd-1" }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "Bash", args: { cmd: "cmd-2" }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "Bash", args: { cmd: "cmd-3" }, isError: false, countCall: true });
    det.recordOutcome({ toolName: "Bash", args: { cmd: "cmd-4" }, isError: true, countCall: true });

    const out = det.finish();
    assert.equal(out.hasLoop, false);
    assert.equal(out.loopCount, 0);
    assert.equal(out.errorCount, 3);
  });

  it("flags >= 3 consecutive errors across distinct tool calls", () => {
    const det = createLoopDetector(3);
    det.recordOutcome({ toolName: "read_file", args: { p: "a" }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "edit_file", args: { p: "b" }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "run_command", args: { c: "c" }, isError: true, countCall: true });

    const out = det.finish();
    assert.equal(out.hasLoop, true);
    assert.equal(out.loopCount, 1);
    assert.match(out.loopReason, /3\+ consecutive errors/);
  });

  it("flags >= 3 identical failing tool calls even when interleaved with successes", () => {
    const det = createLoopDetector(3);
    det.recordOutcome({ toolName: "edit_file", args: { b: 2, a: 1 }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "read_file", args: { path: "ok" }, isError: false, countCall: true });
    det.recordOutcome({ toolName: "edit_file", args: { a: 1, b: 2 }, isError: true, countCall: true });
    det.recordOutcome({ toolName: "read_file", args: { path: "ok2" }, isError: false, countCall: true });
    det.recordOutcome({ toolName: "edit_file", args: { a: 1, b: 2 }, isError: true, countCall: true });

    const out = det.finish();
    assert.equal(out.hasLoop, true);
    assert.equal(out.loopCount, 1);
    assert.match(out.loopReason, /3\+ identical failing calls \(edit_file\)/);
  });
});

describe("repository hygiene", () => {
  it("contains zero U+2014 em dashes across all code, comments, tests, and docs", () => {
    const emDash = String.fromCharCode(0x2014);
    const ignoredDirs = new Set([".git", "node_modules"]);
    const checkedFiles = [];

    const walk = (dir) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (ignoredDirs.has(ent.name)) continue;
        const full = join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
        } else if (ent.isFile()) {
          checkedFiles.push(full);
          const content = readFileSync(full, "utf8");
          assert.equal(
            content.includes(emDash),
            false,
            `Found forbidden U+2014 em dash in ${full}`
          );
        }
      }
    };

    walk(PROJECT_ROOT);
    assert.ok(checkedFiles.length >= 10, "Expected to check all project source files");
  });
});
