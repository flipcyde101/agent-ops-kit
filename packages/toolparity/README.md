# ToolParity 0.1.0

Offline comparison of explicitly requested model and reasoning effort arguments against synthetic host capability snapshots. Requires Node 24; no dependencies.

Run `node bin/toolparity.js --input fixtures/demo.json`, `node bin/toolparity.js --input fixtures/mismatch.json`, or `node --test`.

Input uses schemaVersion 1, desired string options and cases with unique IDs and schema.properties. Property definitions must declare a recognized JSON Schema type. Only supported own string properties named model and reasoning_effort are emitted. Other declared properties are never forwarded. Unavailable lists requested options that cannot be emitted.

Optional expected objects contain arguments, modelEvidence and guidanceCode. Comparisons ignore object key order. Each asserted case lists mismatched fields. Suite state is MATCH, MISMATCH or UNASSERTED. A valid mismatch exits 0. Invalid input or usage exits 2 with static stderr diagnostics; unexpected failures exit 1. Files must be UTF-8 JSON and at most 1 MiB.

The fixtures are synthetic and Pstack-inspired. OVERRIDE_REQUESTED records emitted intent only. HOST_DEFAULT_UNVERIFIED makes no claim about the actual host model. No provider calls, model observation or diversity measurement occurs. The pure evaluator returns the captured argument object in memory.

Verification on Windows Node 24.19.0: initial missing-module red test exited 1; final native suite passed 6 tests with 0 failures and exit 0. Actual demo and mismatch CLI runs returned MATCH and MISMATCH respectively with exit 0. Help and version exited 0; malformed, oversize and invalid UTF-8 checks exited 2. Test-created temporary inputs were removed. Parent coordinates independent review, mutation checks and any cloud verification.
