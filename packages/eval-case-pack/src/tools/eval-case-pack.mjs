import { FixtureInputError } from '../contract.mjs';
import { createHash } from 'node:crypto';

export const description =
  'Build a versioned public eval case packet and a verifiable digest of a separate private grader manifest, without leaking grader data.';

export const usage =
  'Supply schemaVersion 1 JSON with packId, packVersion 1, cases[{caseId, prompt, source, candidateConstraints, fixtureIds, graderManifestId}] and an optional privateGrader plus expectedPrivateManifestDigest.';

// Compatible with commitbench MinedTask (read-only source, commit 271ebf6c9fea3b9f67d46d11e59e8343ce6e8d39,
// src/types.ts and src/git/miner.ts loadTasksFile): public caseId maps to MinedTask.id, source.baseSha to
// baseSha and the sanitized prompt to problemStatement. The private grader entry supplies fixSha, testPatch
// (as a digest here) and testFiles at grading time. This module never grades and never publishes.
const COMMITBENCH_SOURCE_PIN = '271ebf6c9fea3b9f67d46d11e59e8343ce6e8d39';

const TOP_KEYS = new Set(['schemaVersion', 'packId', 'packVersion', 'cases', 'privateGrader', 'expectedPrivateManifestDigest']);
const CASE_KEYS = new Set(['caseId', 'prompt', 'source', 'candidateConstraints', 'fixtureIds', 'graderManifestId']);
const SOURCE_KEYS = new Set(['kind', 'baseSha', 'treeSha', 'contentSha256']);
const CONSTRAINT_KEYS = new Set(['allowedPaths', 'forbiddenPaths', 'maxChangedFiles', 'timeoutMs', 'allowNetwork']);
const PRIVATE_KEYS = new Set(['manifestId', 'salt', 'entries']);
const ENTRY_KEYS = new Set(['caseId', 'fixSha', 'testPatchSha256', 'testFiles', 'graderNotes']);

const MAX_CASES = 256;
const MAX_FIXTURES = 64;
const MAX_PATHS = 64;
const MAX_PROMPT = 8000;
const MAX_NOTES = 2000;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const GIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REL_PATH = /^[A-Za-z0-9_.*\-/]{1,200}$/;

