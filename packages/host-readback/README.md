# Host Readback

Summarize explicitly observed MCP and CLI outcomes by client and fixture.

Use Node 24. Run `node cli.mjs host-readback --input examples/host-readback.json --json`.

Input contract `{fixtureId,hosts:[{id,reads:[{transport,fixtureId,status,observedAt}]}]}`

Run `node --test` for the package checks.
