# Scoped CLI package review

## Intent Check

**What this proposes**

Starting with v0.9.0, administrators uninstall `podaerie` and install `@podaerie/cli` once, keeping both commands, workspace data, credentials and deployed Workers. The release workflow checks both scoped manifests before publishing either package, then skips versions already on npm independently. Transcription remains optional, and legacy deprecation requires separate authorization after verification.

**How the existing system works, per this document**

The private CLI workspace already uses `@podaerie/cli`, while staging produces the public `podaerie` package with bundled Workers. The release workflow checks the unscoped package to decide whether to publish the CLI. Both `podaerie` and `podae` invoke the same executable.

## Consolidated findings by severity

Paths are relative to the reviewed change, `openspec/changes/scope-cli-package/`.

| Severity | Actions | Affected files |
| --- | ---: | --- |
| Blocker | 0 | — |
| Major | 3 | design.md, specs/cli-distribution/spec.md, tasks.md |
| Nit | 5 | proposal.md, design.md, both delta specs, tasks.md |

## Priorities

1. **Major.** Publish only after confirmed absence. Stop on ambiguous npm responses and test this offline. See design.md, Decisions 2, specs/cli-distribution/spec.md, “Retry after one package was published”, and tasks.md 1.2.
2. **Major.** Activate staging, smoke checks and the release workflow together so the new guard accepts the built artifact. See tasks.md 1.2 and 2.1.
3. **Major.** Identify changed files and run the real release logic against a mocked npm executable with registry writes disabled. Test each name and version mismatch, both partial release directions, and no legacy queries or publication. See tasks.md 1.2–2.3.
4. **Nit.** Specify how tag v0.9.0 matches version 0.9.0.
5. **Nit.** Distinguish installing the scoped CLI from running podaerie in the transcription scenario.
6. **Nit.** Qualify the production adoption claim and limit the migration requirement to upgrades.
7. **Nit.** Spell out initial registration and publishing permissions for each package before tagging.
8. **Nit.** Update the distribution purpose during sync. Already covered by task 3.2.

## Traceability matrix

| Stage | Findings | Action |
| --- | --- | --- |
| Initial and intermediate zoom out | None | — |
| Comprehension | First, second | 4, 5 |
| Critic | C1, C2, C3–4, C5 | 1, 8, 6, 4 |
| Readiness | R1, R2, R3, R4, R5 | 2, 3, 1, 3, 7 |
