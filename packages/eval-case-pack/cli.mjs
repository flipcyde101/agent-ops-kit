#!/usr/bin/env node
import { groups, toolNames } from './src/catalog.mjs';
import { FixtureError, FixtureInputError, exitCodes, loadFixture, validateResult } from './src/contract.mjs';

function help() {
  console.log('Usage: node cli.mjs <tool> <fixture.json>');
  console.log('       node cli.mjs <tool> --help');
  console.log('       node cli.mjs --list');
  console.log('Fixture results are JSON. Exits are 0 pass, 1 fail, 2 unknown, 3 invalid, 4 internal error.');
  for (const [group, names] of groups) {
    console.log('\n' + group);
    for (const name of names) console.log('  ' + name);
  }
}

function report(tool, status, findings = [], details = {}) {
  process.exitCode = exitCodes[status];
  console.log(JSON.stringify({ schemaVersion: 1, tool, status, findings, details }, null, 2));
}

async function main(args) {
  const [name, fixture] = args;
  if (args.length === 0 || (args.length === 1 && ['--help', '-h', '--list'].includes(name))) {
    return help();
  }
  if (!toolNames.includes(name)) {
    return report(null, 'invalid', [{ code: 'CLI_TOOL', path: '', message: 'Select a command from --list.' }]);
  }
  if (args.length !== 2 || (!fixture || (fixture.startsWith('-') && !['--help', '-h'].includes(fixture)))) {
    return report(name, 'invalid', [{ code: 'CLI_INPUT', path: '', message: 'Supply one explicit fixture path or --help.' }]);
  }

  let evaluator;
  try {
    evaluator = await import('./src/tools/' + name + '.mjs');
    if (typeof evaluator.evaluate !== 'function') throw new Error('Missing evaluator.');
  } catch {
    return report(name, 'error', [{ code: 'CLI_LOAD', path: '', message: 'Could not load the registered command.' }]);
  }

  if (['--help', '-h'].includes(fixture)) {
    console.log('Usage: node cli.mjs ' + name + ' <fixture.json>');
    if (typeof evaluator.description === 'string') console.log(evaluator.description);
    if (typeof evaluator.usage === 'string') console.log(evaluator.usage);
    console.log('Example: node cli.mjs ' + name + ' examples/' + name + '.json');
    return;
  }

  try {
    const input = await loadFixture(fixture);
    let result;
    try {
      result = await evaluator.evaluate(input);
    } catch (error) {
      if (error instanceof FixtureInputError) {
        throw new FixtureError('FIXTURE_FIELDS', 'The fixture fields do not match this command. Check its saved example.');
      }
      throw error;
    }
    const verified = validateResult(result);
    return report(name, verified.status, verified.findings, verified.details);
  } catch (error) {
    if (error instanceof FixtureError) {
      return report(name, 'invalid', [{ code: error.code, path: '', message: error.message }]);
    }
    return report(name, 'error', [{ code: 'CLI_EVALUATE', path: '', message: 'The command could not evaluate the fixture.' }]);
  }
}

await main(process.argv.slice(2));
