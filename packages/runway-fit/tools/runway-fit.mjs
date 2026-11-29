import { InputError, requireArray, requireRecord, requireText } from '../src/common.mjs';

const ISO_OFFSET_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i;

const ESTIMATE_STATUSES = new Set(['estimated', 'supported', 'projected', 'exhausted']);

function parseExplicitTimestamp(value, name) {
  const text = requireText(value, name, 128).trim();
  const match = ISO_OFFSET_RE.exec(text);
  if (!match) {
    throw new InputError(name + ' must be an ISO-8601 timestamp with explicit UTC or numeric offset.');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracRaw = match[7] || '';
  const zoneRaw = match[8];

  if (month < 1 || month > 12) throw new InputError(name + ' has an out-of-range month.');
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > maxDay) throw new InputError(name + ' has an out-of-range day.');
  if (hour > 23 || minute > 59 || second > 59) throw new InputError(name + ' has an out-of-range time.');

  const ms = fracRaw ? Number(fracRaw.slice(0, 3).padEnd(3, '0')) : 0;
  let offsetMinutes = 0;
  if (zoneRaw.toUpperCase() !== 'Z') {
    const sign = zoneRaw[0] === '-' ? -1 : 1;
    const digits = zoneRaw.slice(1).replace(':', '');
    const offHours = Number(digits.slice(0, 2));
    const offMins = Number(digits.slice(2, 4));
    if (offHours > 23 || offMins > 59) throw new InputError(name + ' has an invalid UTC offset.');
    offsetMinutes = sign * (offHours * 60 + offMins);
  }

  const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  return { epochMs, iso: new Date(epochMs).toISOString() };
}

function validateNonNegativeNumberOrNull(value, name) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new InputError(name + ' must be a non-negative finite number or null.');
  }
  return value;
}

