# eval-case-pack

Package pinned evaluation inputs and export public-format fields separately from grader metadata.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs eval-case-pack --help
node cli.mjs eval-case-pack examples/eval-case-pack.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
