import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

// Read-only outcomes mode. Reads only the explicitly named receipt files or
// directories. Never opens the AgentLog database, never reads default home
// paths, never writes anything.

export const OUTCOME_SCHEMA = "agentlog.outcome.v1";

const ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

const BOOL_FIELDS = ["returned", "usable", "accepted", "rework", "reset"];
const NUM_FIELDS = ["review_seconds", "provider_tokens", "dollars", "elapsed_seconds", "operator_seconds"];
const ID_FIELDS = ["scope", "job_id", "attempt_id", "worker", "cohort", "accepted_by", "rule_id", "case_id", "next_attempt_id"];

const ALLOWED_KEYS = {
  job_received: ["schema", "kind", "scope", "job_id", "worker", "cohort"],
  job_attempt: [
    "schema", "kind", "scope", "job_id", "attempt_id", "attempt", "worker",
    "returned", "usable", "accepted", "accepted_by", "rework",
    "review_seconds", "provider_tokens", "reset", "dollars", "elapsed_seconds", "operator_seconds",
  ],
  transfer_result: [
    "schema", "kind", "scope", "worker", "rule_id", "case_id",
    "eligible", "observed", "correct", "next_attempt_id",
  ],
};

const REQUIRED_KEYS = {
  job_received: ["job_id"],
  job_attempt: ["job_id", "attempt_id"],
  transfer_result: ["worker", "rule_id", "case_id", "eligible"],
};

const isMissing = (v) => v === undefined || v === null;

/** Validate and normalize one receipt. Returns { rec } or { error } (never echoes values). */
export function validateReceipt(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { error: "not an object" };
  if (raw.schema !== OUTCOME_SCHEMA) return { error: "schema mismatch" };
  const allowed = ALLOWED_KEYS[raw.kind];
  if (!allowed) return { error: "unknown kind" };
  const extra = Object.keys(raw).filter((k) => !allowed.includes(k));
  if (extra.length > 0) return { error: `unsanitized fields: ${extra.sort().join(",")}` };
  if (typeof raw.scope !== "string" || !ID_RE.test(raw.scope)) return { error: "scope missing or invalid" };

  const rec = { kind: raw.kind, scope: raw.scope };
  for (const key of allowed) {
    if (key === "schema" || key === "kind" || key === "scope") continue;
    const v = raw[key];
    if (isMissing(v)) continue;
    if (ID_FIELDS.includes(key)) {
      if (typeof v !== "string" || !ID_RE.test(v)) return { error: `invalid ${key}` };
    } else if (BOOL_FIELDS.includes(key) || key === "eligible" || key === "observed" || key === "correct") {
      if (typeof v !== "boolean") return { error: `invalid ${key}` };
    } else if (key === "attempt") {
      if (!Number.isInteger(v) || v < 0) return { error: "invalid attempt" };
    } else if (key === "provider_tokens") {
      if (!Number.isInteger(v) || v < 0) return { error: "invalid provider_tokens" };
    } else if (NUM_FIELDS.includes(key)) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return { error: `invalid ${key}` };
    }
    rec[key] = v;
  }
  for (const key of REQUIRED_KEYS[raw.kind]) {
    if (isMissing(rec[key])) return { error: `missing ${key}` };
  }
  return { rec };
}

