# Castloop CLI management for people and agents

* **Author:** Akira Shimosako
* **Status:** Superseded by the [approved CLI management design](../../cli-management.md)
* **Date:** 2026-12-12
* **Predecessor:** [Approved concepts brief](concepts_brief.md)
* **Baseline:** [Castloop MVP](../../castloop-mvp.md)

## Overview

An administrator wants to find the next scheduled Episode, move it to Friday and confirm when it will go live. Castloop already publishes scheduled Episodes while the administrator's computer is offline. This extension lets the administrator or an agent manage that schedule from the CLI, including on a computer that has credentials and connection settings but no local copy of the Show.

People get a short table and a preview of each change. Agents get the same selection as structured data and a Castloop Agent Skill that explains how to interpret it. Both can continue editing TOML locally.

## The Problem

Today, changing a release date requires finding the right file, editing it and pushing the change. An administrator who asks an agent to make that change may also have unfinished edits. A whole-Show push can include those edits, while a change to an unrelated Episode can prevent the intended update.

Timing also matters. An Episode can go live between a preview and a reschedule. Moving it into the future at that point removes it from the feed and takes its audio offline. A matching file hash alone cannot tell the caller whether publication has begun.

Finally, the administrator needs to know what happened after a command. Cloudflare can accept a change while delivery is pending or a local file refresh fails. Repeating the edit in response to a generic failure can overwrite newer work.

## Goals

* Find the next reservation or the latest published Episodes in one list command. Combine filters for ID, Episode number, status, title and date range. Apply ordering and a result limit consistently in text and JSON. Ordinary title searches should avoid fetching every description or probing each MP3.
* Show the Show's status once, including for an empty result. Keep each Episode's own status independent. Teach agents to check the Show before reporting whether listeners can access an Episode.
* Edit titles and descriptions, publish or stop a Show or Episode, and schedule or cancel an Episode release. Preserve Episode GUIDs. Support direct edits without a local TOML copy and keep accepted Cloudflare TOML authoritative.
* Preview changes with `--dry-run`. Require confirmation to stop a Show. Require `--force` to reschedule a public Episode. Reject rescheduling during publication or to a time that has already passed, even with `--force`.
* Protect unfinished local edits and detect conflicting changes to the same TOML file. Let independent edits to different Episodes proceed. Allow an agent to supply the hash it previously read with `--if-hash`.
* Report remote acceptance, delivery and local refresh separately. Give agents stable JSON, exit codes and enough information to choose between refreshing, retrying the original operation and recovering delivery.

## Non-Goals

* Remote creation of Shows or Episodes. Both `new` commands continue to create local templates.
* Direct CLI editing of every TOML field or remote full-text search of descriptions. Administrators can pull metadata and search descriptions locally.
* Automatic submission, merging or disposal of local edits, and coordination for teams of simultaneous editors.
* A new scheduler, a second authoritative copy of podcast metadata or a guarantee of when a listener's app will refresh its feed.

## Technical Plan

### Components and data flow

Keep the existing CLI, authenticated management Worker and one Durable Object per Show. The selected TOML objects in management R2 remain authoritative. The Show's SQLite transaction selects those objects, records derived fields and schedules delivery. The administrator's computer can go offline after acceptance.

```text
CLI ── list, info, preview ──> Management Worker ──> Show Durable Object
 │                                                       │
 ├── stage changed TOML ────> Management R2 <── verify ───┤
 └── submit operation ──────> Management Worker ──> SQLite acceptance
                                                         │
                                              immediate work or alarm
                                                         │
                                        existing copier and feed writer
                                                         │
                                                   Delivery R2
```

Extend CLI command registration in `packages/cli/src/main.ts` and HTTP calls in `api.ts`. Put shared request and response validation in `packages/domain/src/contracts.ts`. Add management reads and preview routing in `packages/worker/src/index.ts`. Keep acceptance checks in `show.ts` and `storage.ts` and delivery outcomes in `publication.ts`.

### Reads and archive compatibility

Extend `GET /v1/shows` for `show list`, retaining deleted Show indicators, pagination, `issues` and `incomplete`. Under `/v1/shows/{showId}`, add authenticated GET routes for `info`, `episodes` and `episodes/{episodeId}`. Show info includes metadata, TOML hash, feed URL, state counts, next reservation and issues. Episode info reads the selected TOML and returns its hash, metadata, audio facts, validation and delivery URLs.

When accepting Episode TOML, store the title and Episode number alongside the selected reference in SQLite. Use explicit nulls for missing values in a supported record. List and count from these records and delivery outcomes. Keep descriptions in R2 and media probes in `check`. Document local description searches with `castloop pull --show <show-id>` followed by `rg` or `grep`.

