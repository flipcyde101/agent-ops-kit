import { validateFlatReceipt } from './ingest.js';

const MICROS_PER_USD = 1_000_000n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function safeNumber(n) {
  if (n > MAX_SAFE) throw new Error('A ledger total exceeds the safe-integer range.');
  return Number(n);
}

export function formatMicrosAsUsd(micros) {
  if (micros === null) return 'unavailable';
  if (!Number.isSafeInteger(micros)) throw new Error('Monetary micros value must be a safe integer.');
  const sign = micros < 0 ? '-' : '';
  const amount = BigInt(Math.abs(micros));
  const digits = String(amount % MICROS_PER_USD).padStart(6, '0');
  const fraction = digits.slice(0, 4) + digits.slice(4).replace(/0+$/, '');
  return sign + '$' + (amount / MICROS_PER_USD) + '.' + fraction;
}

function summarizeCache(events) {
  const byTool = new Map();
  const breakReasons = new Map();
  let cacheHits = 0;
  let cacheMisses = 0;
  let savedTokensTotal = 0n;
  let savedTokensObserved = 0;

  for (const event of events) {
    const tool = typeof event.tool === 'string' && event.tool.trim() ? event.tool.trim() : 'unknown';
    const counts = byTool.get(tool) ?? { tool, requests: 0, hits: 0, misses: 0, unknown: 0, savedTokens: 0n, savedTokensObserved: 0 };
    counts.requests += 1;
    if (event.cacheHit === true) {
      cacheHits += 1;
      counts.hits += 1;
    } else if (event.cacheHit === false) {
      cacheMisses += 1;
      counts.misses += 1;
      if (typeof event.breakReason === 'string' && event.breakReason.trim()) {
        const reason = event.breakReason.trim();
        breakReasons.set(reason, (breakReasons.get(reason) ?? 0) + 1);
      }
    } else {
      counts.unknown += 1;
    }
    if (Number.isSafeInteger(event.savedTokens) && event.savedTokens >= 0) {
      const saved = BigInt(event.savedTokens);
      counts.savedTokens += saved;
      counts.savedTokensObserved += 1;
      savedTokensTotal += saved;
      savedTokensObserved += 1;
    }
    byTool.set(tool, counts);
  }

  const measured = cacheHits + cacheMisses;
  return {
    totalRequests: events.length,
    cacheHits,
    cacheMisses,
    cacheUnknown: events.length - measured,
    hitRatePct: measured ? Math.round((cacheHits * 1000) / measured) / 10 : null,
    savedTokensTotal: savedTokensObserved ? safeNumber(savedTokensTotal) : null,
    savedTokensUnknown: events.length - savedTokensObserved,
    byTool: [...byTool.keys()].sort().map((key) => {
      const counts = byTool.get(key);
      return {
        ...counts,
        savedTokens: counts.savedTokensObserved ? safeNumber(counts.savedTokens) : null,
        savedTokensUnknown: counts.requests - counts.savedTokensObserved
      };
    }),
    topBreaks: [...breakReasons.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1))
  };
}

function summarizeSpend(receipts, rejected, creditMicros, termDays, daysElapsed) {
  const byProvider = new Map();
  const seenRuns = new Set();
  let total = 0n;
  let receiptCount = 0;

  for (const receipt of receipts) {
    const reason = validateFlatReceipt(receipt);
    if (reason) {
      rejected.push(reason);
      continue;
    }
    const id = typeof receipt.runId === 'string' ? receipt.runId.trim() : '';
    if (id && seenRuns.has(id)) {
      rejected.push('duplicate-run-id');
      continue;
    }
    if (id) seenRuns.add(id);
    const amount = BigInt(receipt.costMicros);
    const provider = typeof receipt.provider === 'string' && receipt.provider.trim() ? receipt.provider.trim() : 'unspecified';
    const tally = byProvider.get(provider) ?? { provider, runs: 0, spendMicros: 0n };
    tally.runs += 1;
    tally.spendMicros += amount;
    byProvider.set(provider, tally);
    total += amount;
    receiptCount += 1;
  }

  const days = BigInt(daysElapsed);
  const term = BigInt(termDays);
  const credit = BigInt(creditMicros);
  const complete = receiptCount > 0 && rejected.length === 0;
  const termNumerator = total * term;
  const totalSpendMicros = receiptCount ? safeNumber(total) : null;
  const targetSpendMicros = credit > 0n ? safeNumber((credit * days) / term) : null;
  const remainingCreditMicros = complete && credit > 0n ? safeNumber(total < credit ? credit - total : 0n) : null;
  const dailyBurnMicros = complete ? safeNumber(total / days) : null;
  const projectedTermSpendMicros = complete ? safeNumber(termNumerator / days) : null;

  let paceStatus = 'NO_BUDGET_SET';
  if (credit > 0n) {
    if (rejected.length) paceStatus = 'INCOMPLETE_RECEIPTS';
    else if (!receiptCount) paceStatus = 'NO_RECEIPT_DATA';
    else if (termNumerator * 100n > credit * days * 115n) paceStatus = 'ALERT';
    else if (termNumerator > credit * days) paceStatus = 'WATCH';
    else paceStatus = 'ON_PACE';
  }

  return {
    receiptCount,
    totalSpendMicros,
    totalSpendUsd: formatMicrosAsUsd(totalSpendMicros),
    creditMicros,
    remainingCreditMicros,
    remainingCreditUsd: formatMicrosAsUsd(remainingCreditMicros),
    termDays,
    daysElapsed,
    targetSpendMicros,
    targetSpendUsd: formatMicrosAsUsd(targetSpendMicros),
    dailyBurnMicros,
    dailyBurnUsd: formatMicrosAsUsd(dailyBurnMicros),
    projectedTermSpendMicros,
    projectedTermSpendUsd: formatMicrosAsUsd(projectedTermSpendMicros),
    paceStatus,
    byProvider: [...byProvider.keys()].sort().map((key) => {
      const tally = byProvider.get(key);
      return { ...tally, spendMicros: safeNumber(tally.spendMicros) };
    })
  };
}

function describeRejected(reasons) {
  const counts = new Map();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return { count: reasons.length, reasons: Object.fromEntries([...counts.keys()].sort().map((reason) => [reason, counts.get(reason)])) };
}

export function computeLedgerSummary({
  kvdiffEvents = [],
  receipts = [],
  rejectedEvents = [],
  rejectedReceipts = [],
  creditMicros = 0,
  termDays = 90,
  daysElapsed = 1,
  timestamp = null
}) {
  if (!Number.isSafeInteger(creditMicros) || creditMicros < 0 || !Number.isSafeInteger(termDays) || termDays < 1
    || !Number.isSafeInteger(daysElapsed) || daysElapsed < 1 || daysElapsed > termDays) {
    throw new Error('Invalid credit window or budget.');
  }

  const receiptProblems = [...rejectedReceipts];
  const cache = summarizeCache(kvdiffEvents);
  const spend = summarizeSpend(receipts, receiptProblems, creditMicros, termDays, daysElapsed);

  return {
    schemaVersion: 1,
    ...(timestamp ? { timestamp } : {}),
    inputQuality: {
      cache: describeRejected(rejectedEvents),
      receipts: describeRejected(receiptProblems)
    },
    cache,
    spend
  };
}
