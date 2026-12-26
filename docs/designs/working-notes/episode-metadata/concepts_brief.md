# Episode credits, artwork and import diagnostics

* **Author** — Akira Shimosako
* **Date** — 2026-12-26
* **Status** — Ready for final concept review for v0.5.0. The [accepted backlog](../../../backlog.md) sets the scope.

## Overview

The [v0.4.0 rehearsal](../../../verification.md#spotify-import-and-playback-on-2026-12-26) preserved playback and descriptions but produced 75 warnings for 36 Episodes. The source repeated the Show credit and cover. Another feed could lose distinct names and images in the same importer. Administrators need to see what will change before uploading privately and explicitly publishing. CLI users and agents need the same access to Episode overrides.

## Analysis

All seven Goldfish reviewers completed their reviews. The decisions below address artwork replacement, version compatibility and preservation of individual errors.

### What listeners see after a Show edit

Store only explicit overrides in Show SQLite. Show the effective values and their sources during inspection. Preserve omitted fields on TOML round trips. Clearing either override restores inheritance.

An explicit matching credit survives a Show edit. An identical imported image follows later Show changes. Compare resolved URLs before downloading, then use checksums for different URLs. Reuse the import manifest and validation results. Apply deduplication only during import.

### What happens when artwork changes

A separate metadata push before replacement could invalidate a published Episode. Stage the validated cover under a fresh private R2 key. Register it and update the selection in one Show Durable Object SQLite transaction, retaining audio. A failed upload or rejected transaction leaves metadata, artwork and publication intact.

For direct TOML edits, check the requested filename and validated asset facts on push and at publication, including scheduled releases. Reject a push that selects a missing, invalid or mismatched cover before saving the change. Preserve the previous metadata and public delivery. If a previously accepted cover becomes unavailable at publication, block that Episode under the [storage design](../../metadata-storage.md). Make scheduled failures visible through `castloop check` with Episode identity, filename and instructions to replace the file or remove the override.

Count custom covers in copy estimates, batch limits, rebuilds, withdrawal and recovery. A Show with 1,000 Episodes could add 1,000 cover copies. Reuse verified references for unchanged media and check affected sources on promotion. Use existing CLI Show cover checks during import, local validation and before uploading a cover to R2. Keep image decoding out of the Worker.

### Which issues need action

The [upload path](../../../../packages/cli/src/import-upload.ts) currently compares message text, throws the first validation error or combines several errors into one string. Assign stable codes where issues originate. Keep each issue through local checks, upload and remote verification. Use codes for expected temporary missing media during private staging. Preserve final verification failures and retry context.

Report each issue with a stable code, severity, path and message. Include Episode ID, Episode number and RSS position when available. Collect all validation issues that can be determined safely. Stop immediately if authentication, connectivity or another failure prevents further work. Return the fatal error alongside any issues already collected and compute the summary before exiting with a nonzero status.

Count individual issues. Show every error and group other notices by cause with counts and Episode numbers for small groups. Fall back to Episode IDs. Keep `--verbose` ungrouped and include each issue and a severity `summary` in `--json`. Distinguish RSS position from Episode number. Ideally an administrator sees one notice for two routine changes and an agent can inspect both.

## Goals vs. Non-Goals

* **In scope** — Import source RSS into a fresh installation. Support optional Episode `author` and `artwork` through TOML, CLI inspection and editing, private upload, publication and recovery. Apply the same diagnostics to `import`, `check --local` and `import upload`.
* **Out of scope** — There are no production installations. Omit migration of existing Castloop Show and Episode data and automatic backfill from earlier RSS snapshots.

## Alternatives Weighed

* Dropping matching names saves a field but changes historical credits after a Show edit. Copying defaults into every draft freezes inherited values.
* Keeping all imported image copies preserves separate files at the cost of redundant transfers and storage. Comparing URLs alone misses identical images at different URLs. A global deduplication service would add ownership and cleanup rules beyond this need.
* Suppressing all repeated warnings could hide real conflicts. Grouping only at display time preserves detail and lets scripts count occurrences.

## Key Decisions & Staging for Next Steps

1. **Credits.** Prefer `itunes:author` then `dc:creator` for Shows. Reverse the order for Episodes. Use plain `author` only for fallback display names. Never derive names from email or administrator contacts. Warn only on conflicting names within a scope. Identify the selected and discarded sources. Keep channel `itunes:author`. Emit explicit Episode credits as item-level `dc:creator` with the Dublin Core namespace. Expect 37 fewer warnings.
2. **Artwork.** Support upload, replacement and removal. Emit item-level `itunes:image` only for a custom cover. Distinguish audio and cover in the import inventory, retry checks and versioned asset references. Verify zero extra artwork downloads for the rehearsal and zero extra assets for byte-identical covers at different URLs.
3. **Diagnostics.** Use `error` for blockers, `warning` for possible losses or unexpected changes and `info` for routine conversions. Warnings and information alone exit zero. Repeat the 36-Episode snapshot with zero errors, zero warnings and two informational notices for removed HTML link attributes. RSS positions 17 and 18 identify Episodes 20 and 19 respectively.
4. **Verification.** Commit synthetic fixtures for distinct and conflicting names, equal and different covers, interrupted private uploads, failed replacements and removal. On a fresh installation test TOML round trips, Show edits, scheduled publication, withdrawal and rebuilds. Preserve GUIDs and publication dates. Compare grouped, verbose and JSON results for multiple validation errors and a fatal failure after earlier diagnostics. Verify that the command stops and the summary counts every reported issue once.

### Compatibility decision

Use management protocol 4, Show SQLite schema 4 and import inventory version 2. Check each independently using the existing guards. Reject incompatible inputs before staging media or writing data. Check the target Show database as well as Worker capabilities. Leave old databases and workspaces untouched. Direct administrators to use compatible CLI and Worker builds, a fresh installation for incompatible storage and a new directory for a fresh RSS import when the inventory is obsolete. Test mixed versions and incompatible restores without adding a migration path.
