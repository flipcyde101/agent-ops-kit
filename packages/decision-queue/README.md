# Decision Queue

Rank unresolved decisions by tasks they directly unblock, with ties stable and other blockers visible.

Use Node 24. Run `node cli.mjs decision-queue --input examples/decision-queue.json --json`.

Input contract `{tasks:[{id,state,decisionIds}],decisions:[{id,question,state,evidence}]}`

Run `node --test` for the package checks.
