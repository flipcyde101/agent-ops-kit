# ctx-pack

Deterministic, prompt-cache-friendly repository context and diff packer built in dependency-free Node.js ES modules.

## Why It Saves Usage

LLM prompt caches break when file ordering shifts or when agents run repeated grep turns. `ctx-pack` sorts paths, builds a lightweight symbol index, and omits known credential names, symlinks, and untracked files ignored by Git. `--staged` reads index blobs. Raw patches are limited to eligible paths and omitted if they exceed the remaining payload budget. `--symbols-only` emits no file bodies or raw patches.

The budget estimates UTF-8 bytes divided by four for file bodies or symbols and patches. It excludes report headers, filenames, and formatting. Use a fresh output path and review the pack before sharing it. Filename filters cannot detect secrets embedded in allowed source files.

## Quick Start (`<projects>\ctx-pack`)

```powershell
cd <projects>\ctx-pack
npm test

# Pack staged changes for a Codex or Gemini review
node .\bin\ctx-pack.js <projects>\my-repo --staged --max-tokens 16000

# Generate a lightweight symbol-only map of a repo
node .\bin\ctx-pack.js <projects>\my-repo --symbols-only --out context-map.md
```
