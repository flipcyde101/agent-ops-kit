# handoff-sync

Local-only Gemini-to-Codex handoff manifest packager, SHA-256 drift verifier, and single-block prompt generator.

New manifests fingerprint the tracked and non-ignored untracked working files in a Git checkout. Common credential paths, symlinks, generated handoff files, and build and dependency directories are excluded. Verification detects added, missing, or changed eligible files. Earlier version 1 manifests still verify their listed files when those paths meet the current safety rules. Test and lint counts are supplied by the caller. The manifest records drift and carries no signature or proof of who created it.

## Quick Start (`<projects>\handoff-sync`)

```powershell
cd <projects>\handoff-sync
npm test

# Package a repo snapshot and copy-ready prompt for Codex
node .\bin\handoff-sync.js pack <projects>\cyde-lint `
  --out-dir <workspace>\Handoffs\cyde-lint-pack `
  --target codex `
  --title "Verify cyde-lint scaffold" `
  --tests-passed 13 --tests-failed 0 --lint PASS `
  --timestamp 2026-11-24T18:00:00.000Z

# Verify zero file drift before an agent resumes work
node .\bin\handoff-sync.js verify <workspace>\Handoffs\cyde-lint-pack\handoff-manifest.json <projects>\cyde-lint
```
