import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildContextPack, formatContextPack } from './packer.js';

export const VERSION = '0.1.0';

const HELP = `ctx-pack v${VERSION}
Deterministic, prompt-cache-friendly repo context packer.

Usage:
  ctx-pack [targetPath] [options]

Options:
  --staged              Pack only staged Git files and staged diff
  --diff <ref>          Pack only files changed vs Git ref and diff
  --max-tokens <n>      Approximate token budget (default: 32000)
  --symbols-only        Emit symbol index without file bodies or raw patches
  --format <type>       Output format: markdown (default) or json
  --out <file>          Write output to file instead of stdout
  --timestamp <iso>     Explicit deterministic ISO-8601 timestamp
  -v, --version         Show version
  -h, --help            Show help
`;

export function parseArgs(argv) {
  const opts = {
    targetPath: '.',
    staged: false,
    diffRef: null,
    maxTokens: 32000,
    symbolsOnly: false,
    format: 'markdown',
    outPath: null,
    timestamp: null,
    help: false,
    version: false
  };
  let posSet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--staged') opts.staged = true;
    else if (arg === '--symbols-only') opts.symbolsOnly = true;
    else if (arg === '--diff') {
      opts.diffRef = argv[i + 1] || null;
      if (!opts.diffRef || opts.diffRef.startsWith('-')) throw new Error('Missing or invalid --diff ref.');
      i += 1;
    } else if (arg === '--max-tokens') {
      const n = /^\d+$/.test(argv[i + 1] ?? '') ? Number(argv[i + 1]) : NaN;
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Invalid --max-tokens integer.');
      opts.maxTokens = n;
      i += 1;
    } else if (arg === '--format') {
      const f = argv[i + 1];
      if (!['markdown', 'json'].includes(f)) throw new Error('Invalid --format value.');
      opts.format = f;
      i += 1;
    } else if (arg === '--out') {
      opts.outPath = argv[i + 1] || null;
      if (!opts.outPath) throw new Error('Missing value for --out.');
      i += 1;
    } else if (arg === '--timestamp') {
      opts.timestamp = argv[i + 1] || null;
      if (!opts.timestamp) throw new Error('Missing value for --timestamp.');
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error('Unknown flag. Use --help.');
    } else if (!posSet) {
      opts.targetPath = arg;
      posSet = true;
    } else {
      throw new Error('Only one targetPath is supported.');
    }
  }

  if (opts.staged && opts.diffRef) throw new Error('Choose either --staged or --diff.');
  return opts;
}

export function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.stderr.write(`ctx-pack error: ${err.message}\n`);
    return 2;
  }

  if (opts.help) {
    io.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }

  try {
    const pack = buildContextPack(opts.targetPath, opts);
    const rendered = formatContextPack(pack, opts.format);
    if (opts.outPath) {
      writeFileSync(resolve(opts.outPath), rendered, 'utf8');
      io.stdout.write(`Wrote context pack to ${resolve(opts.outPath)} (~${pack.estimatedTotalTokens} tokens)\n`);
    } else {
      io.stdout.write(rendered);
    }
    return 0;
  } catch {
    io.stderr.write('ctx-pack error: could not read the target, inspect Git, or write the output.\n');
    return 2;
  }
}
