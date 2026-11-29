import { readFileSync, statSync, existsSync, realpathSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const FILE_SCOPE = 'workspace-v1';
const SKIP_NAMES = new Set([
  '.git', 'node_modules', 'dist', 'build', 'coverage', '__pycache__', '.venv', 'venv',
  '.ssh', '.aws', '.kube', 'credentials', 'secrets', 'handoff-manifest.json', 'handoff-prompt.txt'
]);
const SECRET_NAME = /^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.git-credentials$|auth\.json$|credentials\.json$|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|secrets?\.)|(?:\.pem|\.key|\.p12|\.pfx)$/i;

function git(rootDir, args) {
  return execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: rootDir,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  });
}

function readGitRef(rootDir, args) {
  try {
    return git(rootDir, args).trim() || null;
  } catch {
    return null;
  }
}

function insideGit(rootDir) {
  if (readGitRef(rootDir, ['rev-parse', '--is-inside-work-tree']) === 'true') return true;
  for (let dir = rootDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) throw new Error('Cannot apply Git exclusions.');
    if (dir === dirname(dir)) return false;
  }
}

function allowedPath(relPath) {
  if (typeof relPath !== 'string' || /[\\:\x00-\x1f\x7f]/.test(relPath)) return false;
  return relPath.split('/').every((part) => part && part !== '.' && part !== '..'
    && !SKIP_NAMES.has(part.toLowerCase()) && !SECRET_NAME.test(part)
    && (process.platform !== 'win32' || (!/[<>|?*"]|[. ]$/.test(part)
      && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))));
}

function localFile(rootDir, relPath) {
  const full = join(rootDir, relPath);
  if (!existsSync(full) || relative(full, realpathSync(full)) !== '') return null;
  return statSync(full).isFile() ? full : null;
}

export function sha256File(fullPath) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  const fd = openSync(fullPath, 'r');
  let bytes = 0;
  try {
    for (let chunk = readSync(fd, buffer); chunk > 0; chunk = readSync(fd, buffer)) {
      hash.update(buffer.subarray(0, chunk));
      bytes += chunk;
    }
  } finally {
    closeSync(fd);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function collectFiles(rootDir, hasGit) {
  const files = new Set();
  if (hasGit) {
    const names = git(rootDir, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.']);
    for (const path of names.split('\0')) {
      if (allowedPath(path) && localFile(rootDir, path)) files.add(path);
    }
  } else {
    function visit(dir, prefix = '') {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = prefix + entry.name;
        if (!allowedPath(path)) continue;
        if (entry.isDirectory()) visit(join(dir, entry.name), path + '/');
        else if (entry.isFile()) files.add(path);
      }
    }
    visit(rootDir);
  }
  return [...files].sort();
}

export function buildHandoffManifest({
  repoDir,
  target = 'codex',
  taskTitle = 'Local handoff',
  testsPassed = null,
  testsFailed = null,
  lintStatus = null,
  timestamp = null
}) {
  const root = realpathSync(repoDir);
  const hasGit = insideGit(root);
  const files = collectFiles(root, hasGit).map((path) => {
    const full = localFile(root, path);
    if (!full) throw new Error('A file changed during packing.');
    return { path, ...sha256File(full) };
  });
  const status = hasGit
    ? git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', '.'])
    : null;

  return {
    schemaVersion: 1,
    fileScope: FILE_SCOPE,
    target,
    taskTitle,
    ...(timestamp ? { timestamp } : {}),
    git: {
      branch: hasGit ? readGitRef(root, ['rev-parse', '--abbrev-ref', 'HEAD']) : null,
      commitSha: hasGit ? readGitRef(root, ['rev-parse', 'HEAD']) : null,
      dirtyFiles: status === null ? null : status.split('\0').filter(Boolean).length
    },
    verification: { testsPassed, testsFailed, lintStatus },
    fileCount: files.length,
    files
  };
}

function validateManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 ||
      !Array.isArray(manifest.files) || manifest.fileCount !== manifest.files.length ||
      (manifest.fileScope !== undefined && manifest.fileScope !== FILE_SCOPE)) {
    throw new Error('Invalid handoff manifest envelope.');
  }
  const paths = new Set();
  for (const entry of manifest.files) {
    if (!entry || !allowedPath(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error('Invalid handoff file entry.');
    }
    const path = process.platform === 'win32' ? entry.path.toLowerCase() : entry.path;
    if (paths.has(path)) throw new Error('Duplicate file in handoff manifest.');
    paths.add(path);
  }
}

export function verifyHandoffManifest(manifestPath, repoDir) {
  const manifest = JSON.parse(readFileSync(resolve(manifestPath), 'utf8'));
  validateManifest(manifest);
  const root = realpathSync(repoDir);
  const mismatches = [];
  const fullWorkspace = manifest.fileScope === FILE_SCOPE;
  const extraFiles = fullWorkspace ? new Set(collectFiles(root, insideGit(root))) : null;

  for (const entry of manifest.files) {
    const full = localFile(root, entry.path);
    if (!full || (extraFiles && !extraFiles.delete(entry.path))) {
      mismatches.push({ path: entry.path, reason: 'missing' });
      continue;
    }
    const { sha256, bytes } = sha256File(full);
    if (sha256 !== entry.sha256 || bytes !== entry.bytes) {
      mismatches.push({ path: entry.path, reason: 'checksum-mismatch' });
    }
  }

  for (const path of extraFiles ?? []) mismatches.push({ path, reason: 'unexpected-file' });

  return {
    valid: mismatches.length === 0,
    scope: fullWorkspace ? FILE_SCOPE : 'listed-files',
    checkedCount: manifest.files.length,
    mismatches
  };
}
