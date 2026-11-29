import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { InputError, requireRecord } from './src/common.mjs';

const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
const help = 'Usage: node cli.mjs TOOL --input FILE [--json]\n       node cli.mjs --list [--json]\n';
function print(result, json, fallback) {
  process.stdout.write(json ? JSON.stringify(result, null, 2) + '\n' : fallback + '\n');
}
async function main() {
  let parsed;
  try {
    parsed = parseArgs({allowPositionals: true, strict: true, options: {
      input: { type: 'string' }, json: { type: 'boolean' }, list: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    }});
  } catch {
    throw new InputError('Unexpected arguments. Use --help.');
  }
  const { values, positionals } = parsed;
  if (values.help || process.argv.length === 2) return process.stdout.write(help);
  if (values.list) {
    if (positionals.length || values.input) throw new InputError('--list accepts no command or input file.');
    const entries = catalog.entries.map(({id, name, type}) => ({
      id, name, type, available: existsSync(new URL(type === 'skill' ? './skills/' + id + '/SKILL.md' : './tools/' + id + '.mjs', import.meta.url)),
    }));
    return print({schemaVersion: 1, entries}, values.json, entries.map(x => x.id + '  ' + x.type + '  ' + (x.available ? 'present' : 'pending')).join('\n'));
  }
  if (positionals.length !== 1 || !values.input) throw new InputError('Choose one tool and supply --input FILE.');
  const id = positionals[0];
  if (!catalog.entries.some(entry => entry.id === id && entry.type !== 'skill')) throw new InputError('Unknown utility. Use --list.');
  const entry = new URL('./tools/' + id + '.mjs', import.meta.url);
  if (!existsSync(entry)) throw new InputError('This utility is still pending.');
  const source = lstatSync(values.input);
  if (!source.isFile() || source.isSymbolicLink() || source.size > 2_097_152) throw new InputError('Choose a regular JSON file no larger than 2 MiB.');
  let input;
  try { input = JSON.parse(readFileSync(values.input, 'utf8').replace(/^\uFEFF/u, '')); }
  catch { throw new InputError('Input must be valid JSON.'); }
  requireRecord(input);
  const result = requireRecord(await (await import(entry.href)).analyze(input), 'result');
  if (typeof result.summary !== 'string' || !result.summary.trim()) throw new InputError('Utility returned an invalid summary.');
  print({ result, schemaVersion: 1, tool: id }, values.json, result.summary);
}
await main().catch(error => {
  process.stderr.write((error instanceof InputError ? error.message : 'The requested utility could not process this input.') + '\n');
  process.exitCode = 2;
});