**Compatibility boundary.** This release supports a fresh installation and backups in the new format. There is no production deployment to migrate. Version the stored records and export format explicitly. Check compatibility before filtering or changing a Show. Report `unsupported_data_version` for legacy data, including v0.1.0, without returning misleading empty results or silently dropping Episodes. Identify affected Shows in partial cross-Show results. Validate backup versions in the CLI before staging and again in the Worker before replacing any state. Leave existing objects and records untouched. Document this limitation before the upgrade and restore instructions. Provide no migration command or automatic backfill.

### Selecting Episodes

Return the Show state once above the table and once at the top level of JSON, even for zero rows. A stopped Show means all Episodes are offline. Keep rows independent of this header. Use `draft` for incomplete drafts, `unpublished` for ready Episodes with publication disabled, and `error` for invalid publication requests or failed releases. Exclude deleted Episodes.

Intersect `--episode-id`, `--episode-number`, `--status`, `--search`, `--before` and `--after`. Match literal title substrings, folding English letter case and supporting Japanese. Compare timestamps as instants. For date-only bounds exclude the named day in the Show timezone. For example, `--after 2026-12-15` starts at local midnight on December 16. Exclude undated rows from date filters. Sort by publication time with `--sort newest` by default or `oldest`, undated rows last, then ascending Episode ID for ties. Apply `--limit` after sorting in both formats.

Use one observation time for the selection. Bind paged reads to the filters, ordering, Show revision and delivery state observed on the first page. If publication changes the selection during paging, return a conflict and ask the caller to list again. The revision alone cannot detect an alarm.

### Editing and acceptance

Keep `show new` and `episode new` local. For either resource, `update` changes only requested fields via `--title`, `--description` or `--description-file` with `-` for stdin. Read the current remote target into memory, preserve other fields and validate the proposed TOML. Let callers supply the original SHA-256 via `--if-hash`. Keep local TOML and `push` for all other fields.

Use a read-only POST preview under the Show for `--dry-run`. Return observation time, proposed changes, feed and audio effects and required consent. Preview does not reserve a result. Skip uploads, receipts, revision changes and delivery for previews and unchanged requests.

Extend `POST /v1/shows/{showId}/operations` for guarded metadata batches. Before staging, verify Worker support and report upgrade instructions if missing. Never fall back to an unguarded edit. For each updated file, send the saved original hash on push or the observed remote hash on direct edit. For creation require an unused identity. Preserve GUIDs.

Check for a matching receipt first. Prepare changes against the current Show and validate dependencies. At commit, compare all target hashes with their selected references and reject the entire batch on mismatch, identifying the file to pull. An unrelated revision since the caller's read is allowed. If the internal revision changes during preparation, discard stale preparation and revalidate against current state before committing. Keep the integer revision for internal consistency, snapshots and publication. Leave unrelated local file baselines untouched.

Use the same time and consent rules for preview and acceptance. At acceptance recheck the server clock and publication state inside the transaction. Resolve `episode schedule --at` using the Episode timezone and existing offset rules. Reject a past or present requested instant and rescheduling during active publication, even with `--force`. Moving a published Episode into the future requires `--force` and withdraws the feed entry and public audio. This is the only override. Apply the safeguard to equivalent TOML pushes.

Episode `publish` keeps past dates, uses now for missing or future dates and leaves a published Episode unchanged. Episode `unpublish` cancels reservations. Show `unpublish` requires confirmation, with explicit `--yes` for noninteractive use. Show `publish` resumes eligible releases through the existing delivery process. Keep restore holds subject to the existing restore controls.

### Scheduled release and publication

Keep the five Episode labels. For a scheduled release, keep `scheduled` through the alarm delay, audio copy and feed update. Switch to `published` only once Castloop has recorded successful delivery of the audio and a feed containing that Episode. Use existing delivery records. A recorded release failure is an `error`. Apply the same rule to list rows, filters, counts and detail views in both output formats.

Show the Show's status once. A Show hold alone does not reclassify previously published Episodes. A reservation that falls due during the hold stays `scheduled` until publication succeeds after the Show resumes. Keep the original scheduled time visible.

Explain in the administrator guides and Castloop Agent Skill that the scheduled time is the earliest release time. Processing can take additional time, and podcast apps refresh independently. Agents should check Show status first, allow for this delay and inspect delivery with `castloop check --delivery` if a release appears late. A past timestamp alone proves neither publication nor failure. Do not resubmit a release solely because its scheduled time has passed.

### Refreshing local TOML after a direct edit

