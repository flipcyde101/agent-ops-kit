import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { InputError } from '../src/common.mjs';
import { analyze } from '../tools/runway-fit.mjs';

const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const examplePath = fileURLToPath(new URL('../examples/runway-fit.json', import.meta.url));

test('acceptance: 1500s job gets 600s shortfall on fresh 900s window and stale window stays unknown', () => {
  const fixture = JSON.parse(readFileSync(examplePath, 'utf8'));
  const result = analyze(fixture);

  assert.equal(result.jobSeconds, 1500);
  assert.deepEqual(result.counts, {
    routes: 4,
    fit: 1,
    shortfall: 1,
    unknown: 2,
    resetFirst: 1,
  });

  const shortfallRoute = result.routes.find(r => r.id === 'route-shortfall');
  assert.equal(shortfallRoute.status, 'shortfall');
  assert.equal(shortfallRoute.shortfallSeconds, 600);
  assert.equal(shortfallRoute.availableSeconds, 900);
  assert.equal(shortfallRoute.earliestRiskWindow.depletionInSeconds, 900);

  const staleRoute = result.routes.find(r => r.id === 'route-stale');
  assert.equal(staleRoute.status, 'unknown');
  assert.equal(staleRoute.reason, 'stale-window');
  assert.equal(staleRoute.shortfallSeconds, null);

  const resetRoute = result.routes.find(r => r.id === 'route-reset-first');
  assert.equal(resetRoute.status, 'unknown');
  assert.equal(resetRoute.resetFirst, true);
  assert.equal(resetRoute.reason, 'reset-first');
  assert.equal(resetRoute.shortfallSeconds, null);

  const fitRoute = result.routes.find(r => r.id === 'route-fit');
  assert.equal(fitRoute.status, 'fit');
  assert.equal(fitRoute.shortfallSeconds, 0);
  assert.equal(fitRoute.headroomSeconds, 900);
  assert.deepEqual(result.fittingRouteIds, ['route-fit']);
});

test('refuses false readiness when mixed route has one fresh fitting window and one stale or unsupported window', () => {
  const result = analyze({
    jobSeconds: 600,
    now: '2026-11-27T09:00:00-07:00',
    routes: [
      {
        id: 'mixed-stale',
        windows: [
          {
            state: 'fresh',
            forecast: { status: 'supported', depletionInSeconds: 1800 },
            resetInSeconds: 3600,
          },
          {
            state: 'stale',
            forecast: { status: 'supported', depletionInSeconds: 7200 },
            resetInSeconds: 86400,
          },
        ],
      },
      {
        id: 'missing-reset',
        windows: [
          {
            state: 'fresh',
            forecast: { status: 'supported', depletionInSeconds: 1800 },
            resetInSeconds: null,
          },
        ],
      },
      {
        id: 'empty-windows',
        windows: [],
      },
    ],
  });

  assert.equal(result.counts.fit, 0);
  assert.equal(result.routes[0].status, 'unknown');
  assert.equal(result.routes[0].reason, 'stale-window');
  assert.equal(result.routes[1].status, 'unknown');
  assert.equal(result.routes[1].reason, 'missing-reset');
  assert.equal(result.routes[2].status, 'unknown');
  assert.equal(result.routes[2].reason, 'no-windows');
});

test('preserves reset-first uncertainty across multiple windows and deduplicates repeated window snapshots', () => {
  const result = analyze({
    jobSeconds: 1500,
    now: '2026-11-27T16:00:00Z',
    routes: [
      {
        id: 'multi-window-reset-first',
        windows: [
          {
            state: 'fresh',
            forecast: { status: 'supported', depletionInSeconds: 2400 },
            resetInSeconds: 3600,
          },
          {
            state: 'fresh',
            forecast: { status: 'supported', depletionInSeconds: 2400 },
            resetInSeconds: 3600,
          },
          {
            state: 'fresh',
            forecast: { status: 'supported', depletionInSeconds: 2000 },
            resetInSeconds: 500,
          },
        ],
      },
    ],
  });

  const route = result.routes[0];
  assert.equal(route.status, 'unknown');
  assert.equal(route.resetFirst, true);
  assert.equal(route.duplicateWindowsIgnored, 1);
  assert.equal(route.windows.length, 2);
});

