# rubric-agreement-check

Compare ratings by criterion and preserve missing scores separately from zero.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs rubric-agreement-check --help
node cli.mjs rubric-agreement-check examples/rubric-agreement-check.json
node --test
```

The included synthetic example is expected to report `fail`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