1. At command start, hash the target file with SHA-256 and compare it with its saved baseline. Stop before submission if it has unpushed changes. Without a reliable baseline, require an exact match with the selected remote TOML. Leave an absent target absent.
2. Save the initial local hash or absence in the local pending operation record before submission. Keep this separate from the remote hash used for conditional acceptance. On `operation retry`, replay the original request and use the original local observation.
3. After confirmed acceptance, write the accepted bytes to a temporary file in the target directory. Recheck the target hash immediately before renaming the temporary file over it. Do no network work between this check and replacement. A save in this small interval can still be overwritten. We accept that risk without locks or automatic backups for direct edits.
4. If the file changed, disappeared or cannot be checked, skip replacement and preserve the baseline. Report remote success separately, advise preserving edits and running `castloop pull`, and clean up the temporary file. If replay finds the exact accepted bytes already installed, skip replacement. Update only the target's baseline after successful installation or verification, never on the strength of a remote receipt alone.

### Results and recovery

Share selection and outcome logic across text and JSON. Keep text tables short with status, time, ID and title. Emit one versioned JSON result on stdout even for argument errors, with no interactive prompts. Include offset timestamps, IDs, hashes, validation issues, acceptance certainty, operation ID, revision, delivery, local refresh, next action and exit code where applicable. Keep exit codes 0–4.

For an uncertain submission use `operation retry` with the original ID, payload and resolved instant. If a newer operation has displaced the receipt and acceptance is uncertain, inspect the current state before attempting another edit. For accepted work with delivery problems use `check` and, if needed, `recover`. Log the trigger, target, revision, scheduled instant and error code without credentials or description text.

Ship Worker support before guarded CLI writes. Resolve outstanding guarded receipts before rollback. Verify a release crossing the preview boundary, lost responses, local edits during refresh, independent changes to other Episodes, old-format rejection before restore, and identical text and JSON selections across pages. Measure list reads with a populated archive and verify that previews leave no persistent changes.

## Alternatives Considered

### Commands and editing

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Add `create` or `new --remote` | An agent could create a Show or Episode without a local template. | Rejected by author: `create` and `new` are easy to confuse. Local templates keep a single creation workflow for both resources in this release. |
| Add `publish --now` | The flag makes timing explicit. | Rejected by author: `publish` already requests immediate publication. A second form could suggest it also resets an existing publication date. |
| Push the whole workspace for a single edit | Reuses the existing push workflow. | Rejected by author: it requires a local copy and can submit unrelated edits without consent. |
| Require a matching Show revision for every edit | One number detects changes across the Show. | Rejected by author: editing Episode B would invalidate an independent edit to A. Per-file hashes identify the affected TOML while the revision still coordinates internal work. |
| Back up the local target on every direct edit | A saved copy can help recover a concurrent edit. | Rejected by author: backup cleanup and interrupted replacements complicate a single-administrator workflow. Two hash checks leave a small accepted risk of a save during the final rename. |
| Always leave local refresh to `pull` | Direct edits cannot overwrite local work. | Rejected by author: even a clean local file would go stale after each successful edit. |

### Publication

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Check rescheduling consent only in the CLI | Avoids changing Worker acceptance logic. | Rejected by author: an alarm can publish the Episode after preview without changing its TOML hash. The Worker must check again at acceptance. |
| Add a `publishing` status | Makes the short delivery interval visible. | Rejected by author: another state adds handling for interrupted work. Keeping `scheduled` until delivery succeeds covers the usual delay. |
| Mark an Episode `published` as soon as its time arrives | The clock alone determines the transition. | Rejected by author: the feed or audio may still be missing. People and agents could report a release prematurely. |