/** Load receipts from explicit files or directories (non-recursive). Read-only. */
export function loadReceiptSources(paths) {
  const items = [];
  const sourceErrors = [];
  const files = [];
  for (const p of paths) {
    try {
      if (!existsSync(p)) {
        sourceErrors.push({ source: basename(p), reason: "not found" });
        continue;
      }
      if (statSync(p).isDirectory()) {
        for (const name of readdirSync(p).sort()) {
          const ext = extname(name).toLowerCase();
          if (ext === ".json" || ext === ".jsonl") files.push(join(p, name));
        }
      } else {
        files.push(p);
      }
    } catch (err) {
      sourceErrors.push({ source: basename(p), reason: "unreadable" });
    }
  }
  for (const file of files) {
    const source = basename(file);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      sourceErrors.push({ source, reason: "unreadable" });
      continue;
    }
    try {
      if (extname(file).toLowerCase() === ".jsonl") {
        text.split(/\r?\n/).forEach((line, i) => {
          if (line.trim() === "") return;
          try {
            items.push({ source, index: i + 1, raw: JSON.parse(line) });
          } catch {
            items.push({ source, index: i + 1, raw: undefined });
          }
        });
      } else {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.receipts) ? parsed.receipts : null;
        if (!list) {
          sourceErrors.push({ source, reason: "expected array or {receipts:[]}" });
          continue;
        }
        list.forEach((raw, i) => items.push({ source, index: i + 1, raw }));
      }
    } catch {
      sourceErrors.push({ source, reason: "invalid JSON" });
    }
  }
  return { items, sourceErrors, filesRead: files.length };
}

const canon = (rec) => JSON.stringify(Object.keys(rec).sort().map((k) => [k, rec[k]]));

function triCount() {
  return { yes: 0, no: 0, unknown: 0 };
}

function newGroup() {
  const g = { jobs_received: 0, contradictory_jobs: 0 };
  for (const f of ["returned", "usable", "accepted", "rework", "reset"]) g[f] = triCount();
  for (const f of NUM_FIELDS) g[f] = { observed_jobs: 0, partial_jobs: 0, missing_jobs: 0, total: null };
  return g;
}

function addTri(t, v) {
  if (v === true) t.yes += 1;
  else if (v === false) t.no += 1;
  else t.unknown += 1;
}

function finishGroup(g) {
  const n = g.jobs_received;
  const cov = (k) => (n === 0 ? null : k / n);
  for (const f of ["returned", "usable", "accepted", "rework", "reset"]) {
    g[f].coverage = cov(g[f].yes + g[f].no);
  }
  for (const f of NUM_FIELDS) g[f].coverage = cov(g[f].observed_jobs);
  return g;
}

function mergeBool(values) {
  if (values.some((v) => v === true)) return true;
  if (values.length > 0 && values.every((v) => v === false)) return false;
  return null;
}

function resolveJob(job) {
  const reasons = [];
  const recvDistinct = [...new Map(job.received.map((r) => [canon(r), r])).values()];
  let worker = null;
  let cohort = "unspecified";
  const workers = new Set(recvDistinct.map((r) => r.worker).filter((v) => !isMissing(v)));
  const cohorts = new Set(recvDistinct.map((r) => r.cohort).filter((v) => !isMissing(v)));
  if (workers.size > 1) reasons.push("worker_conflict");
  else if (workers.size === 1) worker = [...workers][0];
  if (cohorts.size > 1) {
    reasons.push("cohort_conflict");
    cohort = "contradictory";
  } else if (cohorts.size === 1) cohort = [...cohorts][0];

  // Attempts: collapse exact duplicates per attempt_id; differing content is a contradiction.
  const attempts = [];
  for (const [attemptId, list] of job.attempts) {
    const distinct = [...new Map(list.map((r) => [canon(r), r])).values()];
    if (distinct.length > 1) reasons.push(`attempt_conflict:${attemptId}`);
    else attempts.push(distinct[0]);
  }
  for (const a of attempts) {
    if (!isMissing(a.worker) && worker !== null && a.worker !== worker) reasons.push(`worker_mismatch:${a.attempt_id}`);
  }
  let latest = null;
  if (attempts.length === 1) latest = attempts[0];
  else if (attempts.length > 1) {
    const nums = attempts.map((a) => a.attempt);
    if (nums.some(isMissing) || new Set(nums).size !== nums.length) reasons.push("attempt_order_unknown");
    else latest = attempts.reduce((a, b) => (b.attempt > a.attempt ? b : a));
  }
  if (latest) {
    if (latest.usable === true && latest.returned === false) reasons.push("usable_without_return");
    if (latest.accepted === true && (latest.returned === false || latest.usable === false)) {
      reasons.push("accepted_without_usable_return");
    }
  }

  const out = { cohort, worker, reasons, contradictory: reasons.length > 0, notIndependent: false, values: {} };
  const V = out.values;
  for (const f of ["returned", "usable", "accepted", "rework", "reset", ...NUM_FIELDS]) V[f] = null;
  V.partial = {};
  if (out.contradictory) return out;

  if (latest) {
    V.returned = latest.returned ?? null;
    V.usable = latest.usable ?? null;
    const by = latest.accepted_by;
    const independent = !isMissing(by) && (worker === null ? !isMissing(latest.worker) && by !== latest.worker : by !== worker);
    if (!isMissing(latest.accepted)) {
      if (independent) V.accepted = latest.accepted;
      else out.notIndependent = true;
    }
  }
  V.rework = mergeBool(attempts.map((a) => a.rework ?? null));
  V.reset = mergeBool(attempts.map((a) => a.reset ?? null));
  for (const f of NUM_FIELDS) {
    const seen = attempts.filter((a) => !isMissing(a[f]));
    if (attempts.length > 0 && seen.length === attempts.length) V[f] = seen.reduce((s, a) => s + a[f], 0);
    else if (seen.length > 0) V.partial[f] = true;
  }
  return out;
}

