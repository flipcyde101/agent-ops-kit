# eval-failure-attribution

Attribute captured case outcomes to harness, assertion, timeout, skip, or verified completion.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs eval-failure-attribution --help
node cli.mjs eval-failure-attribution examples/eval-failure-attribution.json
node --test
```

The included synthetic example is expected to report `fail`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
