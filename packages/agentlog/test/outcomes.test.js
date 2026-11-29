import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../src/cli.js";
import { buildOutcomesReport, validateReceipt } from "../src/outcomes.js";

const S = "agentlog.outcome.v1";
const recv = (job_id, worker, cohort, extra = {}) => ({ schema: S, kind: "job_received", scope: "s1", job_id, worker, cohort, ...extra });
const att = (job_id, attempt_id, extra = {}) => ({ schema: S, kind: "job_attempt", scope: "s1", job_id, attempt_id, attempt: 1, ...extra });
const xfer = (worker, rule_id, case_id, extra = {}) => ({ schema: S, kind: "transfer_result", scope: "s1", worker, rule_id, case_id, eligible: true, ...extra });

const wrap = (raws) => raws.map((raw, i) => ({ source: "synthetic.json", index: i + 1, raw }));

function fixture() {
  return [
    recv("j1", "w1", "c1"),
    recv("j1", "w1", "c1"), // duplicate receipt
    recv("j2", "w1", "c1"),
    recv("j3", "w2", "c2"),
    recv("j4", "w2", "c2"),
    att("j1", "a1", { returned: true, usable: true, accepted: true, accepted_by: "rev1", rework: false, review_seconds: 60, provider_tokens: 0, dollars: 0.5 }),
    att("j1", "a1", { returned: true, usable: true, accepted: true, accepted_by: "rev1", rework: false, review_seconds: 60, provider_tokens: 0, dollars: 0.5 }), // duplicate attempt
    att("j2", "a2", { returned: true, usable: false, rework: true, review_seconds: 30 }),
    att("j3", "a3", { returned: true, usable: true, accepted: true, accepted_by: "w2" }), // self acceptance
    att("j4", "a4", { returned: true }),
    att("j4", "a4", { returned: false }), // contradictory
    att("j9", "a9", { returned: true }), // unmatched
  ];
}

describe("outcomes report", () => {
  const report = buildOutcomesReport(wrap(fixture()), { scope: "s1" });

  it("counts unique jobs once and keeps contradictions and unmatched attempts visible", () => {
    assert.equal(report.overall.jobs_received, 4);
    assert.equal(report.overall.contradictory_jobs, 1);
    assert.deepEqual(report.contradictions, [{ job_id: "j4", reasons: ["attempt_conflict:a4"] }]);
    assert.deepEqual(report.unmatched_attempts, [{ job_id: "j9", attempt_id: "a9" }]);
    assert.equal(report.overall.returned.yes, 3);
    assert.equal(report.overall.returned.unknown, 1);
  });

  it("does not count self acceptance as independent", () => {
    assert.equal(report.acceptance_not_independent_jobs, 1);
    assert.equal(report.overall.accepted.yes, 1);
    assert.equal(report.overall.accepted.unknown, 3);
    assert.equal(report.overall.accepted.no, 0);
  });

  it("splits comparable cohorts with per field coverage", () => {
    const c1 = report.cohorts.c1;
    assert.equal(c1.jobs_received, 2);
    assert.equal(c1.usable.yes, 1);
    assert.equal(c1.usable.no, 1);
    assert.equal(c1.rework.yes, 1);
    assert.equal(c1.rework.no, 1);
    assert.equal(c1.review_seconds.total, 90);
    assert.equal(c1.review_seconds.coverage, 1);
    assert.equal(c1.provider_tokens.observed_jobs, 1);
    assert.equal(c1.provider_tokens.total, 0); // observed zero stays distinct from missing
    assert.equal(c1.provider_tokens.missing_jobs, 1);
    assert.equal(c1.provider_tokens.coverage, 0.5);
    assert.equal(c1.dollars.total, 0.5);
    assert.equal(c1.elapsed_seconds.total, null);
    assert.equal(c1.elapsed_seconds.coverage, 0);
    assert.equal(c1.operator_seconds.missing_jobs, 2);
    assert.equal(report.cohorts.c2.contradictory_jobs, 1);
    assert.equal(report.cohorts.c2.review_seconds.total, null);
  });

  it("rejects unsanitized, malformed, and out of scope receipts without echoing values", () => {
    const r = buildOutcomesReport(
      wrap([
        recv("j1", "w1", "c1"),
        { ...recv("j2", "w1", "c1"), prompt: "secret text" },
        recv("bad id!", "w1", "c1"),
        { ...recv("j3", "w1", "c1"), scope: "other" },
        att("j1", "a1", { review_seconds: -1 }),
      ]),
      { scope: "s1" },
    );
    assert.equal(r.overall.jobs_received, 1);
    assert.equal(r.out_of_scope_receipts, 1);
    assert.equal(r.invalid_receipts.length, 3);
    assert.ok(r.invalid_receipts[0].reason.includes("unsanitized fields: prompt"));
    assert.ok(!JSON.stringify(r).includes("secret text"));
    assert.ok(validateReceipt({ schema: "x" }).error);
  });
});

