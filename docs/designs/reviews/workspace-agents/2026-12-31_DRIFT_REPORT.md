# Workspace guide EGM drift report

## openspec/specs/cli-workspace-and-profiles/spec.md

In-flight (`openspec/changes/generate-workspace-agents-md/`)

* **[Low] Intentional deviation** — The historical specification uses the previous CLI name, workspace directory and environment prefix.
  * Design — `openspec/specs/cli-workspace-and-profiles/spec.md:10,25,44` names the pre-rename configuration, profile and state locations.
  * Code — `packages/cli/src/config.ts:118,133,146` uses `.podaerie/` and `PODAERIE_PROFILE`.
  * Record — Commit `21a7ab9` documents the v0.7.0 rename. The repository guide preserves historical specifications.
  * Priority — P3. The naming difference predates this change and current administrator instructions use the installed CLI names.
  * Proposed action — Accept deviation.

## openspec/changes/generate-workspace-agents-md/specs/cli-workspace-and-profiles/spec.md

No drift detected.
