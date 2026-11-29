import { readdirSync, readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve, extname, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { extractSymbols } from './symbols.js';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'coverage', '__pycache__', '.venv', 'venv',
  '.ssh', '.aws', '.kube', 'credentials', 'secrets'
]);
const SECRET_NAME = /^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.git-credentials$|auth\.json$|credentials\.json$|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|secrets?\.)|(?:\.pem|\.key|\.p12|\.pfx)$/i;
const MAX_SINGLE_FILE_BYTES = 256 * 1024;
const MAX_PATCH_BYTES = 4 * 1024 * 1024;
const DIFF_FLAGS = ['--relative', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--diff-filter=ACDM'];

export function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizePosix(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

function git(rootDir, args, maxBuffer = 16 * 1024 * 1024) {
  return execFileSync('git', ['--literal-pathspecs', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: rootDir,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
    windowsHide: true
  });
}

function gitMetadata(rootDir, args) {
  try {
    return git(rootDir, args).toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

function secretPath(relPath) {
  return relPath.split('/').some((part) => SKIP_DIRS.has(part.toLowerCase()) || SECRET_NAME.test(part));
}

function safePath(relPath) {
  return !/[\\:\x00-\x1f\x7f]/.test(relPath)
    && relPath.split('/').every((part) => part && part !== '.' && part !== '..');
}

function walkFiles(rootDir) {
  const found = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (secretPath(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) found.push(normalizePosix(relative(rootDir, fullPath)));
    }
  }
  visit(rootDir);
  return found;
}

function workspaceFiles(rootDir) {
  if (gitMetadata(rootDir, ['rev-parse', '--is-inside-work-tree']) === 'true') {
    const paths = git(rootDir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.']);
    return [...new Set(paths.toString('utf8').split('\0').filter(Boolean))];
  }
  for (let dir = rootDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) throw new Error('Cannot apply Git exclusions. Check Git availability and repository access.');
    if (dir === dirname(dir)) break;
  }
  return walkFiles(rootDir);
}

function diffFiles(rootDir, selector) {
  const raw = git(rootDir, ['diff', ...DIFF_FLAGS, '--raw', '--no-abbrev', '-z', ...selector, '--', '.']);
  const records = raw.toString('utf8').split('\0');
  records.pop();

  const files = [];
  for (let i = 0; i < records.length; i += 2) {
    const meta = /^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]+ ([a-f0-9]+) [ACDM]$/.exec(records[i]);
    if (!meta) continue;
    files.push({ path: records[i + 1], deleted: meta[2] === '000000', oid: meta[3] });
  }
  return files;
}

function workspaceBlob(rootDir, relPath, stagedOid) {
  if (stagedOid) {
    if (Number(git(rootDir, ['cat-file', '-s', stagedOid])) > MAX_SINGLE_FILE_BYTES) return { reason: 'exceeds-file-size-cap' };
    return { buffer: git(rootDir, ['cat-file', 'blob', stagedOid], MAX_SINGLE_FILE_BYTES + 1) };
  }
  const full = join(rootDir, relPath);
  if (!existsSync(full) || relative(full, realpathSync(full)) !== '') return { reason: 'not-a-local-regular-file' };
  const stat = statSync(full);
  if (!stat.isFile()) return { reason: 'not-a-local-regular-file' };
  if (stat.size > MAX_SINGLE_FILE_BYTES) return { reason: 'exceeds-file-size-cap' };
  return { buffer: readFileSync(full) };
}

function readPatch(rootDir, selector, diffPaths, remainingTokens) {
  if (!diffPaths.length) return { diff: null, diffStatus: 'no-eligible-changes' };
  if (remainingTokens < 1) return { diff: null, diffStatus: 'token-budget-exceeded' };
  try {
    const diff = git(rootDir, ['diff', ...DIFF_FLAGS, '--unified=3', ...selector, '--', ...diffPaths],
      Math.min(MAX_PATCH_BYTES, remainingTokens * 4)).toString('utf8');
    return estimateTokens(diff) <= remainingTokens
      ? { diff, diffStatus: 'included' }
      : { diff: null, diffStatus: 'token-budget-exceeded' };
  } catch (err) {
    if (err.code === 'ENOBUFS') return { diff: null, diffStatus: 'patch-size-limit' };
    return { diff: null, diffStatus: 'patch-unavailable' };
  }
}

export function buildContextPack(rootDir, options = {}) {
  const absRoot = realpathSync(rootDir);
  const maxTokens = Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0
    ? options.maxTokens
    : 32000;
  if (options.staged && options.diffRef) throw new Error('Choose either --staged or --diff.');
  if (options.diffRef?.startsWith('-')) throw new Error('Invalid Git diff ref.');
  const selector = options.staged ? ['--cached'] : options.diffRef ? [options.diffRef] : null;
  const candidates = selector
    ? diffFiles(absRoot, selector)
    : workspaceFiles(absRoot).map((path) => ({ path }));
  const outPath = options.outPath ? resolve(options.outPath) : null;

  const includedFiles = [];
  const skippedFiles = [];
  const diffPaths = [];
  let excludedCount = 0;
  let runningTokens = 0;

  candidates.sort((a, b) => compareStrings(a.path, b.path));
  for (const entry of candidates) {
    const relPath = entry.path;
    if (!safePath(relPath) || secretPath(relPath)) {
      excludedCount += 1;
      continue;
    }
    if (outPath && relative(outPath, join(absRoot, relPath)) === '') continue;
    if (entry.deleted) {
      diffPaths.push(relPath);
      continue;
    }
    const { buffer, reason } = workspaceBlob(absRoot, relPath, options.staged ? entry.oid : null);
    if (!buffer || buffer.includes(0)) {
      skippedFiles.push({ path: relPath, reason: reason ?? 'binary-skipped' });
      continue;
    }

    const content = buffer.toString('utf8');
    const symbols = extractSymbols(content, extname(relPath).toLowerCase());
    const fileTokens = estimateTokens(options.symbolsOnly ? JSON.stringify(symbols) : content);
    diffPaths.push(relPath);
    if (runningTokens + fileTokens > maxTokens) {
      skippedFiles.push({ path: relPath, reason: 'token-budget-exceeded', estimatedTokens: fileTokens });
      continue;
    }

    runningTokens += fileTokens;
    includedFiles.push({
      path: relPath,
      sha256: createHash('sha256').update(buffer).digest('hex').slice(0, 16),
      estimatedTokens: fileTokens,
      symbols,
      content: options.symbolsOnly ? null : content
    });
  }

  const patch = selector && !options.symbolsOnly
    ? readPatch(absRoot, selector, diffPaths, maxTokens - runningTokens)
    : { diff: null, diffStatus: options.symbolsOnly ? 'symbols-only' : 'workspace' };

  return {
    schemaVersion: 1,
    ...(options.timestamp ? { timestamp: options.timestamp } : {}),
    git: {
      branch: gitMetadata(absRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
      headSha: gitMetadata(absRoot, ['rev-parse', '--short=12', 'HEAD']),
      mode: options.staged ? 'staged' : options.diffRef ? 'diff:' + options.diffRef : 'workspace'
    },
    maxTokens,
    estimatedTotalTokens: runningTokens + (patch.diff ? estimateTokens(patch.diff) : 0),
    includedCount: includedFiles.length,
    skippedCount: skippedFiles.length,
    excludedCount,
    files: includedFiles,
    skipped: skippedFiles,
    ...patch
  };
}

export function formatContextPack(pack, format = 'markdown') {
  if (format === 'json') {
    return `${JSON.stringify(pack, null, 2)}\n`;
  }

  const lines = [];
  lines.push('# Context Pack');
  lines.push(`- Mode: ${pack.git.mode}`);
  if (pack.git.branch) lines.push(`- Branch: ${pack.git.branch}`);
  if (pack.git.headSha) lines.push(`- Commit: ${pack.git.headSha}`);
  if (pack.timestamp) lines.push(`- Timestamp: ${pack.timestamp}`);
  lines.push(`- Files Included: ${pack.includedCount} (Skipped: ${pack.skippedCount})`);
  lines.push(`- Estimated Tokens: ${pack.estimatedTotalTokens} / ${pack.maxTokens}`);
  lines.push('');

  lines.push('## Symbol Index');
  for (const file of pack.files) {
    const symList = file.symbols.length > 0
      ? file.symbols.map((s) => `${s.kind}:${s.name}@L${s.line}`).join(', ')
      : '(no top-level symbols)';
    lines.push(`- ${file.path} [${file.sha256}, ~${file.estimatedTokens} tok]: ${symList}`);
  }
  lines.push('');

  if (pack.skipped.length > 0) {
    lines.push('## Skipped Files');
    for (const item of pack.skipped) {
      lines.push(`- ${item.path} (${item.reason})`);
    }
    lines.push('');
  }

  if (pack.excludedCount) lines.push('- Paths excluded by policy: ' + pack.excludedCount, '');
  if (!['workspace', 'symbols-only', 'included'].includes(pack.diffStatus)) {
    lines.push('- Git diff omitted (' + pack.diffStatus + ')', '');
  }

  if (pack.diff && pack.diff.length > 0) {
    lines.push('## Git Diff');
    lines.push('```diff');
    lines.push(pack.diff);
    lines.push('```');
    lines.push('');
  }

  for (const file of pack.files) {
    if (file.content === null) continue;
    lines.push(`## File: ${file.path}`);
    lines.push('```');
    lines.push(file.content.replace(/\r\n/g, '\n').trimEnd());
    lines.push('```');
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
