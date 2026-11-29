import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadKvdiffEvents, loadReceiptV2Files } from './ingest.js';
import { computeLedgerSummary } from './analytics.js';
import { renderHtmlReport, renderTextReport } from './report-html.js';

export const VERSION = '0.1.0';

const HELP = `kvdiff-ledger v${VERSION}
Unified kvdiff prompt-cache and CydeWorks v2 receipt spend ledger.

Usage:
  kvdiff-ledger [options]

Options:
  --kvdiff <path>         File or directory of kvdiff JSON/JSONL logs
  --receipts <path>       File or directory of CydeWorks v2 receipts
  --credit-micros <int>   Total API credit pool in safe-integer micros (1 USD = 1000000)
  --term-days <int>       Credit window length in days (default: 90)
  --days-elapsed <int>    Elapsed days in credit window (default: 1)
  --format <type>         Output format: text (default), json, or html
  --out <file>            Write output to file instead of stdout
  --timestamp <iso>       Explicit deterministic ISO-8601 timestamp
  -v, --version           Show version
  -h, --help              Show help
`;

function requireValue(argv, i) {
  const raw = argv[i];
  if (!raw || raw.startsWith('-')) throw new Error('Missing option value.');
  return raw;
}

function parseInteger(raw, min) {
  if (!/^\d+$/.test(raw ?? '')) throw new Error('Invalid integer option.');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) throw new Error('Integer option out of range.');
  return value;
}

export function parseArgs(argv) {
  const opts = {
    kvdiffPath: null,
    receiptsPath: null,
    creditMicros: 0,
    termDays: 90,
    daysElapsed: 1,
    format: 'text',
    outPath: null,
    timestamp: null,
    help: false,
    version: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--kvdiff') { opts.kvdiffPath = requireValue(argv, ++i); }
    else if (arg === '--receipts') { opts.receiptsPath = requireValue(argv, ++i); }
    else if (arg === '--credit-micros') {
      opts.creditMicros = parseInteger(argv[++i], 0);
    } else if (arg === '--term-days') {
      opts.termDays = parseInteger(argv[++i], 1);
    } else if (arg === '--days-elapsed') {
      opts.daysElapsed = parseInteger(argv[++i], 1);
    } else if (arg === '--format') {
      opts.format = argv[++i];
      if (!['text', 'json', 'html'].includes(opts.format)) {
        throw new Error('Invalid --format value.');
      }
    } else if (arg === '--out') { opts.outPath = requireValue(argv, ++i); }
    else if (arg === '--timestamp') { opts.timestamp = requireValue(argv, ++i); }
    else throw new Error('Unknown argument. Use --help.');
  }

  return opts;
}

export function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.stderr.write(`kvdiff-ledger error: ${err.message}\n`);
    return 2;
  }

  if (opts.help) { io.stdout.write(HELP); return 0; }
  if (opts.version) { io.stdout.write(`${VERSION}\n`); return 0; }

  try {
    return renderFromInputs(opts, io);
  } catch {
    io.stderr.write('kvdiff-ledger error: invalid input path, credit window, unsafe totals, or unwritable output. Use --help.\n');
    return 2;
  }
}

function renderFromInputs(opts, io) {
  const kv = loadKvdiffEvents(opts.kvdiffPath);
  const rc = loadReceiptV2Files(opts.receiptsPath);
  const summary = computeLedgerSummary({
    kvdiffEvents: kv.events,
    receipts: rc.receipts,
    rejectedEvents: kv.rejected,
    rejectedReceipts: rc.rejected,
    creditMicros: opts.creditMicros,
    termDays: opts.termDays,
    daysElapsed: opts.daysElapsed,
    timestamp: opts.timestamp
  });

  const output = opts.format === 'json'
    ? `${JSON.stringify(summary, null, 2)}\n`
    : opts.format === 'html'
      ? renderHtmlReport(summary)
      : renderTextReport(summary);

  if (opts.outPath) {
    writeFileSync(resolve(opts.outPath), output, 'utf8');
    io.stdout.write(`Wrote ledger report to ${resolve(opts.outPath)}\n`);
  } else {
    io.stdout.write(output);
  }

  return 0;
}