function evaluateWindow(rawWindow, index, routeLabel, jobSeconds, nowMs) {
  const win = requireRecord(rawWindow, `${routeLabel}.windows[${index}]`);
  const pool = win.pool === null || win.pool === undefined
    ? null
    : requireText(win.pool, `${routeLabel}.windows[${index}].pool`, 120).trim() || null;
  const windowName = win.window === null || win.window === undefined
    ? null
    : requireText(win.window, `${routeLabel}.windows[${index}].window`, 120).trim() || null;
  const rawState = win.state === null || win.state === undefined
    ? ''
    : requireText(win.state, `${routeLabel}.windows[${index}].state`, 64).trim().toLowerCase();

  const resetInSeconds = validateNonNegativeNumberOrNull(
    win.resetInSeconds,
    `${routeLabel}.windows[${index}].resetInSeconds`
  );

  let observedAgeSeconds = null;
  let timestampStale = false;
  let timestampMissing = false;
  if ('observedAt' in win) {
    if (win.observedAt === null || win.observedAt === undefined || win.observedAt === '') {
      if (rawState === 'fresh') timestampMissing = true;
    } else {
      const obs = parseExplicitTimestamp(win.observedAt, `${routeLabel}.windows[${index}].observedAt`);
      if (obs.epochMs > nowMs) {
        timestampStale = true;
      } else {
        observedAgeSeconds = (nowMs - obs.epochMs) / 1000;
      }
    }
  }
  if ('maxAgeSeconds' in win && win.maxAgeSeconds !== null && win.maxAgeSeconds !== undefined) {
    const maxAge = validateNonNegativeNumberOrNull(
      win.maxAgeSeconds,
      `${routeLabel}.windows[${index}].maxAgeSeconds`
    );
    if (observedAgeSeconds === null || observedAgeSeconds > maxAge) {
      timestampStale = true;
    }
  }

  let forecastStatus = null;
  let depletionInSeconds = null;
  let forecastExpired = false;
  if (win.forecast !== null && win.forecast !== undefined) {
    const forecast = requireRecord(win.forecast, `${routeLabel}.windows[${index}].forecast`);
    if (forecast.status !== null && forecast.status !== undefined) {
      forecastStatus = requireText(
        forecast.status,
        `${routeLabel}.windows[${index}].forecast.status`,
        64
      ).trim().toLowerCase();
    }
    depletionInSeconds = validateNonNegativeNumberOrNull(
      forecast.depletionInSeconds,
      `${routeLabel}.windows[${index}].forecast.depletionInSeconds`
    );
    if (forecastStatus === 'exhausted') {
      depletionInSeconds = depletionInSeconds === null || depletionInSeconds === 0 ? 0 : null;
    }
    if (forecast.validUntil !== null && forecast.validUntil !== undefined && forecast.validUntil !== '') {
      const validUntilParsed = parseExplicitTimestamp(
        forecast.validUntil,
        `${routeLabel}.windows[${index}].forecast.validUntil`
      );
      if (validUntilParsed.epochMs <= nowMs) {
        forecastExpired = true;
      }
    }
  }

  const signature = JSON.stringify([
    pool,
    windowName,
    rawState,
    forecastStatus,
    depletionInSeconds,
    resetInSeconds,
    observedAgeSeconds,
    forecastExpired,
    timestampMissing,
    timestampStale,
  ]);

  const baseFields = {
    index,
    pool,
    window: windowName,
    state: rawState || 'missing',
    forecastStatus,
    depletionInSeconds,
    resetInSeconds,
    signature,
  };

  if (timestampMissing) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: 'missing-window-timestamp',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  if (rawState !== 'fresh' || timestampStale) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: rawState === 'stale' || timestampStale ? 'stale-window' : 'unverified-window-state',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  if (resetInSeconds === null) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: 'missing-reset',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  if (!forecastStatus) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: 'missing-forecast',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  if (forecastExpired) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: 'expired-forecast',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  if (!ESTIMATE_STATUSES.has(forecastStatus) || depletionInSeconds === null) {
    return {
      ...baseFields,
      supported: false,
      status: 'unknown',
      reason: 'unsupported-forecast',
      resetFirst: false,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds: null,
    };
  }

  const riskInSeconds = Math.min(depletionInSeconds, resetInSeconds);
  if (resetInSeconds < jobSeconds && resetInSeconds <= depletionInSeconds) {
    return {
      ...baseFields,
      supported: true,
      status: 'unknown',
      reason: 'reset-first',
      resetFirst: true,
      shortfallSeconds: null,
      headroomSeconds: null,
      riskInSeconds,
    };
  }

  if (depletionInSeconds < jobSeconds) {
    return {
      ...baseFields,
      supported: true,
      status: 'shortfall',
      reason: 'quota-shortfall',
      resetFirst: false,
      shortfallSeconds: jobSeconds - depletionInSeconds,
      headroomSeconds: null,
      riskInSeconds,
    };
  }

  return {
    ...baseFields,
    supported: true,
    status: 'fit',
    reason: 'supported-fit',
    resetFirst: false,
    shortfallSeconds: 0,
    headroomSeconds: depletionInSeconds - jobSeconds,
    riskInSeconds,
  };
}

function compareSupportedWindows(a, b) {
  const aRisk = a.riskInSeconds ?? Number.POSITIVE_INFINITY;
  const bRisk = b.riskInSeconds ?? Number.POSITIVE_INFINITY;
  if (aRisk !== bRisk) return aRisk - bRisk;
  const aDep = a.depletionInSeconds ?? Number.POSITIVE_INFINITY;
  const bDep = b.depletionInSeconds ?? Number.POSITIVE_INFINITY;
  if (aDep !== bDep) return aDep - bDep;
  const aReset = a.resetInSeconds ?? Number.POSITIVE_INFINITY;
  const bReset = b.resetInSeconds ?? Number.POSITIVE_INFINITY;
  if (aReset !== bReset) return aReset - bReset;
  return a.index - b.index;
}

function formatWindowSummary(win) {
  if (!win) return null;
  const out = {
    index: win.index,
    state: win.state,
    forecastStatus: win.forecastStatus,
    depletionInSeconds: win.depletionInSeconds,
    resetInSeconds: win.resetInSeconds,
    riskInSeconds: win.riskInSeconds,
    status: win.status,
    reason: win.reason,
    resetFirst: win.resetFirst,
  };
  if (win.pool !== null) out.pool = win.pool;
  if (win.window !== null) out.window = win.window;
  return out;
}

