# grader-negative-control

Check that the same grader rejects broken and shortcut controls and accepts the reference.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs grader-negative-control --help
node cli.mjs grader-negative-control examples/grader-negative-control.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
