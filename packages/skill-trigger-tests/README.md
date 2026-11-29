# Skill Trigger Tests

Compare actual activation to expected selection and report misses, false activation and collisions.

Use Node 24. Run `node cli.mjs skill-trigger-tests --input examples/skill-trigger-tests.json --json`.

Input contract `{cases:[{id,expected:[string],observed:[string]}]}`

Run `node --test` for the package checks.
