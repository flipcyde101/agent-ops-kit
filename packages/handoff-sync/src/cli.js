import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildHandoffManifest, verifyHandoffManifest } from './manifest.js';
import { buildCopyReadyPrompt } from './prompt-builder.js';

export const VERSION = '0.1.0';

const HELP = `handoff-sync v${VERSION}
Local-only Gemini-to-Codex handoff manifest packager and SHA-256 verifier.

Usage:
  handoff-sync pack <repoDir> --out-dir <dir> [options]
  handoff-sync verify <manifestPath> <repoDir>

Options:
  --target <name>       Target agent: codex (default) or gemini
  --title <text>        Short handoff title
  --tests-passed <int>  Optional passing test count
  --tests-failed <int>  Optional failing test count
  --lint <status>       Optional cyde-lint status (e.g. PASS)
  --timestamp <iso>     Explicit deterministic ISO-8601 timestamp
  -v, --version         Show version
  -h, --help            Show help
`;

export function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  if (argv.length === 0 || argv.includes('-h') || argv.includes('--help')) {
    io.stdout.write(HELP);
    return 0;
  }
  if (argv.includes('-v') || argv.includes('--version')) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const cmd = argv[0];
  if (cmd === 'verify') {
    const manifestPath = argv[1];
    const repoDir = argv[2] || '.';
    if (!manifestPath) {
      io.stderr.write('handoff-sync error: verify requires <manifestPath> <repoDir>.\n');
      return 2;
    }
    try {
      const result = verifyHandoffManifest(manifestPath, repoDir);
      io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result.valid ? 0 : 1;
    } catch {
      io.stderr.write('handoff-sync verify error: invalid manifest or unreadable file set.\n');
      return 2;
    }
  }

  if (cmd !== 'pack') {
    io.stderr.write('handoff-sync error: unknown command. Use "pack" or "verify".\n');
    return 2;
  }

  const repoDir = argv[1];
  if (!repoDir) {
    io.stderr.write('handoff-sync error: pack requires <repoDir>.\n');
    return 2;
  }

  let outDir = null;
  let target = 'codex';
  let taskTitle = 'Local handoff';
  let testsPassed = null;
  let testsFailed = null;
  let lintStatus = null;
  let timestamp = null;

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir') outDir = argv[++i];
    else if (arg === '--target') target = argv[++i];
    else if (arg === '--title') taskTitle = argv[++i];
    else if (arg === '--tests-passed') testsPassed = Number.parseInt(argv[++i], 10);
    else if (arg === '--tests-failed') testsFailed = Number.parseInt(argv[++i], 10);
    else if (arg === '--lint') lintStatus = argv[++i];
    else if (arg === '--timestamp') timestamp = argv[++i];
    else {
      io.stderr.write('handoff-sync error: unknown option. Use --help.\n');
      return 2;
    }
  }

  if (!outDir) {
    io.stderr.write('handoff-sync error: --out-dir is required for pack.\n');
    return 2;
  }

  try {
    const manifest = buildHandoffManifest({
      repoDir, target, taskTitle, testsPassed, testsFailed, lintStatus, timestamp
    });
    const prompt = buildCopyReadyPrompt(manifest);
    const absOut = resolve(outDir);
    mkdirSync(absOut, { recursive: true });
    writeFileSync(join(absOut, 'handoff-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    writeFileSync(join(absOut, 'handoff-prompt.txt'), prompt, 'utf8');

    io.stdout.write(`Packaged handoff (${manifest.fileCount} files) in ${absOut}\n`);
    return 0;
  } catch {
    io.stderr.write('handoff-sync error: could not read the repository or write the handoff.\n');
    return 2;
  }
}