function buildTransfers(items, jobs) {
  // attempt_id -> bound attempts (any job in scope)
  const attemptIndex = new Map();
  for (const [jobId, job] of jobs) {
    const resolved = job.resolved;
    for (const [attemptId, list] of job.attempts) {
      const a = list[0];
      const distinct = new Set(list.map(canon)).size;
      // Only an unambiguous attempt on a non-contradictory job can prove a binding.
      const entry = { jobId, worker: a.worker ?? resolved.worker, ok: distinct === 1 && !resolved.contradictory };
      attemptIndex.set(attemptId, [...(attemptIndex.get(attemptId) ?? []), entry]);
    }
  }
  const byKey = new Map();
  for (const r of items) {
    const key = `${r.worker}\u0000${r.rule_id}\u0000${r.case_id}`;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  const workers = new Map();
  const credited = new Set();
  const keys = [...byKey.keys()].sort();
  for (const key of keys) {
    const distinct = [...new Map(byKey.get(key).map((r) => [canon(r), r])).values()];
    const r = distinct[0];
    const w = workers.get(r.worker) ?? {
      worker: r.worker, eligible: 0, observed: 0, observed_unknown: 0, correct_credited: 0,
      correct_unproven: 0, incorrect: 0, contradictory: 0, duplicate_binding: 0, ineligible: 0, rows: [],
    };
    workers.set(r.worker, w);
    const row = { rule_id: r.rule_id, case_id: r.case_id, next_attempt_id: r.next_attempt_id ?? null, status: "" };
    w.rows.push(row);
    if (distinct.length > 1 || (r.correct === true && r.observed !== true) || (r.observed === false && !isMissing(r.correct))) {
      row.status = "contradictory";
      w.contradictory += 1;
      if (r.eligible !== false) w.eligible += 1;
      continue;
    }
    if (r.eligible === false) {
      row.status = "ineligible";
      w.ineligible += 1;
      continue;
    }
    w.eligible += 1;
    if (r.observed !== true) {
      row.status = r.observed === false ? "not_observed" : "observation_unknown";
      if (r.observed !== false) w.observed_unknown += 1;
      continue;
    }
    w.observed += 1;
    if (r.correct === false) {
      row.status = "incorrect";
      w.incorrect += 1;
    } else if (r.correct !== true) {
      row.status = "correctness_unknown";
      w.observed_unknown += 1;
    } else if (isMissing(r.next_attempt_id)) {
      row.status = "unproven_no_next_attempt_binding";
      w.correct_unproven += 1;
    } else {
      const bound = attemptIndex.get(r.next_attempt_id) ?? [];
      if (bound.length !== 1) {
        row.status = bound.length === 0 ? "unproven_next_attempt_unmatched" : "unproven_next_attempt_ambiguous";
        w.correct_unproven += 1;
      } else if (!bound[0].ok) {
        row.status = "unproven_next_attempt_contradictory";
        w.correct_unproven += 1;
      } else if (bound[0].worker !== r.worker) {
        row.status = "unproven_next_attempt_other_worker";
        w.correct_unproven += 1;
      } else {
        const creditKey = `${r.worker}\u0000${r.next_attempt_id}`;
        if (credited.has(creditKey)) {
          row.status = "duplicate_binding_no_credit";
          w.duplicate_binding += 1;
        } else {
          credited.add(creditKey);
          row.status = "credited";
          w.correct_credited += 1;
        }
      }
    }
  }
  const out = [];
  for (const name of [...workers.keys()].sort()) {
    const w = workers.get(name);
    w.observed_rate = w.eligible === 0 ? null : w.observed / w.eligible;
    w.correct_rate = w.observed === 0 ? null : w.correct_credited / w.observed;
    out.push(w);
  }
  return out;
}

export function buildOutcomesReport(items, { scope } = {}) {
  const report = {
    schema: OUTCOME_SCHEMA,
    read_only: true,
    scope,
    receipts_read: items.length,
    invalid_receipts: [],
    out_of_scope_receipts: 0,
    unmatched_attempts: [],
    contradictions: [],
    acceptance_not_independent_jobs: 0,
    overall: null,
    cohorts: {},
    transfer: { workers: [] },
  };
  const jobs = new Map();
  const transfers = [];
  const unmatched = new Map();
  const getJob = (id) => {
    if (!jobs.has(id)) jobs.set(id, { received: [], attempts: new Map() });
    return jobs.get(id);
  };
  for (const { source, index, raw } of items) {
    const v = raw === undefined ? { error: "invalid JSON line" } : validateReceipt(raw);
    if (v.error) {
      report.invalid_receipts.push({ source, index, reason: v.error });
      continue;
    }
    const rec = v.rec;
    if (rec.scope !== scope) {
      report.out_of_scope_receipts += 1;
      continue;
    }
    if (rec.kind === "job_received") getJob(rec.job_id).received.push(rec);
    else if (rec.kind === "job_attempt") {
      const job = getJob(rec.job_id);
      job.attempts.set(rec.attempt_id, [...(job.attempts.get(rec.attempt_id) ?? []), rec]);
    } else transfers.push(rec);
  }
  for (const [id, job] of [...jobs]) {
    if (job.received.length === 0) {
      for (const attemptId of job.attempts.keys()) unmatched.set(`${id}/${attemptId}`, { job_id: id, attempt_id: attemptId });
      jobs.delete(id);
    }
  }
  report.unmatched_attempts = [...unmatched.values()].sort((a, b) => (a.job_id + a.attempt_id < b.job_id + b.attempt_id ? -1 : 1));

  const overall = newGroup();
  const cohorts = new Map();
  for (const id of [...jobs.keys()].sort()) {
    const job = jobs.get(id);
    job.resolved = resolveJob(job);
    const r = job.resolved;
    if (r.contradictory) report.contradictions.push({ job_id: id, reasons: r.reasons });
    if (r.notIndependent) report.acceptance_not_independent_jobs += 1;
    if (!cohorts.has(r.cohort)) cohorts.set(r.cohort, newGroup());
    for (const g of [overall, cohorts.get(r.cohort)]) {
      g.jobs_received += 1;
      if (r.contradictory) g.contradictory_jobs += 1;
      for (const f of ["returned", "usable", "accepted", "rework", "reset"]) addTri(g[f], r.values[f]);
      for (const f of NUM_FIELDS) {
        const val = r.values[f];
        if (val !== null) {
          g[f].observed_jobs += 1;
          g[f].total = (g[f].total ?? 0) + val;
        } else if (r.values.partial[f]) g[f].partial_jobs += 1;
        else g[f].missing_jobs += 1;
      }
    }
  }
  report.overall = finishGroup(overall);
  for (const name of [...cohorts.keys()].sort()) report.cohorts[name] = finishGroup(cohorts.get(name));
  report.transfer.workers = buildTransfers(transfers, jobs);
  return report;
}

const pct = (v) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(1)}%`);

function groupLines(name, g) {
  const tri = (f) => `${g[f].yes} yes / ${g[f].no} no / ${g[f].unknown} unknown (coverage ${pct(g[f].coverage)})`;
  const num = (f) =>
    `${g[f].total === null ? "unobserved" : g[f].total} (observed ${g[f].observed_jobs}, partial ${g[f].partial_jobs}, missing ${g[f].missing_jobs}, coverage ${pct(g[f].coverage)})`;
  return [
    `Cohort: ${name}  (unique jobs received: ${g.jobs_received}, contradictory: ${g.contradictory_jobs})`,
    `  returned: ${tri("returned")}`,
    `  usable: ${tri("usable")}`,
    `  independently accepted: ${tri("accepted")}`,
    `  rework: ${tri("rework")}`,
    `  review seconds: ${num("review_seconds")}`,
    `  provider tokens: ${num("provider_tokens")}`,
    `  reset: ${tri("reset")}`,
    `  dollars: ${num("dollars")}`,
    `  elapsed seconds: ${num("elapsed_seconds")}`,
    `  operator seconds: ${num("operator_seconds")}`,
  ];
}

export function formatOutcomesReport(r) {
  const lines = [`agentlog outcomes (read-only) scope=${r.scope}`];
  lines.push(
    `receipts read ${r.receipts_read}, invalid ${r.invalid_receipts.length}, out of scope ${r.out_of_scope_receipts}, unmatched attempts ${r.unmatched_attempts.length}, contradictory jobs ${r.contradictions.length}, acceptance not independent ${r.acceptance_not_independent_jobs}`,
  );
  lines.push("", ...groupLines("all cohorts", r.overall));
  for (const [name, g] of Object.entries(r.cohorts)) lines.push("", ...groupLines(name, g));
  for (const c of r.contradictions) lines.push(`contradiction: job ${c.job_id}: ${c.reasons.join(", ")}`);
  for (const u of r.unmatched_attempts) lines.push(`unmatched attempt: job ${u.job_id} attempt ${u.attempt_id}`);
  for (const i of r.invalid_receipts) lines.push(`invalid receipt: ${i.source}#${i.index}: ${i.reason}`);
  if (r.transfer.workers.length > 0) {
    lines.push("", "Review Finding Merge transfer (per worker):");
    for (const w of r.transfer.workers) {
      lines.push(
        `  ${w.worker}: eligible ${w.eligible}, observed ${w.observed} (${pct(w.observed_rate)}), credited correct ${w.correct_credited} (${pct(w.correct_rate)} of observed), unproven ${w.correct_unproven}, contradictory ${w.contradictory}, duplicate binding ${w.duplicate_binding}`,
      );
      for (const row of w.rows) lines.push(`    rule ${row.rule_id} case ${row.case_id} next ${row.next_attempt_id ?? "none"}: ${row.status}`);
    }
  }
  return lines.join("\n");
}

/** CLI entry. No database, no default paths, no writes. */
export function runOutcomes(flags, io) {
  const receipts = flags.receipts;
  if (!Array.isArray(receipts) || receipts.length === 0) {
    io.stderr("Error: outcomes requires at least one explicit --receipts <file|dir>");
    return 1;
  }
  if (typeof flags.scope !== "string" || !ID_RE.test(flags.scope)) {
    io.stderr("Error: outcomes requires --scope <id> (letters, digits, . _ : -)");
    return 1;
  }
  if (flags.db !== undefined) {
    io.stderr("Error: outcomes does not use --db (no ledger is opened)");
    return 1;
  }
  const { items, sourceErrors, filesRead } = loadReceiptSources(receipts);
  if (filesRead === 0) {
    io.stderr(`Error: no receipt files could be read${sourceErrors.length ? ` (${sourceErrors.map((e) => `${e.source}: ${e.reason}`).join("; ")})` : ""}`);
    return 1;
  }
  const report = buildOutcomesReport(items, { scope: flags.scope });
  report.source_errors = sourceErrors;
  io.stdout(flags.json ? JSON.stringify(report, null, 2) : formatOutcomesReport(report));
  return 0;
}
