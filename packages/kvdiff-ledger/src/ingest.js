import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';

const INPUT_EXTS = new Set(['.json', '.jsonl']);

function collectFiles(targetPath) {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) throw new Error('Specified input does not exist.');
  const stat = statSync(abs);
  if (stat.isFile() && INPUT_EXTS.has(extname(abs).toLowerCase())) return [abs];
  if (!stat.isDirectory()) throw new Error('Expected a JSON or JSONL file or directory.');

  const results = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && INPUT_EXTS.has(extname(entry.name).toLowerCase())) results.push(full);
    }
  }
  visit(abs);
  return results.sort();
}

function loadRecords(targetPath, validate) {
  const records = [];
  const rejected = [];
  if (!targetPath) return { records, rejected };

  const files = collectFiles(targetPath);
  if (!files.length) rejected.push('no-input-files');
  for (const file of files) {
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const jsonl = extname(file).toLowerCase() === '.jsonl';
    const inputs = jsonl ? raw.split(/\r?\n/).filter((line) => line.trim()) : [raw];

    if (!inputs.length) rejected.push('empty-input');
    for (const input of inputs) {
      let parsed;
      try {
        parsed = JSON.parse(input);
      } catch {
        rejected.push(jsonl ? 'invalid-jsonl-line' : 'invalid-json');
        continue;
      }
      const items = !jsonl && Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const reason = validate(item);
        if (reason) rejected.push(reason);
        else records.push(item);
      }
    }
  }
  return { records, rejected };
}

function validateEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      (typeof event.cacheHit !== 'boolean' && !(typeof event.tool === 'string' && event.tool.trim())) ||
      (event.cacheHit != null && typeof event.cacheHit !== 'boolean') ||
      (event.savedTokens != null && (!Number.isSafeInteger(event.savedTokens) || event.savedTokens < 0))) {
    return 'unsupported-cache-event';
  }
  return null;
}

export function loadKvdiffEvents(targetPath) {
  const { records: events, rejected } = loadRecords(targetPath, validateEvent);
  return { events, rejected };
}

export function validateFlatReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return 'non-object-receipt';
  if (receipt.formatVersion !== 2 || receipt.schemaVersion !== 1) return 'unsupported-receipt-format';
  if (receipt.costMicros == null) return 'missing-cost';
  if (!Number.isSafeInteger(receipt.costMicros) || receipt.costMicros < 0) return 'invalid-micros';
  return null;
}

export function loadReceiptV2Files(targetPath) {
  const { records: receipts, rejected } = loadRecords(targetPath, validateFlatReceipt);
  return { receipts, rejected };
}
