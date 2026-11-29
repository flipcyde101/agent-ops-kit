# Task Resource Receipt

Summarize observed process-tree memory and scratch estimates by phase and timestamp, labeling missing measurements.

Use Node 24. Run `node cli.mjs task-resource-receipt --input examples/task-resource-receipt.json --json`.

Input contract `{ownedPids:[number],samples:[{pid,phase,at,rssBytes,scratchBytes}]}`

Run `node --test` for the package checks.