test('supports Provider Usage adapter window fields including estimated status, pool/window selectors, estimate_elapsed, and validUntil', () => {
  const result = analyze({
    jobSeconds: 1500,
    now: '2026-11-27T12:00:00.000Z',
    routes: [
      {
        id: 'carbon-1',
        windows: [
          {
            pool: 'gemini',
            window: 'five-hour',
            state: 'fresh',
            source: 'fixture',
            observedAt: '2026-11-27T11:59:00.000Z',
            forecast: {
              status: 'estimated',
              depletionInSeconds: 2000,
              validUntil: '2026-11-27T12:30:00.000Z',
            },
            resetInSeconds: 18000,
          },
          {
            pool: 'claude',
            window: 'five-hour',
            state: 'fresh',
            source: 'fixture',
            observedAt: '2026-11-27T11:59:00.000Z',
            forecast: {
              status: 'estimated',
              depletionInSeconds: 2000,
              validUntil: '2026-11-27T12:30:00.000Z',
            },
            resetInSeconds: 18000,
          },
        ],
      },
      {
        id: 'elapsed-route',
        windows: [
          {
            pool: 'gemini',
            window: 'five-hour',
            state: 'fresh',
            observedAt: '2026-11-27T11:59:00.000Z',
            forecast: { status: 'estimate_elapsed' },
            resetInSeconds: 18000,
          },
        ],
      },
      {
        id: 'expired-forecast-route',
        windows: [
          {
            pool: 'gemini',
            window: 'five-hour',
            state: 'fresh',
            observedAt: '2026-11-27T11:59:00.000Z',
            forecast: {
              status: 'estimated',
              depletionInSeconds: 5000,
              validUntil: '2026-11-27T11:59:30.000Z',
            },
            resetInSeconds: 18000,
          },
        ],
      },
    ],
  });

  assert.equal(result.routes[0].status, 'fit');
  assert.equal(result.routes[0].windows.length, 2);
  assert.equal(result.routes[0].duplicateWindowsIgnored, 0);
  assert.equal(result.routes[1].status, 'unknown');
  assert.equal(result.routes[1].reason, 'unsupported-forecast');
  assert.equal(result.routes[2].status, 'unknown');
  assert.equal(result.routes[2].reason, 'expired-forecast');
});

test('rejects malformed inputs and duplicate route IDs with InputError', () => {
  assert.throws(() => analyze(null), InputError);
  assert.throws(() => analyze({ jobSeconds: 0, now: '2026-11-27T16:00:00Z', routes: [] }), InputError);
  assert.throws(() => analyze({ jobSeconds: 300, now: '2026-11-27T16:00:00', routes: [] }), InputError);
  assert.throws(() => analyze({ jobSeconds: 300, now: '2026-02-30T16:00:00Z', routes: [] }), InputError);
  assert.throws(
    () =>
      analyze({
        jobSeconds: 300,
        now: '2026-11-27T16:00:00Z',
        routes: [
          { id: 'dup', windows: [] },
          { id: 'dup', windows: [] },
        ],
      }),
    InputError
  );
  assert.throws(
    () =>
      analyze({
        jobSeconds: 300,
        now: '2026-11-27T16:00:00Z',
        routes: [
          {
            id: 'neg',
            windows: [
              {
                state: 'fresh',
                forecast: { status: 'supported', depletionInSeconds: -1 },
                resetInSeconds: 600,
              },
            ],
          },
        ],
      }),
    InputError
  );
});

test('cli end-to-end returns versioned JSON for runway-fit example', () => {
  const stdout = execFileSync(process.execPath, [cliPath, 'runway-fit', '--input', examplePath, '--json'], {
    encoding: 'utf8',
  });
  const payload = JSON.parse(stdout);
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.tool, 'runway-fit');
  assert.equal(payload.result.counts.shortfall, 1);
});
