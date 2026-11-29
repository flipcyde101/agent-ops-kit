# PrefixTrials 0.1.0

Offline Python 3.14 standard-library planner and validator for synthetic prompt-cache experiments.

Run: `python -B prefixtrials.py --input fixtures/demo.json`

Test: `python -B -m unittest discover -s tests -v`

Use `--help` or `--version`. Input is UTF-8 JSON schemaVersion 1, capped at 1 MiB. Exit 0 means a valid evaluation, 2 means invalid input or usage, and 1 means an unexpected runtime failure. Diagnostics never echo input values.

The baseline supplies provider, model, phase, intervalMs and a unique toolOrder. variantOrder must be a different permutation. AA1, AA2 and AB1 use baseline order; AB2 uses variant order. Optional observations include context, promptTokens and nullable cacheReadTokens. Missing cache reads are UNKNOWN; measured zero is retained. Context mismatches are INCOMPARABLE. Unstable controls withhold the A/B delta. Deltas are second minus first, provider-reported tokens only, with no cost or causality claim.

The result contains plan, comparability, pairs and unknown paths. Attribution requires complete compatible A/A and A/B pairs and a zero control delta. Fixtures demo.json, null.json and mismatch.json are synthetic. No provider calls, database reads or raw prompts are used.

Native verification: Python 3.14.6 on Windows, 10 tests passed. CLI demo returned A/A 0 and A/B -8000. Parent owns mutation testing, independent review and cloud qualification.
