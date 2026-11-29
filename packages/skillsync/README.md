# skillsync

Zero-dependency Node 24 ESM CLI to audit, diff, and sync local AI agent skill directories across Codex, Gemini, and Claude.

## Features

- **`skillsync audit`**: Scans skill directories (defaults to existing paths among `<workspace>\Tools\OwnerRepoSuite\skills`, `~/.codex/skills`, `~/.gemini/config/skills`, `~/.claude/skills`) and checks:
  - YAML frontmatter (`name` and `description` required)
  - Broken relative file links (`scripts/`, `references/`, local Markdown targets)
  - Oversized `SKILL.md` files (`>500` lines warning)
  - Forbidden U+2014 em dash characters
- **`skillsync diff`**: Compares two skill directories by deterministic SHA-256 folder content hash (`missing`, `outdated`, `identical`, `diverged`).
- **`skillsync sync`**: Safe dry-run by default. Copies `missing` and `outdated` skills from `--from` to `--to` only when `--apply` is provided.

## Requirements

- Node.js 24+

## Usage

```powershell
# Show CLI help or version
node ./bin/skillsync.js --help
node ./bin/skillsync.js --version

# Audit default skill directories (or custom comma-separated paths)
node ./bin/skillsync.js audit
node ./bin/skillsync.js audit --dirs "D:\SkillsA,D:\SkillsB" --json

# Compare two skill folders
node ./bin/skillsync.js diff --from "D:\SkillsA" --to "D:\SkillsB" --json

# Preview sync (dry-run by default)
node ./bin/skillsync.js sync --from "D:\SkillsA" --to "D:\SkillsB"

# Apply sync changes to disk
node ./bin/skillsync.js sync --from "D:\SkillsA" --to "D:\SkillsB" --apply
```

## Development and Testing (Windows PowerShell)

Use `npm.cmd` in Windows PowerShell to avoid `.ps1` execution policy blocks:

```powershell
node --test
npm.cmd test
```

## License

MIT
