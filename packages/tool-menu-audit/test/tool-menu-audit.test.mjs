import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/tool-menu-audit.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/tool-menu-audit.json', import.meta.url));

test('acceptance: large uncalled definition contributes UTF-8 bytes and stays a deferral candidate', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.counts.servers, 2);
  assert.equal(result.counts.definitions, 3);
  assert.equal(result.counts.usedDefinitions, 2);
  assert.equal(result.counts.unobservedDefinitions, 1);

  const repoServer = result.servers.find(s => s.id === 'repo-tools');
  assert.ok(repoServer);
  assert.equal(repoServer.usedCount, 1);
  assert.equal(repoServer.unobservedCount, 1);
  assert.equal(repoServer.used[0].name, 'read_file');
  assert.equal(repoServer.used[0].callCount, 2);
  assert.equal(repoServer.unobserved[0].name, 'bulk_export_archive');
  assert.equal(repoServer.unobserved[0].disposition, 'deferral-candidate');

  const expectedBulkBytes = Buffer.byteLength(
    JSON.stringify(fixture.catalogs[0].tools[1].schema),
    'utf8'
  );
  assert.equal(repoServer.unobservedSchemaBytes, expectedBulkBytes);
  assert.equal(
    result.bytes.totalSchemaBytes,
    result.bytes.usedSchemaBytes + result.bytes.unobservedSchemaBytes
  );
  assert.equal(result.deferralCandidates[0].name, 'bulk_export_archive');
  assert.equal(result.deferralCandidates[0].disposition, 'deferral-candidate');
});

test('measures multibyte UTF-8 schema bytes accurately and preserves missing schemas and unmatched calls', () => {
  const utf8Schema = { type: 'object', description: 'Check café metrics 🚀' };
  const expectedUtf8Bytes = Buffer.byteLength(JSON.stringify(utf8Schema), 'utf8');

  const result = analyze({
    catalogs: [
      {
        id: 'alpha',
        tools: [
          { name: 'unicode_tool', schema: utf8Schema },
          { name: 'missing_schema_tool', schema: null },
        ],
      },
    ],
    observedCalls: [
      { server: 'alpha', tool: 'unicode_tool' },
      { server: 'alpha', tool: 'ghost_tool' },
      { server: '', tool: 'orphan' },
    ],
  });

  assert.equal(result.bytes.usedSchemaBytes, expectedUtf8Bytes);
  assert.equal(result.counts.missingSchemaCount, 1);
  assert.equal(result.counts.unmatchedObservedCalls, 1);
  assert.equal(result.counts.unattributedCalls, 1);
  assert.equal(result.unmatchedObservedCalls[0].tool, 'ghost_tool');
  assert.equal(result.servers[0].unobserved[0].schemaMissing, true);
});

test('rejects duplicate server catalogs, duplicate tool names, and malformed inputs with InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ catalogs: 'bad', observedCalls: [] }), InputError);
  assert.throws(
    () =>
      analyze({
        catalogs: [
          { id: 'dup', tools: [] },
          { id: 'dup', tools: [] },
        ],
        observedCalls: [],
      }),
    InputError
  );
  assert.throws(
    () =>
      analyze({
        catalogs: [
          {
            id: 'srv',
            tools: [
              { name: 'same', schema: {} },
              { name: 'same', schema: {} },
            ],
          },
        ],
        observedCalls: [],
      }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for tool-menu-audit example', () => {
  const stdout = execFileSync(
    process.execPath,
    [cliPath, 'tool-menu-audit', '--input', examplePath, '--json'],
    { encoding: 'utf8' }
  );
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'tool-menu-audit');
  assert.equal(payload.result.counts.unobservedDefinitions, 1);
});