export function analyze(input) {
  const root = requireRecord(input, 'input');
  if (typeof root.jobSeconds !== 'number' || !Number.isFinite(root.jobSeconds) || root.jobSeconds <= 0) {
    throw new InputError('jobSeconds must be a positive finite number.');
  }
  const jobSeconds = root.jobSeconds;
  const nowParsed = parseExplicitTimestamp(root.now, 'now');
  const rawRoutes = requireArray(root.routes, 'routes');

  const seenRouteIds = new Set();
  const routes = [];
  let fitCount = 0;
  let shortfallCount = 0;
  let unknownCount = 0;
  let resetFirstCount = 0;

  for (let i = 0; i < rawRoutes.length; i += 1) {
    const routeObj = requireRecord(rawRoutes[i], `routes[${i}]`);
    const routeId = requireText(routeObj.id, `routes[${i}].id`, 256).trim();
    if (!routeId) {
      throw new InputError(`routes[${i}].id must be non-empty text.`);
    }
    if (seenRouteIds.has(routeId)) {
      throw new InputError(`Duplicate route id: ${routeId}.`);
    }
    seenRouteIds.add(routeId);

    const rawWindows = requireArray(routeObj.windows, `routes[${i}].windows`);
    const seenSignatures = new Set();
    const evaluatedWindows = [];
    let duplicateWindowsIgnored = 0;

    for (let j = 0; j < rawWindows.length; j += 1) {
      const evaluated = evaluateWindow(rawWindows[j], j, `routes[${i}]`, jobSeconds, nowParsed.epochMs);
      if (seenSignatures.has(evaluated.signature)) {
        duplicateWindowsIgnored += 1;
        continue;
      }
      seenSignatures.add(evaluated.signature);
      evaluatedWindows.push(evaluated);
    }

    const supportedWindows = evaluatedWindows.filter(w => w.supported).sort(compareSupportedWindows);
    const earliestSupported = supportedWindows[0] || null;
    const shortfallWindows = supportedWindows
      .filter(w => w.status === 'shortfall')
      .sort((a, b) => (a.depletionInSeconds - b.depletionInSeconds) || (a.index - b.index));
    const unknownWindows = evaluatedWindows.filter(w => w.status === 'unknown');
    const resetFirstWindows = unknownWindows
      .filter(w => w.resetFirst)
      .sort(compareSupportedWindows);

    let status;
    let reason;
    let shortfallSeconds = null;
    let headroomSeconds = null;
    let availableSeconds = null;
    let resetFirst = false;
    let governingWindow = earliestSupported;

    if (evaluatedWindows.length === 0) {
      status = 'unknown';
      reason = 'no-windows';
      governingWindow = null;
      unknownCount += 1;
    } else if (shortfallWindows.length > 0) {
      governingWindow = shortfallWindows[0];
      status = 'shortfall';
      reason = 'quota-shortfall';
      shortfallSeconds = governingWindow.shortfallSeconds;
      availableSeconds = governingWindow.depletionInSeconds;
      shortfallCount += 1;
    } else if (unknownWindows.length > 0) {
      status = 'unknown';
      if (resetFirstWindows.length > 0) {
        governingWindow = resetFirstWindows[0];
        reason = 'reset-first';
        resetFirst = true;
        resetFirstCount += 1;
      } else {
        governingWindow = unknownWindows[0];
        reason = governingWindow.reason;
      }
      unknownCount += 1;
    } else {
      governingWindow = earliestSupported;
      status = 'fit';
      reason = 'supported-fit';
      shortfallSeconds = 0;
      headroomSeconds = governingWindow ? governingWindow.headroomSeconds : null;
      availableSeconds = governingWindow ? governingWindow.depletionInSeconds : null;
      fitCount += 1;
    }

    routes.push({
      id: routeId,
      status,
      reason,
      shortfallSeconds,
      headroomSeconds,
      availableSeconds,
      resetFirst,
      duplicateWindowsIgnored,
      earliestRiskWindow: formatWindowSummary(governingWindow),
      windows: evaluatedWindows.map(formatWindowSummary),
    });
  }

  const fittingRouteIds = routes.filter(r => r.status === 'fit').map(r => r.id);
  const summary =
    routes.length === 0
      ? `No routes supplied for ${jobSeconds}s job at ${nowParsed.iso}.`
      : `Evaluated ${routes.length} route(s) for ${jobSeconds}s job: ${fitCount} fit, ${shortfallCount} shortfall, ${unknownCount} unknown.`;

  return {
    summary,
    jobSeconds,
    now: nowParsed.iso,
    counts: {
      routes: routes.length,
      fit: fitCount,
      shortfall: shortfallCount,
      unknown: unknownCount,
      resetFirst: resetFirstCount,
    },
    fittingRouteIds,
    routes,
  };
}
