# Design

## Context

The private CLI workspace already uses `@podaerie/cli`. Staging generates a separate public manifest with bundled Workers. The existing tag job checks the unscoped name to decide whether to skip publication.

## Goals / Non-Goals

**Goals**

Use a single public scope, preserve both executables and keep version checks independent for each package.

**Non-Goals**

No compatibility wrapper, automated uninstall, npm ownership transfer, credential changes, Worker deployment or changes to historical records.

## Decisions

1. Change the generated package identity and preserve the private workspace boundary. Verify installed files below `node_modules/@podaerie/cli` on both Windows and Unix. The global bin names stay independent of the npm scope.
2. Verify both package names and versions before the first publish step. Keep separate registry lookups and skip only the corresponding published version. Preserve public access, OIDC and provenance. Use local fixtures for negative tests.
3. Use an explicit uninstall followed by a scoped install because the packages share executable names. Update diagnostics and current guidance together. A wrapper would leave two packages competing for the same commands.

## Risks / Trade-offs

- A missing npm publisher configuration can leave a partial release. Confirm initial registration and direct publishing permissions separately for both packages before tagging. Retry the same workflow after correcting a partial failure.
- An interrupted migration can leave no CLI installed. Reinstall the scoped package or restore `podaerie@0.8.0` without touching workspace data.

## Migration Plan

Keep registry writes separate from implementation. Check the initial publication procedure for both new names with the maintainer. Verify both public installs before separately authorizing a legacy deprecation notice. Retain old versions.

## Review decisions

Activate scripts/stage-npm-package.mjs, scripts/smoke-pack.mjs and .github/workflows/release.yml together. Run scripts/publish-packages.mjs under Node with a fake npm executable in tests. Compare both names and both versions before registry access. Look up both exact versions before publishing. Accept only a matching version or npm E404. Abort on other failures.

Before tagging, confirm registration of each scoped name, public access, and a GitHub Actions trusted publisher on each package allowing direct publication from simosako/podaerie via release.yml. If initial registration requires a separate publish, obtain approval for that operation first.