### Listing and existing data

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Run full diagnostics on every list | Detects missing media during browsing. | Rejected by author: repeated media probes increase latency and request volume. Administrators can run `check` when needed. |
| Search descriptions remotely | Allows archive searches without a local copy. | Rejected by author: rare searches do not justify reading every TOML from R2 or maintaining a full-text index. A metadata pull supports local search without downloading audio. |
| Provide a migration command or populate missing fields on first read | Preserves older installations and backups. | Rejected by author: there are no known production users. A command adds an upgrade step, while automatic conversion puts potentially many R2 reads on the first list request. This decision supersedes the [brief's proposed compatibility plan](concepts_brief.md#key-decisions--staging-for-next-steps) for v0.1.0 data. |

## Detailed Implementation Plan

Paths below start at the repository root. Each item includes the tests or checks for that change. Files marked **new** will be created during implementation.

1. **Define the shared management contract.** In `packages/domain/src/contracts.ts`, specify strict request and response schemas for capabilities, list queries, details, preview and guarded metadata operations. Require the original SHA-256 on each update and preserve create-only ID and GUID checks. Include scheduling intent, resolved instant and explicit withdrawal consent so the server can distinguish rescheduling from a title edit. Reject duplicate targets, missing guards, malformed hashes and unsupported combinations. Keep operation identity tied to the original request. Export the contracts through `packages/domain/src/index.ts`. Extend `packages/domain/test/contracts.test.ts` with accepted and rejected examples, including changed consent under a reused operation ID.

2. **Share time and selection rules.** Add `packages/domain/src/management.ts` **new** for deriving the five labels and applying list predicates, ordering and limits. In `packages/domain/src/time.ts`, reuse the publication time resolver for explicit offsets and local times. Interpret date bounds in the Show timezone using calendar boundaries, including days with daylight saving changes. Reject ambiguous local times without an offset and nonexistent local times. In `packages/domain/test/management.test.ts` **new** and `packages/domain/test/time.test.ts`, cover Japanese substrings, English case, literal wildcard characters, duplicate Episode numbers, ties, missing fields, offset timestamps and both clock transitions. Verify that a date-only upper bound excludes the entire named day.

3. **Mark supported data explicitly.** In `packages/worker/src/storage.ts` and `packages/worker/src/show.ts`, version the Show control and Episode records together. A new Show gets the current version even when empty. Write nullable title and Episode number from validated TOML in the same transaction as the selected reference. Keep those fields on audio replacement and deletion. Check the Show version before reads, mutations and alarms, and reject incompatible Episode records before filtering. Update `packages/worker/src/candidate.ts` so publication recognizes the new records. In `packages/worker/test/episode.test.ts` and `packages/worker/test/updates.test.ts`, verify draft fields, title removal, audio replacement, legacy Shows without Episodes and rejection without writes.

4. **Keep export and restore consistent.** In `packages/domain/src/export.ts`, version the export envelope and validate the new Show and Episode shapes. Leave unrelated ledger and delivery record versions unchanged. Update `packages/worker/src/export.ts` to validate stored versions and `packages/cli/src/export.ts` to use the new envelope for both size checks and output. In `packages/cli/src/restore.ts`, reject unsupported input before staging. Repeat validation in `packages/worker/src/restore.ts` before modifying the destination and preserve the restore hold. Exercise round trips, explicit nulls, unsupported and mixed versions, and an unchanged destination after rejection in `packages/domain/test/export.test.ts`, `packages/worker/test/export.test.ts`, `packages/worker/test/restore.test.ts` and `packages/cli/test/commands.test.ts`.

5. **Expose authenticated reads.** In `packages/worker/src/index.ts`, advertise guarded-write support and route Show and Episode queries through existing administrator authentication and no-store responses. Add `packages/worker/src/management.ts` **new** to capture Show state, Episode summaries and relevant delivery outcomes together. Use the current selected reference for detail reads and check that it still matches before returning. Keep ordinary lists free of Episode TOML reads and audio probes. Return Show state even on empty pages, and preserve deleted Show discovery and partial errors. Bind each cursor to its Show, query, observation time, position and observed revision and delivery state. Reject changed selections before returning a mixed page. Test authorization, empty results, deleted Shows, malformed cursors and an alarm between pages in `packages/worker/test/routing.test.ts` and `packages/worker/test/management.test.ts` **new**. Measure request counts for 100 and 1,000 Episodes in `packages/worker/test/archive.test.ts`, including a title match near the end.

6. **Use one decision for preview and commit.** In `packages/worker/src/show.ts`, share validation, Show stop confirmation, time, delivery and consent checks across preview and submission. The preview route in `packages/worker/src/index.ts` accepts proposed metadata without staging. Report the observed time and affected feed and audio paths. Recompute the decision at acceptance using current server time. Check the actual transition even for a TOML push. A future release that has become due, or an active publication, cannot be overridden. Preserve past times and GUIDs on immediate publication. In `packages/worker/test/updates.test.ts`, verify that preview and unchanged requests leave selected objects, revisions, receipts and alarms untouched. Advance the clock between preview and acceptance and test both values of the force flag.

7. **Commit only against current inputs.** Change the early revision check in `packages/worker/src/show.ts` and the transaction guard in `packages/worker/src/storage.ts` together. Look up the original receipt first. For guarded metadata, compare the preparation revision with the current internal revision, then check every original hash, creation identity and publication guard inside the transaction. Discard stale preparation and revalidate once. Report a conflict if inputs keep changing. Never rewrite the submitted fingerprint. Retain strict revision checks for other operations. In `packages/worker/test/acceptance.test.ts`, verify independent edits, stale targets, all-or-nothing batches, receipt replay after the deadline and conflicts during preparation. Update operation fixtures in `packages/worker/test/migration.test.ts`, `packages/worker/test/inventory.test.ts` and `packages/worker/test/cleanup.test.ts` to exercise existing delivery and object ownership protections with the new records.

8. **Report completed releases.** In `packages/worker/src/publication.ts`, associate successful audio delivery and feed inclusion with the same Episode release. Retain evidence of completed releases across Show withdrawal so an existing release can be distinguished from a reservation that became due during the hold. Clear obsolete evidence on cancellation or rescheduling. Keep the existing alarm and copier. Log the affected target and scheduled time on failure. In `packages/worker/test/publication.test.ts`, cover audio success followed by feed failure, a stopped Show, due reservations during a hold, resumption, forced withdrawal and recovery. Verify the same labels in details, list rows and counts.

9. **Connect CLI queries and output.** Extend `packages/cli/src/api.ts` with capability checks, typed reads, pagination and preview. In `packages/cli/src/main.ts`, register `show info <show>`, `episode list <show>` and `episode info <show> <episode>`, extend `show list` and add JSON output to both local template commands. Add `packages/cli/src/management.ts` **new** for shared table and JSON rendering. Validate positive limits and Episode numbers, handle empty results and apply the overall limit across pages. Keep stdout to one JSON document even on parser errors. In `packages/cli/test/api.test.ts` and `packages/cli/test/commands.test.ts`, compare text and JSON selections, partial failures, unsupported Workers and exit codes. Use 0 for success, 1 for operational failures or pending delivery, 2 for usage or validation, 3 for conflicts and 4 for missing or cancelled confirmation.

10. **Build targeted edits.** Register both resources' `update`, `publish` and `unpublish` commands plus `episode schedule <show> <episode> --at` in `packages/cli/src/main.ts`. In `packages/cli/src/management.ts`, read the selected TOML into memory, verify `--if-hash`, apply only requested fields and validate the result. Reject simultaneous inline and file descriptions. Read `--description-file -` once. Resolve the intended instant once for submission. Require `--yes` for a noninteractive Show stop and scope `--force` to rescheduling a public Episode. Use the existing R2 helpers only after preflight. In `packages/cli/src/metadata.ts`, supply each changed file's original hash for push and keep unrelated baselines intact. In `packages/cli/test/commands.test.ts`, exercise edits without local TOML, multiline input, unrelated dirty files, no-op edits, consent, preview and stale hashes. Assert that blocked requests never stage a file.

11. **Protect refresh and retry.** In `packages/cli/src/workspace.ts`, persist the initial local observation with the pending request and provide a same-directory temporary write followed by the final hash check and rename. In `packages/cli/src/metadata.ts`, separate recording acceptance from updating the target baseline. In `packages/cli/src/main.ts`, route initial submission and `operation retry` through the same completion path. Recheck the selected remote reference before installing replayed content. If superseded or uncertain, preserve local work and direct the caller to inspect and pull. Keep delivery recovery separate. In `packages/cli/test/workspace.test.ts` and `packages/cli/test/commands.test.ts`, simulate saves and deletion during submission, lost responses, an already installed file, failed rename and failure between rename and baseline update. Verify that a subsequent pull and push cannot silently undo an unrelated edit.

12. **Verify the complete workflow.** Extend `packages/cli/integration/local-integration.test.ts` to create a Show, schedule an Episode, inspect and move it, observe feed and audio delivery, withdraw it and check that the GUID survives republication. Include a second workspace and a stale preview. Run `bun run test:domain`, `bun run test:cli`, `bun run test:workers`, `bun run typecheck` and the local integration suite. In `docs/verification.md`, record the procedure for measuring archive queries, checking Worker compatibility and verifying delivery separately from client refresh. Record measured results only after running the checks.

13. **Teach administrators and agents.** Update `README.md` and `README_ja.md` with discovery and scheduling examples. In `docs/getting-started.md` and `docs/getting-started_ja.md`, walk through preview, scheduling, listing and cancellation, including the possible delay after the scheduled instant. In `docs/operations.md`, document filters, a date-only example, exit codes, consent, local refresh and recovery. Put the fresh-install requirement in `docs/installation.md` and `docs/installation_ja.md`, Worker-first rollout and pending receipts in `docs/deployment.md`, and backup restrictions in `docs/migration-and-restore.md`. Add `skills/castloop/SKILL.md` **new** for agents. Teach Show-first interpretation, JSON and hash checks, title search, local description search, timing and the limited scope of delivery probes. Update `AGENTS.md` to link the skill and the finalized design. Check relative links and run the documented examples against the built CLI.
