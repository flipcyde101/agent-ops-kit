import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/host-readback.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/host-readback.json', import.meta.url));

test('acceptance: failed MCP with proven CLI fallback stays distinguishable and other fixtures are ignored', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.counts.hosts, 3);
  assert.equal(result.counts.bothPass, 1);
  assert.equal(result.counts.mcpFailedCliFallback, 1);
  assert.equal(result.counts.unknown, 1);
  assert.equal(result.counts.ignoredOtherFixtureReads, 2);
  assert.deepEqual(result.ignoredFixtureIds, ['fix-unrelated-01']);

  const codex = result.hosts.find(h => h.id === 'codex-cli');
  assert.equal(codex.outcome, 'mcp-failed-cli-fallback');
  assert.equal(codex.fallbackProven, true);
  assert.equal(codex.mcp.status, 'fail');
  assert.equal(codex.cli.status, 'pass');

  const cursor = result.hosts.find(h => h.id === 'cursor-ide');
  assert.equal(cursor.outcome, 'unknown');
  assert.equal(cursor.mcp.status, 'not-observed');
  assert.equal(cursor.ignoredOtherFixtureReads, 1);
});

test('refuses unproven reads lacking observedAt and flags conflicting simultaneous reads', () => {
  const result = analyze({
    fixtureId: 'fix-1',
    hosts: [
      {
        id: 'host-a',
        reads: [
          { transport: 'mcp', fixtureId: 'fix-1', status: 'pass', observedAt: null },
        ],
      },
      {
        id: 'host-b',
        reads: [
          { transport: 'cli', fixtureId: 'fix-1', status: 'pass', observedAt: '2026-11-27T16:00:00Z' },
          { transport: 'cli', fixtureId: 'fix-1', status: 'fail', observedAt: '2026-11-27T16:00:00+00:00' },
        ],
      },
    ],
  });

  const hostA = result.hosts.find(h => h.id === 'host-a');
  assert.equal(hostA.outcome, 'unknown');
  assert.equal(hostA.mcp.proven, false);
  assert.equal(hostA.mcp.unprovenReadCount, 1);

  const hostB = result.hosts.find(h => h.id === 'host-b');
  assert.equal(hostB.cli.status, 'contradictory');
  assert.equal(hostB.cli.conflict, true);
  assert.equal(hostB.outcome, 'unknown');
});

test('rejects malformed inputs and invalid timestamps with InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ fixtureId: '  ', hosts: [] }), InputError);
  assert.throws(() => analyze({ fixtureId: 'fix-1', hosts: [{ id: '', reads: [] }] }), InputError);
  assert.throws(
    () =>
      analyze({
        fixtureId: 'fix-1',
        hosts: [
          {
            id: 'h1',
            reads: [
              {
                transport: 'mcp',
                fixtureId: 'fix-1',
                status: 'pass',
                observedAt: '2026-11-27T16:00:00',
              },
            ],
          },
        ],
      }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for host-readback example', () => {
  const stdout = execFileSync(
    process.execPath,
    [cliPath, 'host-readback', '--input', examplePath, '--json'],
    { encoding: 'utf8' }
  );
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'host-readback');
  assert.equal(payload.result.counts.mcpFailedCliFallback, 1);
});