const REDACTIONS = [
  ['secret', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['secret', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})/g],
  ['secret', /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi],
  ['url_credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@\S*/gi],
  ['secret', /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi],
  ['local_path', /\b[A-Za-z]:[\\/][^\s"'`<>|]*/g],
  ['local_path', /\\\\[A-Za-z0-9_.$-]+\\[^\s"'`<>|]*/g],
  ['local_path', /(?<![\w.:-])\/(?:Users|home|root|tmp|var|etc|mnt|private)\/[^\s"'`<>|]*/g]
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new FixtureInputError(`${label} has an unsupported field. Grader data belongs only in privateGrader.`);
    }
  }
}

function safeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID.test(value) || value.includes('..')) {
    throw new FixtureInputError(`${label} must be a safe identifier string.`);
  }
  return value;
}

function oid(value, label) {
  if (typeof value !== 'string' || !GIT_OID.test(value)) {
    throw new FixtureInputError(`${label} must be a full lowercase hex Git object id.`);
  }
  return value;
}

function relPath(value, label) {
  if (
    typeof value !== 'string' ||
    !REL_PATH.test(value) ||
    value.startsWith('/') ||
    value.split('/').some((part) => part === '..' || part === '')
  ) {
    throw new FixtureInputError(`${label} must be a safe relative path.`);
  }
  return value;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sanitizeText(raw) {
  const counts = {};
  let text = raw.replace(/\r\n?/g, '\n');
  const stripped = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (stripped !== text) counts.control_characters = text.length - stripped.length;
  text = stripped;
  for (const [kind, pattern] of REDACTIONS) {
    text = text.replace(pattern, () => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return `[redacted:${kind}]`;
    });
  }
  return { text, counts };
}

function uniqueStrings(list, label) {
  const seen = new Set();
  for (const item of list) {
    if (seen.has(item)) throw new FixtureInputError(`${label} must not contain duplicates.`);
    seen.add(item);
  }
}

function parseSource(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  assertAllowedKeys(raw, SOURCE_KEYS, label);
  if (raw.kind === 'commit') {
    const out = { kind: 'commit', baseSha: oid(raw.baseSha, `${label}.baseSha`) };
    if (raw.treeSha !== undefined) out.treeSha = oid(raw.treeSha, `${label}.treeSha`);
    if (raw.contentSha256 !== undefined) throw new FixtureInputError(`${label}.contentSha256 is not valid for a commit source.`);
    return out;
  }
  if (raw.kind === 'tree') {
    if (raw.baseSha !== undefined || raw.contentSha256 !== undefined) {
      throw new FixtureInputError(`${label} must pin only treeSha for a tree source.`);
    }
    return { kind: 'tree', treeSha: oid(raw.treeSha, `${label}.treeSha`) };
  }
  if (raw.kind === 'content') {
    if (raw.baseSha !== undefined || raw.treeSha !== undefined) {
      throw new FixtureInputError(`${label} must pin only contentSha256 for a content source.`);
    }
    if (typeof raw.contentSha256 !== 'string' || !SHA256.test(raw.contentSha256)) {
      throw new FixtureInputError(`${label}.contentSha256 must be a lowercase hex SHA-256.`);
    }
    return { kind: 'content', contentSha256: raw.contentSha256 };
  }
  throw new FixtureInputError(`${label}.kind must be commit, tree or content with a pinned digest.`);
}

function parseConstraints(raw, label) {
  if (!isPlainObject(raw)) throw new FixtureInputError(`${label} must be an object.`);
  assertAllowedKeys(raw, CONSTRAINT_KEYS, label);
  const out = {};
  for (const key of ['allowedPaths', 'forbiddenPaths']) {
    if (raw[key] === undefined) {
      out[key] = [];
      continue;
    }
    if (!Array.isArray(raw[key]) || raw[key].length > MAX_PATHS) {
      throw new FixtureInputError(`${label}.${key} must be a bounded array of relative paths.`);
    }
    out[key] = raw[key].map((item, i) => relPath(item, `${label}.${key}[${i}]`));
    uniqueStrings(out[key], `${label}.${key}`);
  }
  if (raw.maxChangedFiles !== undefined) {
    if (!Number.isInteger(raw.maxChangedFiles) || raw.maxChangedFiles < 1 || raw.maxChangedFiles > 1000) {
      throw new FixtureInputError(`${label}.maxChangedFiles must be an integer between 1 and 1000.`);
    }
  }
  out.maxChangedFiles = raw.maxChangedFiles ?? null;
  if (raw.timeoutMs !== undefined) {
    if (!Number.isInteger(raw.timeoutMs) || raw.timeoutMs < 1000 || raw.timeoutMs > 3600000) {
      throw new FixtureInputError(`${label}.timeoutMs must be an integer between 1000 and 3600000.`);
    }
  }
  out.timeoutMs = raw.timeoutMs ?? null;
  if (raw.allowNetwork !== undefined && typeof raw.allowNetwork !== 'boolean') {
    throw new FixtureInputError(`${label}.allowNetwork must be a boolean.`);
  }
  out.allowNetwork = raw.allowNetwork ?? false;
  return out;
}

function parseCases(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CASES) {
    throw new FixtureInputError('cases must be a non-empty bounded array.');
  }
  const ids = new Set();
  return raw.map((item, i) => {
    const label = `cases[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(item, CASE_KEYS, label);
    const caseId = safeId(item.caseId, `${label}.caseId`);
    if (ids.has(caseId)) throw new FixtureInputError(`${label}.caseId duplicates an earlier case.`);
    ids.add(caseId);
    if (typeof item.prompt !== 'string' || item.prompt.trim().length === 0 || item.prompt.length > MAX_PROMPT) {
      throw new FixtureInputError(`${label}.prompt must be a non-empty string of at most ${MAX_PROMPT} characters.`);
    }
    if (!Array.isArray(item.fixtureIds) || item.fixtureIds.length < 1 || item.fixtureIds.length > MAX_FIXTURES) {
      throw new FixtureInputError(`${label}.fixtureIds must be a non-empty bounded array.`);
    }
    const fixtureIds = item.fixtureIds.map((id, j) => safeId(id, `${label}.fixtureIds[${j}]`));
    uniqueStrings(fixtureIds, `${label}.fixtureIds`);
    return {
      index: i,
      caseId,
      prompt: item.prompt,
      source: parseSource(item.source, `${label}.source`),
      candidateConstraints: parseConstraints(item.candidateConstraints, `${label}.candidateConstraints`),
      fixtureIds,
      graderManifestId: safeId(item.graderManifestId, `${label}.graderManifestId`)
    };
  });
}

function parsePrivateGrader(raw) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) throw new FixtureInputError('privateGrader must be an object or null.');
  assertAllowedKeys(raw, PRIVATE_KEYS, 'privateGrader');
  const manifestId = safeId(raw.manifestId, 'privateGrader.manifestId');
  let salt = '';
  if (raw.salt !== undefined) {
    if (typeof raw.salt !== 'string' || raw.salt.length < 8 || raw.salt.length > 128) {
      throw new FixtureInputError('privateGrader.salt must be a string of 8 to 128 characters.');
    }
    salt = raw.salt;
  }
  if (!Array.isArray(raw.entries) || raw.entries.length > MAX_CASES) {
    throw new FixtureInputError('privateGrader.entries must be a bounded array.');
  }
  const ids = new Set();
  const entries = raw.entries.map((item, i) => {
    const label = `privateGrader.entries[${i}]`;
    if (!isPlainObject(item)) throw new FixtureInputError(`${label} must be an object.`);
    assertAllowedKeys(item, ENTRY_KEYS, label);
    const caseId = safeId(item.caseId, `${label}.caseId`);
    if (ids.has(caseId)) throw new FixtureInputError(`${label}.caseId duplicates an earlier entry.`);
    ids.add(caseId);
    const fixSha = item.fixSha === undefined || item.fixSha === null ? null : oid(item.fixSha, `${label}.fixSha`);
    let testPatchSha256 = null;
    if (item.testPatchSha256 !== undefined && item.testPatchSha256 !== null) {
      if (typeof item.testPatchSha256 !== 'string' || !SHA256.test(item.testPatchSha256)) {
        throw new FixtureInputError(`${label}.testPatchSha256 must be a lowercase hex SHA-256.`);
      }
      testPatchSha256 = item.testPatchSha256;
    }
    let testFiles = null;
    if (item.testFiles !== undefined && item.testFiles !== null) {
      if (!Array.isArray(item.testFiles) || item.testFiles.length > MAX_PATHS) {
        throw new FixtureInputError(`${label}.testFiles must be a bounded array of relative paths.`);
      }
      testFiles = item.testFiles.map((p, j) => relPath(p, `${label}.testFiles[${j}]`));
      uniqueStrings(testFiles, `${label}.testFiles`);
      testFiles.sort();
    }
    let graderNotes = null;
    if (item.graderNotes !== undefined && item.graderNotes !== null) {
      if (typeof item.graderNotes !== 'string' || item.graderNotes.length > MAX_NOTES) {
        throw new FixtureInputError(`${label}.graderNotes must be a bounded string.`);
      }
      graderNotes = item.graderNotes;
    }
    return { index: i, caseId, fixSha, testPatchSha256, testFiles, graderNotes };
  });
  return { manifestId, salt, entries };
}

function privateDigest(pack, grader) {
  const body = {
    manifestId: grader.manifestId,
    packId: pack,
    salt: grader.salt,
    entries: [...grader.entries]
      .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0))
      .map((e) => ({
        caseId: e.caseId,
        fixSha: e.fixSha,
        testPatchSha256: e.testPatchSha256,
        testFiles: e.testFiles,
        graderNotes: e.graderNotes
      }))
  };
  return sha256(`eval-case-pack/private-manifest/v1\n${canonical(body)}`);
}

function needlesFor(entry) {
  const needles = [];
  const add = (kind, value, min) => {
    if (typeof value === 'string' && value.length >= min) needles.push({ kind, value });
  };
  add('fixSha', entry.fixSha, 12);
  if (entry.fixSha) add('fixSha', entry.fixSha.slice(0, 12), 12);
  add('testPatchSha256', entry.testPatchSha256, 12);
  if (entry.testPatchSha256) add('testPatchSha256', entry.testPatchSha256.slice(0, 12), 12);
  for (const file of entry.testFiles ?? []) add('testFiles', file, 5);
  add('graderNotes', entry.graderNotes, 8);
  return needles;
}

export function evaluate(input) {
  if (!isPlainObject(input)) throw new FixtureInputError('Input must be a plain JSON object.');
  if (input.schemaVersion !== 1) throw new FixtureInputError('schemaVersion must be 1.');
  assertAllowedKeys(input, TOP_KEYS, 'eval-case-pack input');
  const packId = safeId(input.packId, 'packId');
  if (input.packVersion !== 1) throw new FixtureInputError('packVersion must be 1.');
  const cases = parseCases(input.cases);
  const grader = parsePrivateGrader(input.privateGrader);
  let expectedDigest = null;
  if (input.expectedPrivateManifestDigest !== undefined && input.expectedPrivateManifestDigest !== null) {
    if (typeof input.expectedPrivateManifestDigest !== 'string' || !SHA256.test(input.expectedPrivateManifestDigest)) {
      throw new FixtureInputError('expectedPrivateManifestDigest must be a lowercase hex SHA-256.');
    }
    expectedDigest = input.expectedPrivateManifestDigest;
  }

  const findings = [];
  let failing = false;
  let missing = false;
  const fail = (code, path, message) => {
    failing = true;
    findings.push({ code, path, message });
  };
  const miss = (code, path, message) => {
    missing = true;
    findings.push({ code, path, message });
  };

  const caseIds = new Set(cases.map((c) => c.caseId));
  const entryByCase = new Map();
  let manifestDigest = null;
  let digestVerification = 'not_requested';

  if (grader === null) {
    miss('GRADER_EVIDENCE_MISSING', 'privateGrader', 'No private grader manifest was supplied; grader evidence is missing, not empty.');
    if (expectedDigest !== null) {
      digestVerification = 'unverifiable';
    }
  } else {
    for (const entry of grader.entries) {
      if (!caseIds.has(entry.caseId)) {
        fail('MANIFEST_CASE_UNKNOWN', `privateGrader.entries[${entry.index}]`, 'A private grader entry names a case that is not in the pack.');
      } else {
        entryByCase.set(entry.caseId, entry);
      }
    }
    for (const c of cases) {
      if (c.graderManifestId !== grader.manifestId) {
        fail('MANIFEST_ID_MISMATCH', `cases[${c.index}].graderManifestId`, 'The case points at a different private manifest id than the one supplied.');
      }
    }
    manifestDigest = privateDigest(packId, grader);
    if (expectedDigest !== null) {
      if (expectedDigest === manifestDigest) {
        digestVerification = 'matched';
      } else {
        digestVerification = 'mismatched';
        fail('MANIFEST_DIGEST_MISMATCH', 'expectedPrivateManifestDigest', 'The supplied private manifest does not match the expected digest.');
      }
    }
  }

  const graderEvidence = [];
  for (const c of cases) {
    const entry = entryByCase.get(c.caseId);
    let state = 'missing';
    const absent = [];
    if (entry) {
      if (entry.fixSha === null) absent.push('fixSha');
      if (entry.testPatchSha256 === null) absent.push('testPatchSha256');
      if (entry.testFiles === null || entry.testFiles.length === 0) absent.push('testFiles');
      state = absent.length === 0 ? 'complete' : 'partial';
    }
    graderEvidence.push({ caseId: c.caseId, state, absentFields: absent });
    if (grader !== null && state !== 'complete') {
      miss(
        'GRADER_EVIDENCE_MISSING',
        entry ? `privateGrader.entries[${entry.index}]` : `cases[${c.index}]`,
        entry
          ? `Private grader evidence is incomplete for case ${c.caseId}: ${absent.join(', ')} absent.`
          : `No private grader entry exists for case ${c.caseId}.`
      );
    }
  }

  // Sanitize public fields, then verify no grader material survives in them.
  const redactions = [];
  const publicCases = cases.map((c) => {
    const { text, counts } = sanitizeText(c.prompt);
    if (Object.keys(counts).length > 0) redactions.push({ path: `cases[${c.index}].prompt`, counts });
    const constraints = { ...c.candidateConstraints };
    return {
      caseId: c.caseId,
      prompt: text,
      source: c.source,
      candidateConstraints: constraints,
      fixtureIds: [...c.fixtureIds],
      graderManifestId: c.graderManifestId
    };
  });

  const leakPaths = new Set();
  if (grader !== null) {
    for (const c of publicCases) {
      const index = cases.find((x) => x.caseId === c.caseId).index;
      const fields = [
        [`cases[${index}].caseId`, c.caseId],
        [`cases[${index}].prompt`, c.prompt],
        ...Object.values(c.source).map((v) => [`cases[${index}].source`, String(v)]),
        ...c.candidateConstraints.allowedPaths.map((v, j) => [`cases[${index}].candidateConstraints.allowedPaths[${j}]`, v]),
        ...c.candidateConstraints.forbiddenPaths.map((v, j) => [`cases[${index}].candidateConstraints.forbiddenPaths[${j}]`, v]),
        ...c.fixtureIds.map((v, j) => [`cases[${index}].fixtureIds[${j}]`, v])
      ];
      // Raw prompt too, so redaction cannot hide a leak that it happened to reshape.
      fields.push([`cases[${index}].prompt`, cases[index].prompt]);
      for (const entry of grader.entries) {
        for (const needle of needlesFor(entry)) {
          for (const [path, value] of fields) {
            if (value.includes(needle.value)) {
              const key = `${path}|${needle.kind}`;
              if (!leakPaths.has(key)) {
                leakPaths.add(key);
                fail('GRADER_LEAK', path, `A public field contains private grader data (${needle.kind}); the public packet is withheld.`);
              }
            }
          }
        }
      }
    }
  }
  const leaked = leakPaths.size > 0;

  let publicPacket = null;
  let publicDigest = null;
  if (!leaked) {
    publicPacket = {
      format: 'eval-case-pack/public',
      formatVersion: 1,
      packId,
      packVersion: 1,
      privateManifest: grader === null ? null : { manifestId: grader.manifestId, digest: manifestDigest },
      cases: publicCases
    };
    publicDigest = sha256(`eval-case-pack/public/v1\n${canonical(publicPacket)}`);
  }

  const status = failing ? 'fail' : missing ? 'unknown' : 'pass';
  return {
    status,
    findings,
    details: {
      packId,
      packVersion: 1,
      caseCount: cases.length,
      publicFormat: {
        withheld: leaked,
        graderDataExcluded: !leaked,
        packet: publicPacket,
        digest: publicDigest
      },
      privateManifest: {
        supplied: grader !== null,
        manifestId: grader === null ? null : grader.manifestId,
        digest: manifestDigest,
        digestVerification
      },
      graderEvidence,
      redactions,
      sources: {
        commitbench: COMMITBENCH_SOURCE_PIN,
        evidenceFlow: 'public caseId->MinedTask.id, source.baseSha->baseSha, prompt->problemStatement; private fixSha, testPatch and testFiles stay in the private manifest'
      }
    }
  };
}
