import { lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const maximumAgeMs = 300_000;
const affirmative = new Set(['completed','passed']);

function duration(evidence) {
  if (Number.isFinite(evidence.jobSeconds) && evidence.jobSeconds > 0) {
    return {seconds:evidence.jobSeconds, source:'explicit', samples:0};
  }
  const lane = requireText(evidence.lane, 'job lane', 120);
  const ordered = requireArray(evidence.history, 'duration history').filter(row =>
    row?.lane === lane && affirmative.has(row.outcome) && Number.isFinite(row.durationSeconds) && row.durationSeconds > 0
  ).map(row => row.durationSeconds).sort((a,b) => a-b);
  if (ordered.length < 3) throw new InputError('Supply a job duration or at least three completed observations in the same lane.');
  return {seconds:ordered[Math.ceil(ordered.length * 0.9) - 1], source:'observed p90', samples:ordered.length};
}

function windowAt(window, quota, now, reportAt) {
  if (!window || !quota) return {state:'unknown'};
  const observedAt = Date.parse(quota.observedAt);
  const reset = Date.parse(window.resetsAt);
  const age = now - observedAt;
  let state = window.state === 'fresh' ? 'fresh' : window.state === 'stale' ? 'stale' : 'unknown';
  if (!Number.isFinite(age) || age < 0) state = 'unknown';
  if (age > maximumAgeMs || (Number.isFinite(reset) && reset <= now)) state = 'stale';
  let forecast = window.forecast;
  const expiry = Date.parse(forecast?.validUntil);
  if (forecast?.status === 'estimated') {
    const absolute = Date.parse(forecast.depletionAt);
    const relative = Number.isFinite(reportAt) && Number.isFinite(forecast.depletionInSeconds)
      ? reportAt + 1000 * forecast.depletionInSeconds : NaN;
    const depletion = Number.isFinite(absolute) ? absolute : relative;
    forecast = Number.isFinite(depletion) && depletion > now
      ? {...forecast,depletionInSeconds:Math.floor((depletion - now) / 1000)}
      : {status:'estimate_elapsed'};
  }
  return {state, source:quota.source ?? null, observedAt:quota.observedAt ?? null,
    forecast:forecast && state === 'fresh' && (!Number.isFinite(expiry) || expiry > now) ? forecast : null,
    resetInSeconds:Number.isFinite(reset) && reset > now ? Math.floor((reset - now)/1000) : null};
}

export function prepareRunwayInput(value) {
  const evidence = requireRecord(value);
  const providerReport = requireRecord(evidence.providerReport,'provider report');
  const reportAt = Date.parse(providerReport.asOf);
  const now = Date.parse(evidence.now ?? providerReport.asOf);
  if (!Number.isFinite(now)) throw new InputError('A valid assessment time is required.');
  const accounts = requireArray(providerReport.accounts,'provider accounts');
  const observedDuration = duration(evidence);
  const routeIds = new Set();
  const routes = requireArray(evidence.targets,'route targets').map(rawTarget => {
    const target = requireRecord(rawTarget,'route target');
    const id = requireText(target.id,'route id',120);
    if (!id.trim() || routeIds.has(id)) throw new InputError('Use unique nonempty route IDs.');
    routeIds.add(id);
    const candidates = accounts.filter(account => account?.provider === target.provider && account.account === target.account);
    const quota = candidates.length === 1 ? candidates[0].quota : null;
    const selectors = requireArray(target.windows,'required windows',64);
    if (!selectors.length) throw new InputError('Declare all required route windows.');
    return {id, windows:selectors.map(selector => {
      const bound = requireRecord(selector,'window selector');
      const pool = requireText(bound.pool,'pool',120);
      const window = requireText(bound.window,'window',120);
      const matches = Array.isArray(quota?.windows) ? quota.windows.filter(row => row?.pool === pool && row.window === window) : [];
      return {pool,window,...windowAt(matches.length === 1 ? matches[0] : null,quota,now,reportAt)};
    })};
  });
  if (!routes.length) throw new InputError('Supply at least one route target.');
  return {jobSeconds:observedDuration.seconds,now:new Date(now).toISOString(),routes,durationEvidence:observedDuration};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new InputError('Usage: node scripts/runway-input.mjs EVIDENCE.json');
    const stat = lstatSync(process.argv[2]);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2_097_152) throw new InputError('Use a regular evidence file no larger than 2 MiB.');
    const input = readFileSync(process.argv[2]);
    if (input.length > 2_097_152) throw new InputError('Evidence must be no larger than 2 MiB.');
    console.log(JSON.stringify(prepareRunwayInput(JSON.parse(input.toString('utf8').replace(/^\uFEFF/u,''))),null,2));
  } catch (error) {
    console.error(error instanceof InputError ? error.message : 'The supplied runway evidence could not be read.');
    process.exitCode = 2;
  }
}
