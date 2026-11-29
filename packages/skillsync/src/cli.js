import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { auditDirectories, diffDirectories, syncDirectories } from './skillsync.js';

const pkgUrl = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));

export const HELP_TEXT = `skillsync v${pkg.version}
Audit, diff, and sync local AI agent skill directories.

Usage:
  skillsync audit [--dirs <dir1,dir2,...>] [--strict] [--json]
  skillsync diff --from <dirA> --to <dirB> [--json]
  skillsync sync --from <dirA> --to <dirB> [--apply] [--force] [--json]
  skillsync --help | --version

Commands:
  audit   Validate SKILL.md frontmatter (name, description), relative links,
          oversized SKILL.md (>500 lines warning), and U+2014 em dashes.
  diff    Compare skill folders by SHA-256 content hash
          (missing, outdated, identical, diverged).
  sync    Dry-run by default. Copy new/updated skills from --from to --to
          only when --apply is passed.

Options:
  --dirs <list>   Comma-separated skill root directories for audit
  --from <dir>    Source skill root directory for diff/sync
  --to <dir>      Target skill root directory for diff/sync
  --apply         Write sync changes to disk (default is dry-run)
  --force         Overwrite diverged skills in target during sync
  --strict        Treat warnings (>500 lines) as non-zero exit in audit
  --json          Emit structured JSON output
  -h, --help      Show help
  -v, --version   Show version
`;

function formatAuditReport(report) {
  const lines = [];
  lines.push(
    `Scanned ${report.summary.skillsScanned} skill(s) across ${report.summary.directoriesScanned} directory(ies).`,
  );

  for (const skill of report.skills) {
    if (skill.issues.length === 0) continue;
    lines.push(`\n[${skill.valid ? 'WARN' : 'FAIL'}] ${skill.key} (${skill.dir})`);
    for (const issue of skill.issues) {
      const tag = issue.severity === 'error' ? 'ERROR' : 'WARN';
      lines.push(`  - ${tag} [${issue.code}]: ${issue.message}`);
    }
  }

  lines.push(
    `\nSummary: ${report.summary.validSkills} valid, ${report.summary.invalidSkills} invalid, ${report.summary.errors} error(s), ${report.summary.warnings} warning(s).`,
  );
  return lines.join('\n');
}

function formatDiffReport(report) {
  const lines = [];
  lines.push(`Diff: ${report.from} -> ${report.to}`);
  if (report.skills.length === 0) {
    lines.push('  (no skills found)');
  } else {
    for (const item of report.skills) {
      lines.push(`  [${item.status.toUpperCase()}] ${item.key}`);
    }
  }
  const s = report.summary;
  lines.push(
    `Summary: ${s.identical} identical, ${s.missing} missing, ${s.outdated} outdated, ${s.diverged} diverged (${s.total} total).`,
  );
  return lines.join('\n');
}

function formatSyncReport(report) {
  const modeLabel = report.dryRun
    ? '[DRY-RUN] No files changed (pass --apply to write changes)'
    : '[APPLIED] Sync completed';
  const lines = [modeLabel, `Sync: ${report.from} -> ${report.to}`];

  for (const item of report.actions) {
    if (item.action === 'noop') continue;
    const prefix = report.dryRun ? `would ${item.action}` : item.action;
    lines.push(`  - ${prefix}: ${item.key} (${item.status})`);
  }

  const s = report.summary;
  lines.push(
    `Summary: ${s.created} create, ${s.updated} update, ${s.overwritten} overwrite, ${s.unchanged} unchanged, ${s.skippedDiverged} skipped-diverged.`,
  );
  return lines.join('\n');
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout || ((msg) => process.stdout.write(`${msg}\n`));
  const stderr = io.stderr || ((msg) => process.stderr.write(`${msg}\n`));

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        dirs: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        apply: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        strict: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    stderr(`Error: ${err.message}`);
    return 1;
  }

  const { values, positionals } = parsed;

  if (values.version) {
    stdout(pkg.version);
    return 0;
  }

  const command = positionals[0];
  if (values.help || !command || command === 'help') {
    stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  try {
    if (command === 'audit') {
      const dirs = values.dirs
        ? values.dirs
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const report = auditDirectories(dirs, { strict: values.strict });
      if (values.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatAuditReport(report));
      }
      return report.ok ? 0 : 1;
    }

    if (command === 'diff') {
      if (!values.from || !values.to) {
        stderr('Error: diff requires both --from <dirA> and --to <dirB>.');
        return 1;
      }
      const report = diffDirectories(values.from, values.to);
      if (values.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatDiffReport(report));
      }
      return 0;
    }

    if (command === 'sync') {
      if (!values.from || !values.to) {
        stderr('Error: sync requires both --from <dirA> and --to <dirB>.');
        return 1;
      }
      const report = syncDirectories(values.from, values.to, {
        apply: values.apply,
        force: values.force,
      });
      if (values.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatSyncReport(report));
      }
      return 0;
    }

    stderr(`Error: Unknown command "${command}". Run "skillsync --help" for usage.`);
    return 1;
  } catch (err) {
    if (values.json) {
      stdout(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      stderr(`Error: ${err.message}`);
    }
    return 1;
  }
}