describe("transfer result (X3)", () => {
  const raws = [
    ...fixture(),
    xfer("w1", "r1", "k1", { observed: true, correct: true, next_attempt_id: "a1" }),
    xfer("w1", "r1", "k1", { observed: true, correct: true, next_attempt_id: "a1" }), // exact duplicate
    xfer("w1", "r1", "k2", { observed: true, correct: true, next_attempt_id: "a1" }), // same next attempt, no double credit
    xfer("w1", "r2", "k3", { observed: true, correct: true }), // no binding
    xfer("w1", "r2", "k4", {}), // observation unknown
    xfer("w1", "r2", "k5", { eligible: false }),
    xfer("w2", "r1", "k1", { observed: true, correct: true, next_attempt_id: "a2" }), // a2 belongs to w1
  ];
  const report = buildOutcomesReport(wrap(raws), { scope: "s1" });
  const w1 = report.transfer.workers.find((w) => w.worker === "w1");
  const w2 = report.transfer.workers.find((w) => w.worker === "w2");

  it("keeps eligible, observed, and correct denominators with no double credit", () => {
    assert.equal(w1.eligible, 4);
    assert.equal(w1.observed, 3);
    assert.equal(w1.correct_credited, 1);
    assert.equal(w1.duplicate_binding, 1);
    assert.equal(w1.correct_unproven, 1);
    assert.equal(w1.observed_unknown, 1);
    assert.equal(w1.ineligible, 1);
    assert.equal(w1.observed_rate, 0.75);
    assert.equal(w1.correct_rate, 1 / 3);
  });

  it("preserves rule, exact case, and next attempt binding or lack of proof", () => {
    assert.deepEqual(
      w1.rows.map((r) => [r.rule_id, r.case_id, r.next_attempt_id, r.status]),
      [
        ["r1", "k1", "a1", "credited"],
        ["r1", "k2", "a1", "duplicate_binding_no_credit"],
        ["r2", "k3", null, "unproven_no_next_attempt_binding"],
        ["r2", "k4", null, "observation_unknown"],
        ["r2", "k5", null, "ineligible"],
      ],
    );
    assert.equal(w2.rows[0].status, "unproven_next_attempt_other_worker");
    assert.equal(w2.correct_credited, 0);
  });

  it("withholds credit when the bound attempt is contradictory", () => {
    const cases = {
      returned_conflict: [att("jx", "ax", { returned: true }), att("jx", "ax", { returned: false })],
      worker_conflict: [att("jx", "ax", { worker: "w1" }), att("jx", "ax", { worker: "w2" })],
    };
    for (const [name, attempts] of Object.entries(cases)) {
      const r = buildOutcomesReport(
        wrap([
          recv("jx", "w1", "c1"),
          ...attempts,
          xfer("w1", "r1", "k1", { observed: true, correct: true, next_attempt_id: "ax" }),
        ]),
        { scope: "s1" },
      );
      assert.deepEqual(r.contradictions, [{ job_id: "jx", reasons: ["attempt_conflict:ax"] }], name);
      const w = r.transfer.workers[0];
      assert.equal(w.correct_credited, 0, name);
      assert.equal(w.correct_unproven, 1, name);
      assert.equal(w.eligible, 1, name);
      assert.equal(w.observed, 1, name);
      assert.equal(w.rows[0].status, "unproven_next_attempt_contradictory", name);
      assert.equal(w.rows[0].next_attempt_id, "ax", name);
    }
  });

  it("withholds credit when another attempt on the same job conflicts", () => {
    const r = buildOutcomesReport(
      wrap([
        recv("jx", "w1", "c1"),
        att("jx", "ax", { returned: true }),
        att("jx", "ay", { returned: true }),
        xfer("w1", "r1", "k1", { observed: true, correct: true, next_attempt_id: "ax" }),
      ]),
      { scope: "s1" },
    );
    assert.equal(r.transfer.workers[0].correct_credited, 0);
    assert.equal(r.transfer.workers[0].rows[0].status, "unproven_next_attempt_contradictory");
  });

  it("marks correct without observation as contradictory", () => {
    const r = buildOutcomesReport(wrap([...fixture(), xfer("w1", "r1", "k1", { correct: true })]), { scope: "s1" });
    assert.equal(r.transfer.workers[0].contradictory, 1);
    assert.equal(r.transfer.workers[0].correct_credited, 0);
  });
});

describe("outcomes CLI", () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "agentlog-outcomes-"));
    mkdirSync(join(dir, "receipts"));
    writeFileSync(join(dir, "receipts", "a.jsonl"), fixture().map((r) => JSON.stringify(r)).join("\n") + "\nnot json\n");
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const capture = () => {
    const out = [];
    const err = [];
    return { io: { stdout: (m) => out.push(String(m)), stderr: (m) => err.push(String(m)) }, out, err };
  };

  it("requires explicit receipts, scope, and rejects --db", async () => {
    let c = capture();
    assert.equal(await runCli(["outcomes", "--scope", "s1"], c.io), 1);
    c = capture();
    assert.equal(await runCli(["outcomes", "--receipts", join(dir, "receipts")], c.io), 1);
    c = capture();
    assert.equal(await runCli(["outcomes", "--receipts", join(dir, "receipts"), "--scope", "s1", "--db", join(dir, "x.db")], c.io), 1);
    assert.deepEqual(readdirSync(dir).sort(), ["receipts"]);
  });

  it("emits JSON and text without writing anything", async () => {
    const before = readdirSync(join(dir, "receipts"));
    let c = capture();
    assert.equal(await runCli(["outcomes", "--receipts", join(dir, "receipts"), "--scope", "s1", "--json"], c.io), 0);
    const parsed = JSON.parse(c.out.join("\n"));
    assert.equal(parsed.read_only, true);
    assert.equal(parsed.overall.jobs_received, 4);
    assert.equal(parsed.invalid_receipts.length, 1);
    c = capture();
    assert.equal(await runCli(["outcomes", "--receipts", join(dir, "receipts"), "--scope", "s1"], c.io), 0);
    assert.match(c.out.join("\n"), /unique jobs received: 4/);
    assert.deepEqual(readdirSync(join(dir, "receipts")), before);
    assert.deepEqual(readdirSync(dir).sort(), ["receipts"]);
  });

  it("keeps existing commands and help compatible", async () => {
    const c = capture();
    assert.equal(await runCli(["--help"], c.io), 0);
    assert.match(c.out.join("\n"), /agentlog sync/);
    assert.match(c.out.join("\n"), /outcomes/);
  });
});
