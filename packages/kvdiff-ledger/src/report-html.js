import { formatMicrosAsUsd } from './analytics.js';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRate(rate) {
  return rate === null ? 'unavailable' : rate + '%';
}

function formatSavedTokens(value, unknown) {
  const known = value === null ? 'unavailable' : String(value);
  return unknown ? known + ' (' + unknown + ' unknown)' : known;
}

function inputNote(summary) {
  return 'Rejected inputs: ' + summary.inputQuality.cache.count + ' cache records, ' +
    summary.inputQuality.receipts.count + ' receipt records. Spend covers accepted input only.';
}

export function renderHtmlReport(summary) {
  const toolRows = summary.cache.byTool.map((t) => {
    const measured = t.hits + t.misses;
    const rate = formatRate(measured ? Math.round((t.hits * 1000) / measured) / 10 : null);
    return `<tr><td>${escapeHtml(t.tool)}</td><td>${t.requests}</td><td>${t.hits}</td><td>${rate}</td><td>${formatSavedTokens(t.savedTokens, t.savedTokensUnknown)}</td></tr>`;
  }).join('');

  const providerRows = summary.spend.byProvider.map((p) => (
    `<tr><td>${escapeHtml(p.provider)}</td><td>${p.runs}</td><td>${escapeHtml(formatMicrosAsUsd(p.spendMicros))}</td></tr>`
  )).join('');

  const breakRows = summary.cache.topBreaks.map((b) => (
    `<tr><td>${escapeHtml(b.reason)}</td><td>${b.count}</td></tr>`
  )).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>kvdiff + Receipt Spend Ledger</title>
<style>
  body { background:#141619; color:#e6e8eb; font-family:system-ui,sans-serif; margin:2rem; }
  h1, h2 { color:#f5f7fa; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:1rem; margin:1.5rem 0; }
  .card { background:#1e2228; border:1px solid #303640; border-radius:8px; padding:1rem; }
  .label { color:#9aa4b2; font-size:0.85rem; }
  .value { font-size:1.5rem; font-weight:700; margin-top:0.25rem; color:#ffffff; }
  .alert { color:#e05252; }
  .watch { color:#eab308; }
  .ok { color:#4ade80; }
  table { width:100%; border-collapse:collapse; margin:1rem 0 2rem; background:#1e2228; }
  th, td { text-align:left; padding:0.6rem 0.8rem; border-bottom:1px solid #303640; }
  th { color:#c5ccd6; background:#252a32; }
</style>
</head>
<body>
  <h1>kvdiff + Receipt Spend Ledger</h1>
  <p>Pace Status: <strong class="${summary.spend.paceStatus === 'ALERT' ? 'alert' : summary.spend.paceStatus === 'ON_PACE' ? 'ok' : 'watch'}">${escapeHtml(summary.spend.paceStatus)}</strong> (Day ${summary.spend.daysElapsed} of ${summary.spend.termDays})</p>
  <p>${inputNote(summary)} Unknown cache outcomes: ${summary.cache.cacheUnknown}.</p>
  <div class="grid">
    <div class="card"><div class="label">Cache Hit Rate</div><div class="value">${formatRate(summary.cache.hitRatePct)}</div></div>
    <div class="card"><div class="label">Saved Tokens</div><div class="value">${formatSavedTokens(summary.cache.savedTokensTotal, summary.cache.savedTokensUnknown)}</div></div>
    <div class="card"><div class="label">Total Spend</div><div class="value">${escapeHtml(summary.spend.totalSpendUsd)}</div></div>
    <div class="card"><div class="label">Projected ${summary.spend.termDays}-Day Spend</div><div class="value">${escapeHtml(summary.spend.projectedTermSpendUsd)}</div></div>
  </div>
  <h2>Prompt Cache by Tool</h2>
  <table><thead><tr><th>Tool</th><th>Requests</th><th>Hits</th><th>Hit Rate</th><th>Saved Tokens</th></tr></thead><tbody>${toolRows || '<tr><td colspan="5">No kvdiff events</td></tr>'}</tbody></table>
  <h2>Top Cache Break Reasons</h2>
  <table><thead><tr><th>Reason</th><th>Count</th></tr></thead><tbody>${breakRows || '<tr><td colspan="2">None recorded</td></tr>'}</tbody></table>
  <h2>Spend by Provider</h2>
  <table><thead><tr><th>Provider</th><th>Runs</th><th>Spend (USD)</th></tr></thead><tbody>${providerRows || '<tr><td colspan="3">No receipts</td></tr>'}</tbody></table>
</body>
</html>
`;
}

export function renderTextReport(summary) {
  const lines = [
    `kvdiff-ledger (${summary.spend.paceStatus})`,
    `Cache: ${summary.cache.cacheHits}/${summary.cache.cacheHits + summary.cache.cacheMisses} measured hits (${formatRate(summary.cache.hitRatePct)}), ${summary.cache.cacheUnknown} unknown, saved tokens: ${formatSavedTokens(summary.cache.savedTokensTotal, summary.cache.savedTokensUnknown)}`,
    inputNote(summary),
    `Spend: ${summary.spend.totalSpendUsd} across ${summary.spend.receiptCount} receipts`,
    `Pace (Day ${summary.spend.daysElapsed}/${summary.spend.termDays}): daily=${summary.spend.dailyBurnUsd}, projected=${summary.spend.projectedTermSpendUsd}, remaining=${summary.spend.remainingCreditUsd}`
  ];
  return `${lines.join('\n')}\n`;
}
