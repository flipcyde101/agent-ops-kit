import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

function normalizeRepositoryKey(raw) {
  let text = raw.trim().replace(/\\/g, '/');
  const schemeMatch = /^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i.exec(text);
  if (schemeMatch) {
    text = schemeMatch[1].toLowerCase() + schemeMatch[2].replace(/\/+/g, '/');
  } else {
    text = text.replace(/\/+/g, '/');
  }
  text = text.replace(/\/+$/, '');
  text = text.replace(/(?:\/)?\.git$/i, '').replace(/\/+$/, '');
  return text.toLowerCase();
}

function normalizeRepoRelativePath(raw, label) {
  const text = requireText(raw, label, 1024);
  if (text.includes('\0')) {
    throw new InputError(label + ' must not contain null bytes.');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new InputError(label + ' must be a non-empty relative path.');
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new InputError(label + ' must be relative to the repository root.');
  }

  const unified = trimmed.replace(/\\/g, '/');
  if (unified === '.' || unified === './') {
    return { displayPath: '.', pathKey: '.' };
  }

  const parts = unified.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) {
        throw new InputError(label + ' must stay within the repository root.');
      }
      stack.pop();
      continue;
    }
    stack.push(part);
  }

  if (stack.length === 0) {
    return { displayPath: '.', pathKey: '.' };
  }
  const displayPath = stack.join('/');
  return { displayPath, pathKey: displayPath.toLowerCase() };
}

function normalizeDistinctStrings(rawArray, label, maxLen = 512) {
  const arr = requireArray(rawArray, label);
  const set = new Set();
  let duplicatesIgnored = 0;
  for (let i = 0; i < arr.length; i += 1) {
    const item = requireText(arr[i], `${label}[${i}]`, maxLen).trim();
    if (!item) {
      throw new InputError(`${label}[${i}] must be non-empty text.`);
    }
    if (set.has(item)) {
      duplicatesIgnored += 1;
    } else {
      set.add(item);
    }
  }
  return { values: [...set].sort(), duplicatesIgnored };
}

function isAncestorPath(ancestorKey, descendantKey) {
  if (ancestorKey === descendantKey) return false;
  return ancestorKey === '.' || descendantKey.startsWith(ancestorKey + '/');
}

const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const READ_ONLY_ROLES = new Set(['reviewer', 'read-only', 'readonly', 'observer']);
const WRITER_ROLES = new Set(['writer', 'author', 'editor', 'builder']);

function parseClaimBase(raw) {
  if (raw === null || raw === undefined) return { commit: null, reason: 'missing-base' };
  const candidate = typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? raw.commit : null;
  if (typeof candidate !== 'string' || !candidate.trim()) return { commit: null, reason: 'missing-base' };
  const lowered = candidate.trim().toLowerCase();
  if (!COMMIT_RE.test(lowered)) return { commit: null, reason: 'invalid-base' };
  return { commit: lowered, reason: null };
}

function intersectingPaths(left, right) {
  const found = [];
  for (const lKey of [...left.keys()].sort()) {
    for (const rKey of [...right.keys()].sort()) {
      if (lKey === rKey) {
        found.push({ relation: 'exact', leftPath: left.get(lKey), rightPath: right.get(rKey) });
      } else if (isAncestorPath(lKey, rKey) || isAncestorPath(rKey, lKey)) {
        found.push({ relation: 'ancestor', leftPath: left.get(lKey), rightPath: right.get(rKey) });
      }
    }
  }
  return found;
}

