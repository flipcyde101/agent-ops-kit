# Runway Fit

Return estimated fit, shortfall or unknown by route using the earliest supported risk window. Preserve reset-first uncertainty.

Use Node 24. Run `node cli.mjs runway-fit --input examples/runway-fit.json --json`.

Input contract `{jobSeconds, now, routes:[{id,windows:[{state,forecast:{status,depletionInSeconds},resetInSeconds}]}]}`

Run `node --test` for the package checks.
