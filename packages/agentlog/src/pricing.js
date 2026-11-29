const ZERO_RATES = Object.freeze({
  inputPer1M: 0,
  cacheReadPer1M: 0,
  cacheWritePer1M: 0,
  outputPer1M: 0,
});

const CLAUDE_SONNET_RATES = Object.freeze({
  inputPer1M: 3.0,
  cacheReadPer1M: 0.3,
  cacheWritePer1M: 3.75,
  outputPer1M: 15.0,
});

const CODEX_DEFAULT_RATES = Object.freeze({
  inputPer1M: 2.0,
  cacheReadPer1M: 0.5,
  cacheWritePer1M: 2.0,
  outputPer1M: 8.0,
});

const GEMINI_PRO_RATES = Object.freeze({
  inputPer1M: 1.25,
  cacheReadPer1M: 0.3125,
  cacheWritePer1M: 1.25,
  outputPer1M: 10.0,
});

const MODEL_PRICING_TABLE = [
  // Local / self-hosted prefixes always $0
  {
    match: /^(?:local\/|ollama\/|vllm\/)/i,
    rates: ZERO_RATES,
  },
  // OSS self-hosted weights
  {
    match: /(?:qwen|llama|deepseek|mistral|gemma|phi-|codestral|gpt-oss)/i,
    rates: ZERO_RATES,
  },
  // Anthropic Claude
  {
    match: /claude.*opus/i,
    rates: { inputPer1M: 15.0, cacheReadPer1M: 1.5, cacheWritePer1M: 18.75, outputPer1M: 75.0 },
  },
  {
    match: /claude.*haiku/i,
    rates: { inputPer1M: 0.8, cacheReadPer1M: 0.08, cacheWritePer1M: 1.0, outputPer1M: 4.0 },
  },
  {
    match: /claude.*sonnet|^claude-/i,
    rates: CLAUDE_SONNET_RATES,
  },
  // OpenAI / Codex (check mini variants before codex and flagship)
  {
    match: /(?:^|\/)(?:gpt-5(?:\.\d+)?(?:-[a-z0-9]+)*-mini|gpt-4\.1-mini|gpt-4o-mini|o4-mini|o3-mini|o1-mini|codex-mini)/i,
    rates: { inputPer1M: 0.4, cacheReadPer1M: 0.1, cacheWritePer1M: 0.4, outputPer1M: 1.6 },
  },
  {
    match: /(?:^|\/)(?:gpt-5(?:\.\d+)?(?:-[a-z0-9]+)*-codex|o3|o1|codex)/i,
    rates: CODEX_DEFAULT_RATES,
  },
  {
    match: /(?:^|\/)(?:gpt-5|gpt-4\.1|gpt-4o|gpt-4)(?!.*mini)/i,
    rates: { inputPer1M: 2.5, cacheReadPer1M: 0.625, cacheWritePer1M: 2.5, outputPer1M: 10.0 },
  },
  // Google Gemini / Antigravity
  {
    match: /gemini.*flash/i,
    rates: { inputPer1M: 0.15, cacheReadPer1M: 0.0375, cacheWritePer1M: 0.15, outputPer1M: 0.6 },
  },
  {
    match: /gemini/i,
    rates: GEMINI_PRO_RATES,
  },
];

export function lookupModelPricing(model, harness = "") {
  const normalized = String(model || "").trim();
  if (normalized && normalized !== "unknown" && normalized !== "<synthetic>") {
    for (const entry of MODEL_PRICING_TABLE) {
      if (entry.match.test(normalized)) {
        return entry.rates;
      }
    }
  }

  const h = String(harness || "").toLowerCase();
  if (h === "claude") return CLAUDE_SONNET_RATES;
  if (h === "codex") return CODEX_DEFAULT_RATES;
  if (h === "antigravity") return GEMINI_PRO_RATES;
  return ZERO_RATES;
}

export function computeCostAndCache({
  model = "",
  harness = "",
  inputTokens = 0,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  outputTokens = 0,
}) {
  const safeIn = Math.max(0, Number(inputTokens) || 0);
  const safeRead = Math.max(0, Number(cacheReadTokens) || 0);
  const safeWrite = Math.max(0, Number(cacheWriteTokens) || 0);
  const safeOut = Math.max(0, Number(outputTokens) || 0);

  const rates = lookupModelPricing(model, harness);
  const totalPromptTokens = safeIn + safeWrite + safeRead;
  const cacheHitPct = totalPromptTokens > 0 ? (safeRead / totalPromptTokens) * 100 : 0;

  const costUsd =
    (safeIn * rates.inputPer1M +
      safeRead * rates.cacheReadPer1M +
      safeWrite * rates.cacheWritePer1M +
      safeOut * rates.outputPer1M) /
    1_000_000;

  return {
    rates,
    totalPromptTokens,
    cacheHitPct: Number.isFinite(cacheHitPct) ? cacheHitPct : 0,
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
  };
}
