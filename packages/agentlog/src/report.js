export function formatInt(n) {
  return Math.round(Number(n) || 0).toLocaleString("en-US");
}

export function formatPct(pct) {
  const v = Number(pct) || 0;
  return `${v.toFixed(1)}%`;
}

export function formatUsd(usd) {
  const v = Number(usd) || 0;
  if (v === 0) return "$0.00";
  if (v > 0 && v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(2)}`;
}

const GROUP_LABELS = {
  project: "Project",
  harness: "Harness",
  model: "Model",
  day: "Day",
};

export function formatReportTable(report) {
  const groupHeader = GROUP_LABELS[report.by] || "Group";
  const windowDesc = report.days > 0 ? `last ${report.days} day(s)` : "all time";
  const filterDesc = report.loopsOnly ? ", loops only" : "";
  const title = `agentlog report (${windowDesc}, by ${report.by}${filterDesc})`;

  const columns = [
    { key: "label", header: groupHeader, align: "left" },
    { key: "sessions", header: "Sessions", align: "right" },
    { key: "input", header: "Input", align: "right" },
    { key: "output", header: "Output", align: "right" },
    { key: "cached", header: "Cached", align: "right" },
    { key: "cacheHit", header: "Cache Hit %", align: "right" },
    { key: "estUsd", header: "Est. USD", align: "right" },
    { key: "loops", header: "Loops", align: "right" },
  ];

  if (report.rows.length === 0) {
    return `${title}\nNo sessions found matching the selected filters.`;
  }

  const formattedRows = report.rows.map((r) => ({
    label: r.key,
    sessions: formatInt(r.sessions),
    input: formatInt(r.inputTokens),
    output: formatInt(r.outputTokens),
    cached: formatInt(r.cachedTokens),
    cacheHit: formatPct(r.cacheHitPct),
    estUsd: formatUsd(r.estUsd),
    loops: formatInt(r.loopCount),
  }));

  const totalRow = {
    label: "TOTAL",
    sessions: formatInt(report.totals.sessions),
    input: formatInt(report.totals.inputTokens),
    output: formatInt(report.totals.outputTokens),
    cached: formatInt(report.totals.cachedTokens),
    cacheHit: formatPct(report.totals.cacheHitPct),
    estUsd: formatUsd(report.totals.estUsd),
    loops: formatInt(report.totals.loopCount),
  };

  const widths = columns.map((col) => {
    let maxLen = col.header.length;
    for (const row of formattedRows) {
      if (row[col.key].length > maxLen) maxLen = row[col.key].length;
    }
    if (totalRow[col.key].length > maxLen) maxLen = totalRow[col.key].length;
    return maxLen;
  });

  const renderRow = (rowObj) =>
    columns
      .map((col, idx) =>
        col.align === "right"
          ? rowObj[col.key].padStart(widths[idx])
          : rowObj[col.key].padEnd(widths[idx])
      )
      .join("  ");

  const headerObj = Object.fromEntries(columns.map((c) => [c.key, c.header]));
  const headerLine = renderRow(headerObj);
  const dividerLine = widths.map((w) => "-".repeat(w)).join("  ");

  const lines = [title, "", headerLine, dividerLine];
  for (const r of formattedRows) {
    lines.push(renderRow(r));
  }
  lines.push(dividerLine);
  lines.push(renderRow(totalRow));

  if (report.kvdiff && report.kvdiff.importedSessions > 0) {
    lines.push("");
    lines.push(
      `kvdiff summary: ${formatInt(report.kvdiff.importedSessions)} session(s), avg hit ${formatPct(
        report.kvdiff.avgCacheHitPct
      )}, wasted ${formatUsd(report.kvdiff.totalWastedUsd)}`
    );
  }

  return lines.join("\n");
}
