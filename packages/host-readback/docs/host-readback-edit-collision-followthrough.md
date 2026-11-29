# Host Readback and Edit Collision Check follow-through

Both tools keep their normal CLI form and their existing output. The new blocks are optional input and appear in the result only when supplied.

```
node cli.mjs host-readback --input examples/host-readback-skillsync.json --json
node cli.mjs edit-collision-check --input examples/edit-collision-single-writer.json --json
```

## A6 Host Readback: SkillSync identity result

Input (added beside `fixtureId` and `hosts`):

`skillSync.expected`: `hostId`, `skillId`, `resolvedPathId`, `folderHash`, `entrypointHash` (all required; hashes are SHA256 hex, an optional `sha256:` prefix and upper case are accepted), plus optional `sourceFolderHash` and `sourceEntrypointHash`.

`skillSync.results[]`: `skillsync.identity-result/1` objects with `ok`, `status`, `hostNativeVerified`, `receiptId`, `skillId`, `hostId`, `installed`, `source`, `comparison` and `channels`. A `schema` value, when present, must equal `skillsync.identity-result/1`.

Credit rules, per result (any blocker means `unverified`):

- `ok` is true, `status` is one of verified, pass, passed, ok, success, succeeded, `hostNativeVerified` is true, `receiptId` present.
- `hostId`, `installed.hostId`, `skillId` (exact, case sensitive) and `installed.resolvedPathId` equal the expectation.
- `installed.state` is present, algorithm is sha256, and installed folder and entrypoint hashes equal the expected hashes.
- Source comparison is recomputed from the hashes. Flags that contradict the hashes block credit. A difference needs `customizationDeclared: true` and is then reported as `declared-customization` with a sorted `changedFiles` list. An undeclared difference blocks credit. A missing source is `source-unknown` and is listed under `missingObservations`.
- Channels `metadata`, `explicitFileRead`, `nativeDiscovery`, `behavioralObservation` are echoed one by one with `state`, `claimedCountsForHost` and the honored `countsForHost`. Only an observed `nativeDiscovery` or `behavioralObservation` can count for the host. A claim from the other two is noted as `channel-overclaim:<name>` and ignored. At least one counting channel is required. Channels that are missing or not observed are listed in `missingObservations`.

Overall `skillSync.credit`: `verified`, `unverified`, `contradictory` (two ok results for the expected host, skill and path with different hashes, or one receipt ID reused for different identity) or `unknown` (no results). Identical duplicate receipts are ignored and counted.

Result fields: `skillSync.{schema, expected, credit, creditedReceiptId, sourceRelation, declaredCustomization, changedFiles, missingObservations, counts{results,verified,unverified,duplicateReceiptsIgnored}, conflicts{receiptReuse,hashDisagreement}, results[]{index,receiptId,verdict,blockers,notes,sourceRelation,changedFiles,channels,missingObservations}}`.

### Actual producer format

Accepted words, alongside the earlier ones: `status: verified-native`, `installed.state: observed`, `source.state: reviewed-reference`, `comparison.state: equal` (must agree with the hashes), channel state `confirmed`.

A result with `status: customized-preserved` (producer sets `ok` and `hostNativeVerified` to false) never earns credit, even if those flags are forged true (`customized-status-not-native-equality`). Its declared customization is reported on its own under `skillSync.customization.{declared, receipts[{receiptId, verdict, changedFiles, countsAsNativeEquality: false}]}` and does not affect another receipt's native credit.

Duplicate receipt IDs are compared on every material fact: outcome (`ok`, `status`, `hostNativeVerified`), host and skill, `installed`, `source`, `comparison` (including sorted `changedFiles` and `customizationDeclared`) and all four channels. Case, `sha256:` prefixes and changedFiles order do not matter. Identical duplicates are deduplicated and counted. Any difference gives `credit: contradictory` in either order, with `conflicts.receipts[{receiptId, differingFacts}]` naming the fact groups (`outcome`, `identity`, `installed`, `source`, `comparison`, `channels`).

## C17 installed CLI provenance

Input `cliProvenance.expected`: `resolvedLocationId`, `packageVersion`, `sha256`. `cliProvenance.observed`: `exists`, `resolvedLocationId`, `packageVersion`, `sha256` (supplied data only, nothing is fetched).

Result `cliProvenance.{credit, reasons, expected, observed}`. `verified` needs an existing location that matches exactly on all three. Any mismatch is `unverified` (reasons `location-not-existing`, `location-mismatch`, `version-mismatch`, `sha256-invalid`, `sha256-mismatch`). A matching version with a different SHA256 adds `alternate-artifact-same-version` and stays unverified. Missing observed fields with no mismatch give `unknown`.

## B11 joint single-writer proof in Edit Collision Check

Optional input `registry`: `authoritative` (must be true), optional `source`, and `claims[]` of `jobId`, `role`, `repository`, `base` (a full 40 or 64 hex commit, as a string or `{commit}`), optional `lineage` (`unknown` marks unknown lineage) and `paths`. No registry is created or fetched. The existing `jobs` check runs unchanged.

- Writer pairs in the same repository with exact or ancestor path overlap at the same exact base are a `violation`, and the overall `status` becomes `collision`.
- Roles reviewer, read-only, readonly and observer never collide. A missing or unrecognized role is assumed to be a writer and counted in `assumedWriterClaims`.
- Overlap with a missing, abbreviated or lineage-unknown base goes to `unknownBase` with reasons. Overlap at two different exact bases goes to `divergentBaseOverlaps`.
- Jobs without a claim, repository or path mismatches between a job and its claim, and claims without a repository keep the proof `unknown`.
- A registry with `authoritative` not true is reported as `not-authoritative` and is never used.

`singleWriterProof.status`: `violation`, `unknown`, `divergent-base-overlap`, `single-writer-proven` or `not-authoritative`. Other fields: `counts`, `violations`, `unknownBase`, `divergentBaseOverlaps`, `unscopedClaims`, `unclaimedJobs`, `registryMismatches`.

## Tests

`test/host-readback-skillsync.test.mjs` and `test/edit-collision-single-writer.test.mjs`, plus the existing `test/host-readback.test.mjs` and `test/edit-collision-check.test.mjs`. Run with `node --test test/host-readback.test.mjs test/host-readback-skillsync.test.mjs test/edit-collision-check.test.mjs test/edit-collision-single-writer.test.mjs`.
