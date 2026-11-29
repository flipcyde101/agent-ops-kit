import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeLedgerSummary, formatMicrosAsUsd } from '../src/analytics.js';
import { runCli } from '../src/cli.js';

test('formatMicrosAsUsd formats safe integers accurately', () => {
  assert.equal(formatMicrosAsUsd(1_250_000), '$1.2500');
  assert.equal(formatMicrosAsUsd(500), '$0.0005');
  assert.equal(formatMicrosAsUsd(0), '$0.0000');
});

test('computeLedgerSummary calculates cache hit rate and 90-day pace alerts', () => {
  const summary = computeLedgerSummary({
    kvdiffEvents: [
      { tool: 'codex', cacheHit: true, savedTokens: 4000 },
      { tool: 'codex', cacheHit: false, breakReason: 'tool-order-drift', savedTokens: 0 },
      { tool: 'gemini', cacheHit: true, savedTokens: 2000 }
    ],
    receipts: [
      { formatVersion: 2, schemaVersion: 1, provider: 'openai', costMicros: 20_000_000 }
    ],
    creditMicros: 100_000_000,
    termDays: 90,
    daysElapsed: 10,
    timestamp: '2026-11-24T18:00:00.000Z'
  });

  assert.equal(summary.cache.totalRequests, 3);
  assert.equal(summary.cache.cacheHits, 2);
  assert.equal(summary.cache.savedTokensTotal, 6000);
  assert.equal(summary.cache.savedTokensUnknown, 0);
  assert.equal(summary.cache.cacheMisses, 1);
  assert.deepEqual(summary.cache.topBreaks, [{ reason: 'tool-order-drift', count: 1 }]);
  assert.equal(summary.spend.totalSpendMicros, 20_000_000);
  assert.equal(summary.spend.paceStatus, 'ALERT');
});

test('projects directly from exact micros and refuses overflow', () => {
  const flat = { formatVersion: 2, schemaVersion: 1 };
  const report = computeLedgerSummary({
    receipts: [{ ...flat, costMicros: 1 }],
    daysElapsed: 2,
    creditMicros: 20
  });
  assert.equal(report.spend.projectedTermSpendMicros, 45);
  assert.equal(report.spend.paceStatus, 'ALERT');
  assert.equal(report.spend.totalSpendUsd, '$0.000001');
  assert.equal(computeLedgerSummary({ creditMicros: 20 }).spend.paceStatus, 'NO_RECEIPT_DATA');
  assert.equal(computeLedgerSummary({ receipts: [{ ...flat, costMicros: Number.MAX_SAFE_INTEGER }], termDays: 1 }).spend.totalSpendMicros, Number.MAX_SAFE_INTEGER);
  assert.equal(computeLedgerSummary({ kvdiffEvents: [{ cacheHit: true, savedTokens: 0 }] }).cache.savedTokensTotal, 0);
  assert.throws(() => computeLedgerSummary({
    receipts: [{ ...flat, costMicros: Number.MAX_SAFE_INTEGER }],
    termDays: 2
  }), /safe-integer/);
});

test('CLI exposes unknown outcomes and incomplete cost input across reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kvdiff-ledger-incomplete-'));
  try {
    const kv = join(dir, 'events.jsonl');
    const receipts = join(dir, 'receipts.json');
    const flat = { formatVersion: 2, schemaVersion: 1 };
    writeFileSync(kv, '{"tool":"codex","cacheHit":true}\n{"tool":"codex"}\nnot-json\n');
    writeFileSync(receipts, JSON.stringify([
      { ...flat, runId: 'fixture-1', costMicros: 9 },
      { ...flat, runId: 'fixture-1', costMicros: 9 },
      { ...flat, costMicros: null },
      { format: 'cydeworks.run-receipt-export', formatVersion: 2, run: { schemaVersion: 1 } }
    ]));
    let output = '';
    let errors = '';
    const io = { stdout: { write(s) { output += s; } }, stderr: { write(s) { errors += s; } } };
    const args = ['--kvdiff', kv, '--receipts', receipts, '--credit-micros', '200'];
    assert.equal(runCli([...args, '--format', 'json'], io), 0);
    const summary = JSON.parse(output);
    assert.equal(summary.cache.cacheUnknown, 1);
    assert.equal(summary.cache.cacheMisses, 0);
    assert.equal(summary.cache.savedTokensTotal, null);
    assert.equal(summary.cache.savedTokensUnknown, 2);
    assert.equal(summary.cache.byTool[0].savedTokens, null);
    assert.equal(summary.cache.hitRatePct, 100);
    assert.equal(summary.inputQuality.cache.count, 1);
    assert.deepEqual(summary.inputQuality.receipts.reasons,
      { 'duplicate-run-id': 1, 'missing-cost': 1, 'unsupported-receipt-format': 1 });
    assert.equal(summary.spend.receiptCount, 1);
    assert.equal(summary.spend.totalSpendMicros, 9);
    assert.equal(summary.spend.projectedTermSpendMicros, null);
    assert.equal(summary.spend.paceStatus, 'INCOMPLETE_RECEIPTS');
    output = '';
    assert.equal(runCli([...args, '--format', 'html'], io), 0);
    assert.match(output, /Rejected inputs: 1 cache records, 3 receipt records/);
    assert.match(output, /unavailable \(2 unknown\)/);
    assert.equal(runCli(['--receipts', join(dir, 'missing.json')], io), 2);
    assert.doesNotMatch(errors, /missing\.json/);
    assert.equal(runCli(['--credit-micros', '20.9'], io), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI ingests synthetic kvdiff jsonl and receipt json and emits HTML', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kvdiff-ledger-'));
  try {
    const kvFile = join(dir, 'events.jsonl');
    const rcFile = join(dir, 'receipt.json');
    writeFileSync(kvFile, '{"tool":"codex","cacheHit":true,"savedTokens":1200}\n', 'utf8');
    writeFileSync(rcFile, JSON.stringify({
      formatVersion: 2,
      schemaVersion: 1,
      provider: 'openai',
      costMicros: 1_000_000
    }), 'utf8');

    let out = '';
    const code = runCli([
      '--kvdiff', kvFile,
      '--receipts', rcFile,
      '--credit-micros', '90000000',
      '--term-days', '90',
      '--days-elapsed', '10',
      '--format', 'html'
    ], {
      stdout: { write(s) { out += s; } },
      stderr: { write() {} }
    });

    assert.equal(code, 0);
    assert.match(out, /<!doctype html>/i);
    assert.match(out, /ON_PACE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