function analyzeRegistry(rawRegistry, scopedJobs, unverifiedJobs) {
  const registry = requireRecord(rawRegistry, 'registry');
  const rawClaims = requireArray(registry.claims, 'registry.claims');

  if (registry.authoritative !== true) {
    return {
      status: 'not-authoritative',
      authoritative: false,
      reason: 'registry.authoritative must be true before claims are used as proof.',
      counts: { claims: rawClaims.length },
      violations: [],
      unknownBase: [],
      divergentBaseOverlaps: [],
      unscopedClaims: [],
      unclaimedJobs: [],
      registryMismatches: [],
    };
  }

  const seenIds = new Set();
  const claims = [];
  const unscopedClaims = [];
  let readOnlyClaims = 0;
  let assumedWriterClaims = 0;

  for (let i = 0; i < rawClaims.length; i += 1) {
    const claim = requireRecord(rawClaims[i], `registry.claims[${i}]`);
    const jobId = requireText(claim.jobId, `registry.claims[${i}].jobId`, 256).trim();
    if (!jobId) throw new InputError(`registry.claims[${i}].jobId must be non-empty text.`);
    if (seenIds.has(jobId)) throw new InputError(`Duplicate registry claim for job: ${jobId}.`);
    seenIds.add(jobId);

    let role = 'unspecified';
    if (claim.role !== null && claim.role !== undefined) {
      role = requireText(claim.role, `registry.claims[${i}].role`, 64).trim().toLowerCase() || 'unspecified';
    }
    const readOnly = READ_ONLY_ROLES.has(role);
    const writerAssumed = !readOnly && !WRITER_ROLES.has(role);
    if (readOnly) readOnlyClaims += 1;
    if (writerAssumed) assumedWriterClaims += 1;

    let rawRepo = '';
    if (claim.repository !== null && claim.repository !== undefined) {
      rawRepo = requireText(claim.repository, `registry.claims[${i}].repository`, 1024).trim();
    }
    const repoKey = rawRepo ? normalizeRepositoryKey(rawRepo) : '';

    const pathMap = new Map();
    const rawPaths = claim.paths === undefined ? [] : requireArray(claim.paths, `registry.claims[${i}].paths`);
    for (let j = 0; j < rawPaths.length; j += 1) {
      const norm = normalizeRepoRelativePath(rawPaths[j], `registry.claims[${i}].paths[${j}]`);
      const existing = pathMap.get(norm.pathKey);
      if (!existing || norm.displayPath < existing) pathMap.set(norm.pathKey, norm.displayPath);
    }

    if (!repoKey) {
      unscopedClaims.push({ jobId, reason: 'missing-repository' });
      continue;
    }

    const base = parseClaimBase(claim.base);
    const lineageUnknown =
      typeof claim.lineage === 'string' && claim.lineage.trim().toLowerCase() === 'unknown';
    claims.push({
      jobId,
      role: readOnly ? 'read-only' : 'writer',
      roleDeclared: role,
      writerAssumed,
      repository: rawRepo,
      repoKey,
      paths: pathMap,
      baseCommit: base.commit,
      baseReason: base.reason || (lineageUnknown ? 'lineage-unknown' : null),
    });
  }

  claims.sort((a, b) => (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));
  unscopedClaims.sort((a, b) => (a.jobId < b.jobId ? -1 : 1));

  const writers = claims.filter(c => c.role === 'writer');
  const violations = [];
  const unknownBase = [];
  const divergentBaseOverlaps = [];
  let writerPairsChecked = 0;

  for (let i = 0; i < writers.length; i += 1) {
    for (let j = i + 1; j < writers.length; j += 1) {
      const left = writers[i];
      const right = writers[j];
      if (left.repoKey !== right.repoKey) continue;
      writerPairsChecked += 1;
      const overlap = intersectingPaths(left.paths, right.paths);
      if (overlap.length === 0) continue;

      const entry = {
        jobs: [left.jobId, right.jobId],
        repository: [left.repository, right.repository].sort()[0],
        repositoryKey: left.repoKey,
        paths: overlap,
        base: null,
        reasons: [],
      };
      const reasons = [];
      if (left.baseReason) reasons.push(`${left.jobId}:${left.baseReason}`);
      if (right.baseReason) reasons.push(`${right.jobId}:${right.baseReason}`);
      if (left.writerAssumed) reasons.push(`${left.jobId}:role-unspecified-assumed-writer`);
      if (right.writerAssumed) reasons.push(`${right.jobId}:role-unspecified-assumed-writer`);

      const lineageBlocked = Boolean(left.baseReason || right.baseReason);
      if (lineageBlocked || !left.baseCommit || !right.baseCommit) {
        entry.reasons = reasons;
        unknownBase.push(entry);
      } else if (left.baseCommit === right.baseCommit) {
        entry.base = left.baseCommit;
        entry.reasons = reasons;
        violations.push(entry);
      } else {
        entry.base = null;
        entry.reasons = [...reasons, `bases-differ:${left.baseCommit}:${right.baseCommit}`];
        divergentBaseOverlaps.push(entry);
      }
    }
  }

  const claimById = new Map(claims.map(c => [c.jobId, c]));
  const registryMismatches = [];
  const unclaimedJobs = [];
  for (const job of scopedJobs) {
    const claim = claimById.get(job.id);
    if (!claim) {
      unclaimedJobs.push({ id: job.id, reason: 'no-registry-claim' });
      continue;
    }
    if (claim.repoKey !== job.repoKey) {
      registryMismatches.push({ id: job.id, reason: 'repository-differs-from-claim' });
      continue;
    }
    const uncovered = [];
    for (const [jobKey, jobPath] of job.paths) {
      let covered = false;
      for (const claimKey of claim.paths.keys()) {
        if (claimKey === jobKey || isAncestorPath(claimKey, jobKey)) {
          covered = true;
          break;
        }
      }
      if (!covered) uncovered.push(jobPath);
    }
    if (uncovered.length > 0) {
      registryMismatches.push({ id: job.id, reason: 'job-paths-not-covered-by-claim', paths: uncovered.sort() });
    }
  }
  for (const job of unverifiedJobs) {
    unclaimedJobs.push({ id: job.id, reason: 'job-has-no-repository-identity' });
  }
  unclaimedJobs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  registryMismatches.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let status;
  if (violations.length > 0) status = 'violation';
  else if (
    unknownBase.length > 0 ||
    unscopedClaims.length > 0 ||
    unclaimedJobs.length > 0 ||
    registryMismatches.length > 0
  ) {
    status = 'unknown';
  } else if (divergentBaseOverlaps.length > 0) status = 'divergent-base-overlap';
  else status = 'single-writer-proven';

  return {
    status,
    authoritative: true,
    source: typeof registry.source === 'string' ? registry.source.trim().slice(0, 256) || null : null,
    counts: {
      claims: rawClaims.length,
      writerClaims: writers.length,
      readOnlyClaims,
      assumedWriterClaims,
      writerPairsChecked,
      violations: violations.length,
      unknownBase: unknownBase.length,
      divergentBaseOverlaps: divergentBaseOverlaps.length,
      unscopedClaims: unscopedClaims.length,
      unclaimedJobs: unclaimedJobs.length,
      registryMismatches: registryMismatches.length,
    },
    violations,
    unknownBase,
    divergentBaseOverlaps,
    unscopedClaims,
    unclaimedJobs,
    registryMismatches,
  };
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  const rawJobs = requireArray(root.jobs, 'jobs');

  const seenJobIds = new Set();
  const scopedJobs = [];
  const unverifiedJobs = [];
  let duplicateDeclarationsIgnored = 0;

  for (let i = 0; i < rawJobs.length; i += 1) {
    const jobObj = requireRecord(rawJobs[i], `jobs[${i}]`);
    const jobId = requireText(jobObj.id, `jobs[${i}].id`, 256).trim();
    if (!jobId) {
      throw new InputError(`jobs[${i}].id must be non-empty text.`);
    }
    if (seenJobIds.has(jobId)) {
      throw new InputError(`Duplicate job id: ${jobId}.`);
    }
    seenJobIds.add(jobId);

    const rawPaths = requireArray(jobObj.paths, `jobs[${i}].paths`);
    const pathMap = new Map();
    for (let j = 0; j < rawPaths.length; j += 1) {
      const norm = normalizeRepoRelativePath(rawPaths[j], `jobs[${i}].paths[${j}]`);
      const existing = pathMap.get(norm.pathKey);
      if (existing) {
        duplicateDeclarationsIgnored += 1;
        if (norm.displayPath < existing) {
          pathMap.set(norm.pathKey, norm.displayPath);
        }
      } else {
        pathMap.set(norm.pathKey, norm.displayPath);
      }
    }

    const symbolsResult = normalizeDistinctStrings(jobObj.symbols, `jobs[${i}].symbols`);
    const resourcesResult = normalizeDistinctStrings(jobObj.resources, `jobs[${i}].resources`);
    duplicateDeclarationsIgnored += symbolsResult.duplicatesIgnored + resourcesResult.duplicatesIgnored;

    let rawRepo = '';
    if (jobObj.repository !== null && jobObj.repository !== undefined) {
      rawRepo = requireText(jobObj.repository, `jobs[${i}].repository`, 1024).trim();
    }
    const repoKey = rawRepo ? normalizeRepositoryKey(rawRepo) : '';
    if (!repoKey) {
      unverifiedJobs.push({ id: jobId, reason: 'missing-repository' });
      continue;
    }

    scopedJobs.push({
      id: jobId,
      repository: rawRepo,
      repoKey,
      paths: pathMap,
      symbols: new Set(symbolsResult.values),
      resources: new Set(resourcesResult.values),
    });
  }

  scopedJobs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  unverifiedJobs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const jobsByRepo = new Map();
  for (const job of scopedJobs) {
    let bucket = jobsByRepo.get(job.repoKey);
    if (!bucket) {
      bucket = { repoKey: job.repoKey, repositoryNames: new Set(), jobs: [] };
      jobsByRepo.set(job.repoKey, bucket);
    }
    bucket.repositoryNames.add(job.repository);
    bucket.jobs.push(job);
  }

  const repoKeys = [...jobsByRepo.keys()].sort();
  const collisions = [];
  let pairsChecked = 0;
  let pathCollisionPairs = 0;
  let ancestorCollisionPairs = 0;
  let symbolCollisionPairs = 0;
  let resourceCollisionPairs = 0;

  for (const repoKey of repoKeys) {
    const bucket = jobsByRepo.get(repoKey);
    const canonicalRepository = [...bucket.repositoryNames].sort()[0];
    const repoJobs = bucket.jobs;

    for (let i = 0; i < repoJobs.length; i += 1) {
      for (let j = i + 1; j < repoJobs.length; j += 1) {
        pairsChecked += 1;
        const left = repoJobs[i];
        const right = repoJobs[j];

        const exactPaths = [];
        const ancestorPaths = [];
        const leftKeys = [...left.paths.keys()].sort();
        const rightKeys = [...right.paths.keys()].sort();

        for (const lKey of leftKeys) {
          if (right.paths.has(lKey)) {
            exactPaths.push({
              pathKey: lKey,
              leftPath: left.paths.get(lKey),
              rightPath: right.paths.get(lKey),
            });
          }
          for (const rKey of rightKeys) {
            if (isAncestorPath(lKey, rKey)) {
              ancestorPaths.push({
                ancestorJobId: left.id,
                ancestorPath: left.paths.get(lKey),
                descendantJobId: right.id,
                descendantPath: right.paths.get(rKey),
              });
            } else if (isAncestorPath(rKey, lKey)) {
              ancestorPaths.push({
                ancestorJobId: right.id,
                ancestorPath: right.paths.get(rKey),
                descendantJobId: left.id,
                descendantPath: left.paths.get(lKey),
              });
            }
          }
        }

        const sharedSymbols = [...left.symbols].filter(s => right.symbols.has(s)).sort();
        const sharedResources = [...left.resources].filter(r => right.resources.has(r)).sort();

        const kinds = [];
        if (exactPaths.length > 0) {
          kinds.push('path');
          pathCollisionPairs += 1;
        }
        if (ancestorPaths.length > 0) {
          kinds.push('ancestor-path');
          ancestorCollisionPairs += 1;
        }
        if (sharedSymbols.length > 0) {
          kinds.push('symbol');
          symbolCollisionPairs += 1;
        }
        if (sharedResources.length > 0) {
          kinds.push('resource');
          resourceCollisionPairs += 1;
        }

        if (kinds.length > 0) {
          collisions.push({
            repository: canonicalRepository,
            repositoryKey: repoKey,
            jobs: [left.id, right.id],
            kinds,
            paths: exactPaths,
            ancestorPaths,
            symbols: sharedSymbols,
            resources: sharedResources,
          });
        }
      }
    }
  }

  const singleWriterProof =
    root.registry !== undefined && root.registry !== null
      ? analyzeRegistry(root.registry, scopedJobs, unverifiedJobs)
      : null;

  let status =
    collisions.length > 0
      ? 'collision'
      : unverifiedJobs.length > 0
        ? 'unknown'
        : 'clear';
  if (singleWriterProof && singleWriterProof.status === 'violation') status = 'collision';

  let summary =
    `Checked ${rawJobs.length} job(s) across ${repoKeys.length} repository scope(s): ` +
    `${collisions.length} colliding pair(s), ${unverifiedJobs.length} unverified job(s).`;
  if (singleWriterProof) {
    summary += singleWriterProof.authoritative
      ? ` Single-writer proof: ${singleWriterProof.status} ` +
        `(${singleWriterProof.counts.violations} same-base violation(s), ` +
        `${singleWriterProof.counts.unknownBase} unknown base/lineage pair(s), ` +
        `${singleWriterProof.counts.readOnlyClaims} read-only claim(s) allowed).`
      : ' Single-writer proof: not-authoritative registry ignored.';
  }

  return {
    summary,
    status,
    ...(singleWriterProof ? { singleWriterProof } : {}),
    counts: {
      jobs: rawJobs.length,
      repositories: repoKeys.length,
      pairsChecked,
      collidingPairs: collisions.length,
      pathCollisions: pathCollisionPairs,
      ancestorCollisions: ancestorCollisionPairs,
      symbolCollisions: symbolCollisionPairs,
      resourceCollisions: resourceCollisionPairs,
      unverifiedJobs: unverifiedJobs.length,
      duplicateDeclarationsIgnored,
    },
    collisions,
    unverifiedJobs,
  };
}
