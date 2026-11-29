# Tool Menu Audit

Measure UTF-8 schema bytes and separate used from unobserved definitions by server.

Use Node 24. Run `node cli.mjs tool-menu-audit --input examples/tool-menu-audit.json --json`.

Input contract `{catalogs:[{id,tools:[{name,schema}]}],observedCalls:[{server,tool}]}`

Run `node --test` for the package checks.
