# Castloop CLI management for people and agents

* **Author:** Akira Shimosako
* **Status:** Implementation complete
* **Date:** 2026-12-12
* **Predecessor:** [Approved concepts brief](working-notes/cli-management/concepts_brief.md)
* **Baseline:** [Castloop MVP](castloop-mvp.md)

> Implemented in v0.2.0. For v0.5.0 apply [SQLite metadata](metadata-storage.md) for storage, discovery and recovery, [migration](migration.md) for imports and forwarding, and [Episode metadata](episode-metadata.md) for credits, artwork, diagnostics and compatibility. Use protocol 4 and SQLite schema 4.

## Overview

An administrator wants to find the next scheduled Episode, move it to Friday and confirm the scheduled release time. Castloop already publishes scheduled Episodes while the administrator's computer is offline. This extension lets the administrator or an agent manage that schedule from the CLI, including on a computer that has credentials and connection settings but no local copy of the Show.

People get a short table and a preview of each change. Agents get the same selection as structured data and a Castloop Agent Skill that explains how to interpret it. Both can continue editing TOML locally.

## The Problem

Today, changing a release date requires finding the right file, editing it and pushing the change. An administrator who asks an agent to make that change may also have unfinished edits. A whole-Show push can include those edits, while a change to an unrelated Episode can prevent the intended update.

Timing also matters. An Episode can go live between a preview and a reschedule. Moving it into the future at that point requests removal of its feed entry and public audio. Listeners may still have access until withdrawal succeeds. A matching file hash alone cannot tell the caller whether publication has begun.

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
 ├── stage changed TOML ────> Management R2 <── verify ──┤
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

**Compatibility boundary.** This release supports a fresh installation and management exports in the new format. Restoring an export also requires the referenced objects in management R2. There is no production deployment to migrate. Version the stored records and export format explicitly. Check compatibility before filtering or changing a Show. Report `unsupported_data_version` for an incompatible restore snapshot. Keep the existing installed-data checks and partial listing diagnostics. No additional CLI support for legacy installations is required. Validate backup versions in the CLI before staging and again in the Worker before replacing any state. Leave existing objects and records untouched. Document this limitation before the upgrade and restore instructions. Provide no migration command or automatic backfill.

### Selecting Episodes

Return the Show state once above the table and once at the top level of JSON, even for zero rows. Include `withdrawal` in JSON with the existing outcome (`pending`, `blocked`, `failed`, `applied`, or null when inapplicable). Omit the withdrawal line in normal text output. For incomplete withdrawal, warn that content may remain accessible and direct the caller to `check` and, if needed, `recover`. Report removal only after confirmed withdrawal. Exclude deleted Episodes.

Intersect `--episode-id`, `--episode-number`, `--status`, `--search`, `--before` and `--after`. Match literal title substrings, folding English letter case and supporting Japanese. Compare timestamps as instants. For date-only bounds exclude the named day in the Show timezone. For example, `--after 2026-12-15` starts at local midnight on December 16. Exclude undated rows from date filters. Sort by publication time with `--sort newest` by default or `oldest`, undated rows last, then ascending Episode ID for ties. Apply `--limit` after sorting in both formats.

Filter and order in SQLite. Fetch one extra row beyond the page limit at the requested offset to detect another page. Create the newest-first index for non-deleted Episodes when initializing new or existing Shows. Group status counts in SQL and reuse the list query for the next reservation. For multi-page results, hash the Show state and all non-deleted Episode statuses in ID order on each page. Skip this extra scan when the first page contains all matches. See the [archive measurements](../verification.md#cli-management-verification).

Use one observation time for the selection. Bind paged reads to the filters, ordering, Show revision and delivery state observed on the first page. If publication changes the selection during paging, return a conflict and ask the caller to list again. The revision alone cannot detect an alarm.

Apply this guarantee only to Episode pages within one Show. Keep cross-Show discovery independent, including partial results. Show info returns the earliest `scheduled` Episode, or null if none exists. This matches `castloop episode list <show-id> --status scheduled --sort oldest --limit 1` at the same observation time. Include overdue reservations. Mark past-due `scheduled` entries with `(overdue)` in Show info, Episode info and Episode list text. Use the shared page observation time for lists. Exclude Episodes already in `publishing`.

### Management API and agent output

Use the existing administrator authentication and no-store policy on all routes. Keep strict types in shared TypeScript and Zod contracts. Use fixtures to pin field names and example responses.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/capabilities` | `{protocol_version: 1, guarded_metadata: 1}` when fully supported |
| GET | `/v1/shows/{showId}/info` | Show details and next reservation |
| GET | `/v1/shows/{showId}/episodes` | Show state, Episode rows and nullable `next_cursor` |
| GET | `/v1/shows/{showId}/episodes/{episodeId}` | Selected Episode details |
| POST | `/v1/shows/{showId}/preview` | Read-only change preview |
| POST | `/v1/shows/{showId}/operations` | Existing operation envelope with guarded metadata batches |

Map list flags to snake_case query keys. Use positive integers for Episode numbers and limits, and dates or offset timestamps for bounds. Fetch at most 100 rows per request. The CLI follows opaque cursors until it reaches the overall limit or the last page. Encode the cursor as base64url JSON containing version, Show ID, normalized query hash, observation time, revision, delivery state hash and position. Reject malformed cursors with HTTP 400. On a changed selection return HTTP 409 (`selection_changed`), discard partial rows and ask the caller to list again.

Extend MVP `metadata.batch` updates with `original_sha256` (64 lowercase hexadecimal characters). Omit it on creation. Episode updates include `intent` (edit, schedule, publish or unpublish), `proposed_at_ms` (UTC milliseconds for schedule or publish, otherwise null) and optional `confirm_withdrawal: true` for a forced future move. Keep `confirm_show_stop` separate. Include intent, guards and consent in the fingerprint. For pushes derive the transition from the original and proposed TOML. Verify the actual transition on the Worker even if the client labels it an edit.

Preview uses the same payload with inline `toml` strings in place of staged metadata references. Return `observed_at_ms` and a list of `changes` containing the target, changed fields, feed and audio effects (none, write or remove) and required consent (none, yes or force). Keep the MVP limits of 256 KiB per TOML and 1 MiB per management request. Reject oversized previews with HTTP 413 (`preview_too_large`) before staging. For a regular push too large to preview inline, preflight guards and the compact request size, then validate staged references at acceptance. Never split an atomic batch. A no-op returns `acceptance: unchanged`, the operation ID and the current revision without running delivery or recording a receipt.

New CLI JSON commands use `{version, command, data, issues, next_action, exit_code}`. Start at version 1. Use a command name such as `episode.schedule`. Return the typed result in `data` or null when unavailable. Keep accepted operation details visible on delivery or refresh failure. Use MVP issue objects and null for no next action. Preserve existing commands' JSON contracts. If an interrupted local ID change blocks a new management command, return `local_recovery_required` with exit 1 and `next_action` set to `castloop operation recover-local`.

### Editing and acceptance

Keep `show new` and `episode new` local. For either resource, `update` changes only requested fields via `--title`, `--description` or `--description-file` with `-` for stdin. Read the current remote target into memory, preserve other fields and validate the proposed TOML. Let callers supply the original SHA-256 via `--if-hash`. Keep local TOML and `push` for all other fields.

Use a read-only POST preview under the Show for `--dry-run`. Return observation time, proposed changes, feed and audio effects and required consent. Effects describe the target's contribution to public content. For example, scheduling an unpublished Episode can report `feed: none` because it adds no RSS entry now. Acceptance can still regenerate and purge the whole feed. The preview returns effect labels without file paths. Preview does not reserve a result. Skip uploads, receipts, revision changes and delivery for previews and unchanged requests.

Extend `POST /v1/shows/{showId}/operations` for guarded metadata batches. Check guarded metadata support before reading the target for a direct edit (including dry runs) and before staging a push. Report `unsupported_worker` and upgrade instructions when the capability or its endpoint is missing. Never fall back to an unguarded edit. For each updated file, send the saved original hash on push or the observed remote hash on direct edit. For newly created Episodes, preview and acceptance require a UUIDv4 URN and reject IDs or GUIDs already used in the Show, including deleted Episodes and duplicates within the batch. Preserve existing GUIDs on updates.

Check for a matching receipt first. Prepare changes against the current Show and validate dependencies. At commit, compare all target hashes with their selected references and reject the entire batch on mismatch, identifying the file to pull. Allow unrelated revisions on fresh guarded submissions only. Apply the retry rules below before preparing or committing a replay. If the internal revision changes during preparation, discard stale preparation and revalidate against current state before committing. Keep the integer revision for internal consistency, snapshots and publication. Leave unrelated local file baselines untouched.

When an existing Show switches from episodic (including omitted type) to serial, reject the entire batch if any non-deleted Episode with `publish = true` would lack an `episode_number`. Preview and acceptance use the same check against SQLite with the proposed Episode changes applied. Report affected IDs and titles. Allow numbering or disabling Episodes in the same batch. No flag overrides this check.

Resolve `episode schedule --at` using the Episode timezone and existing offset rules. Apply the same checks to previews, direct edits and equivalent pushes. Recheck the server clock and the target Episode inside the acceptance transaction. An identical serialized TOML is a local no-op, including for schedule previews. It does not validate the existing reservation again. For a schedule change, the proposed instant must still be in the future. The original deadline may have passed while waiting for an alarm or Show resumption. Allow a move in that case if publication has not started. Reject moves during `publishing` or unresolved delivery failure even with `--force`. Publication of another Episode alone does not prevent a move. Moving a published Episode into the future requires `--force` and requests withdrawal of the feed entry and public audio. This is the only override.

Episode `publish` keeps past dates, uses now for missing or future dates and leaves a published Episode unchanged. Episode `unpublish` cancels reservations. Show `unpublish` requires confirmation, with explicit `--yes` for noninteractive use. Show `publish` resumes eligible releases through the existing delivery process. Keep restore holds subject to the existing restore controls.

### Scheduled release and publication

Store one `status` per Episode in SQLite. Use it consistently in details, rows, counts and filters in both output formats. TOML remains authoritative for publication intent. Update status transactionally with the selected inputs or delivery outcome.

| Status | Meaning |
| --- | --- |
| `draft` | Incomplete metadata or media with publication disabled |
| `unpublished` | Ready with publication disabled |
| `scheduled` | A valid reservation awaits publication, including an overdue reservation |
| `publishing` | Publication started and completion has not been confirmed |
| `published` | Castloop confirmed the audio and a feed containing the Episode |
| `error` | Validation for a requested release failed or delivery recorded a failure |

Commit `publishing` for each affected initial release before the first public write. Apply the same rule to immediate publication. A hard interruption leaves that status in place. A recorded failure sets `error`. Use existing delivery outcomes to distinguish unresolved delivery from validation errors. Direct users to `check` and `recover` for interrupted delivery. Recovery starts from the beginning. Permit withdrawal and deletion even when publication is incomplete. Only matching completion for the current release can set `published`. A title or audio replacement that keeps the existing release available retains `published` while pending. Report replacement failures through delivery outcomes and `error`. Explicit Episode cancellation returns to `draft` or `unpublished` according to readiness. A valid new reservation returns to `scheduled`.

Keep an unresolved Episode delivery failure across metadata and audio edits, including the guard against rescheduling. Recovery uses the latest accepted source. Clear the failure only after successful delivery or confirmed withdrawal. A failed cancellation stays in `error` until withdrawal succeeds, then returns to `unpublished` or `draft` according to readiness.

A Show stop requests withdrawal of public resources. Preserve ordinary Episode statuses. Successful Show withdrawal also resolves failed feed and Episode delivery. For those failed Episodes, retain the release time and return enabled, ready releases to `scheduled`. Keep invalid enabled releases in `error` and classify disabled releases by readiness. A failed Show withdrawal leaves failures unresolved. A reservation falling due during the stop remains `scheduled` until publication starts after resumption. Keep its original time visible. A restore hold independently prevents delivery. Only `restore-resume` clears it. See [MVP restore controls](castloop-mvp.md#6-export-and-restore).

Explain in the administrator guides and Castloop Agent Skill that the scheduled time is the earliest release time. Processing can take additional time, and podcast apps refresh independently. Agents should check Show status and withdrawal first, report uncertain access during incomplete withdrawal, allow for this delay and inspect delivery with `castloop check --delivery` if a release appears late. A past timestamp alone proves neither publication nor failure. Do not resubmit a release solely because its scheduled time has passed.

### Refreshing local TOML after a direct edit

1. At command start, hash the target file with SHA-256 and compare it with its saved baseline. Stop before submission if it has unpushed changes. Without a reliable baseline, require an exact match with the selected remote TOML. Leave an absent target absent.
2. Save the initial local hash or absence in the local pending operation record before submission. Keep this separate from the remote hash used for conditional acceptance. On `operation retry`, replay the original request and use the original local observation.
3. After confirmed acceptance, verify that the selected remote reference still matches. If superseded or unverifiable, retain the file and baseline, report acceptance and advise inspection and pull. Otherwise write the accepted bytes to a temporary file in the target directory. Recheck the target hash immediately before renaming the temporary file over it. Do no network work between this check and replacement. A save in this small interval can still be overwritten. We accept that risk without locks or automatic backups for direct edits.
4. If the file changed, disappeared or cannot be checked, skip replacement and preserve the baseline. Report remote success separately, advise preserving edits and running `castloop pull`, and clean up the temporary file. If replay finds the exact accepted bytes already installed, skip replacement. Update only the target's baseline after successful installation or verification, never on the strength of a remote receipt alone.
5. Distinguish an intentional skip from a local failure. An absent target (`absent`) or a concurrent edit (`skipped`) does not change a successful exit code. If refreshing the file or baseline fails, report `local_refresh: failed` and `local_refresh_failed`. If removing the pending receipt fails, report `local_cleanup_failed` and preserve the refresh result. For either failure, exit 1 and report the confirmed remote result, receipt retention and recovery action in both output formats.

### Results and recovery

Share selection and outcome logic across text and JSON. Keep text tables short with status, time, ID and title. With `--json`, emit exactly one versioned JSON document on stdout even for argument errors and never prompt. Include offset timestamps, IDs, hashes, validation issues, acceptance certainty, operation ID, revision, delivery, local refresh, next action and exit code where applicable. Keep exit codes 0–4.

| Exit | Meaning |
| --- | --- |
| 0 | Successful read, unchanged request, completed delivery or accepted future reservation (`delivery: scheduled`, `next_action: null`) |
| 1 | Operational failure, unsupported Worker, uncertain submission or pending/failed immediate delivery |
| 2 | Usage or validation error, including an oversized preview |
| 3 | Conflict, including stale metadata or changed selection |
| 4 | Missing or cancelled confirmation |

After a successful feed rebuild, report validation failures for Episode-only operations only if an affected Episode is invalid. Unrelated invalid Episodes remain visible in `check` and Episode lists. Show-level blocks and delivery failures still apply.

An unchanged direct edit returns the operation ID and current revision even when the CLI detects it locally. A successful list exits 0 even with scheduled or publishing rows. For pending immediate delivery, advise `castloop check --show <show> --delivery`. If a local failure also requires receipt recovery, keep that recovery command as the first action. Do not repeat an accepted edit.

The CLI saves the original pending request until the submission outcome is known. Each Show retains only its latest accepted operation ID, fingerprint (digest of the canonical request) and response. A new acceptance replaces that receipt. Before rollback, inspect pending requests in each workspace and resolve uncertainty.

For an uncertain submission, `operation retry` sends the unchanged original ID, payload, revision and resolved instant to the operations endpoint with `?retry=1`. The transport flag stays outside the fingerprint. Return an exact matching receipt first. Reject a matching ID with a different fingerprint. Without a matching receipt, require the original revision both before preparation and at commit. On mismatch return HTTP 409 with `outcome_uncertain` (CLI exit 1), preserve pending state and advise inspection and pull. Never silently convert a retry to a fresh submission. For accepted work with delivery problems use `check` and, if needed, `recover`. Log the trigger, target, revision, scheduled instant and error code without credentials or description text. Use `scheduled_at_ms` for the target Episode or the earliest applicable outstanding release in a batch. Use null if the instant is unknown.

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
| Keep five labels and track uncertain exposure separately | Keeps the list shorter. | A persisted `publishing` status lets people and agents recognize interrupted releases directly without combining a label and a separate flag. |
| Mark an Episode `published` as soon as its time arrives | The clock alone determines the transition. | Rejected by author: the feed or audio may still be missing. People and agents could report a release prematurely. |

### Listing and existing data

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Run full diagnostics on every list | Detects missing media during browsing. | Rejected by author: repeated media probes increase latency and request volume. Administrators can run `check` when needed. |
| Search descriptions remotely | Allows archive searches without a local copy. | Rejected by author: rare searches do not justify reading every TOML from R2 or maintaining a full-text index. A metadata pull supports local search without downloading audio. |
| Provide a migration command or populate missing fields on first read | Preserves older installations and management exports. | Rejected by author: there are no known production users. A command adds an upgrade step, while automatic conversion puts potentially many R2 reads on the first list request. This decision supersedes the [brief's proposed compatibility plan](working-notes/cli-management/concepts_brief.md#key-decisions--staging-for-next-steps) for v0.1.0 data. |

## Detailed Implementation Plan

Paths below start at the repository root. Each item includes the tests or checks for that change. Files marked **new** will be created during implementation. Modify the remaining named implementation, test and documentation files. Delete none. Leave runners and configurations referenced solely for invocation unchanged. Keep each phase buildable and run `bun run typecheck` at each boundary. Deploy only after all four phases pass, Worker first.

### Phase A — Shared contracts and selection

Run domain tests. Keep existing constructors buildable alongside new contracts.

1. **Define the shared management contract.** In `packages/domain/src/contracts.ts`, specify strict request and response schemas for capabilities, list queries, details, preview and guarded metadata operations. Require the original SHA-256 on each update and preserve create-only ID and GUID checks. Include scheduling intent, resolved instant and explicit withdrawal consent so the server can distinguish rescheduling from a title edit. Reject duplicate targets, missing guards, malformed hashes and unsupported combinations. Keep operation identity tied to the original request. Export the contracts through `packages/domain/src/index.ts`. Extend `packages/domain/test/contracts.test.ts` with accepted and rejected examples, including changed consent under a reused operation ID.

2. **Share time and selection rules.** Define the six Episode statuses in `packages/domain/src/contracts.ts`. Share scheduling conflict checks in `packages/domain/src/management.ts`. Keep SQL predicates, ordering and limits in `packages/worker/src/management.ts`. The Worker owns status transitions during metadata acceptance and delivery. Test the persisted status through those operations in `packages/worker/test/episode.test.ts` and `packages/worker/test/updates.test.ts`. In `packages/domain/src/time.ts`, reuse the publication time resolver for explicit offsets and local times. Interpret date bounds in the Show timezone using calendar boundaries, including days with daylight saving changes. Reject ambiguous local times without an offset and nonexistent local times. Test scheduling conflicts in `packages/domain/test/management.test.ts`. In `packages/worker/test/management.test.ts` and `packages/domain/test/time.test.ts`, cover Japanese substrings, English case, literal wildcard characters, duplicate Episode numbers, ties, missing fields, offset timestamps and both clock transitions. Verify that a date-only upper bound excludes the entire named day.

### Phase B — Worker and storage

Run domain and Worker tests. Keep guarded metadata capability disabled until enforcement and CLI integration are complete. Test that an incomplete Worker does not advertise support.

3. **Mark supported data explicitly.** In `packages/worker/src/storage.ts` and `packages/worker/src/show.ts`, version the Show control and Episode records together. A new Show gets the current version even when empty. Write nullable title and Episode number from validated TOML in the same transaction as the selected reference. Keep those fields on audio replacement and deletion. Check the Show version before reads, mutations and alarms, and reject incompatible Episode records before filtering. Update `packages/worker/src/candidate.ts` so publication recognizes the new records. In `packages/worker/test/episode.test.ts` and `packages/worker/test/updates.test.ts`, verify draft fields, title removal, audio replacement, legacy Shows without Episodes and rejection without writes. Keep the SQL layout, protocol, ledger, outcomes and delivery records at version 1. Use record_version 2 for Show control and Episodes. Store the six-state Episode status directly. Validate versions before reads or changes in all paths including discovery, inventory, cleanup, export, restore and alarms. Use a shared guard in `packages/worker/src/index.ts` and storage, allowing an empty destination. Reject mixed data before filtering. Update the direct control fixture in `packages/worker/test/notification.test.ts`. Test legacy and mixed data without writes through inventory, cleanup and alarms.

4. **Keep export and restore consistent.** In `packages/domain/src/export.ts`, version the export envelope and validate the new Show and Episode shapes. Leave unrelated ledger and delivery record versions unchanged. Update `packages/worker/src/export.ts` to validate stored versions and `packages/cli/src/export.ts` to use the new envelope for both size checks and output. In `packages/cli/src/restore.ts`, reject unsupported input before staging. Repeat validation in `packages/worker/src/restore.ts` before modifying the destination and preserve the restore hold. Exercise round trips, explicit nulls, unsupported and mixed versions, and an unchanged destination after rejection in `packages/domain/test/export.test.ts`, `packages/worker/test/export.test.ts`, `packages/worker/test/restore.test.ts` and `packages/cli/test/commands.test.ts`. Set snapshot_version and format_version to 2. Preserve Episode status across export and restore. Share the `preparedRef` digest constraint from contracts.ts for selected Show and Episode TOML. Reject missing, null or malformed SHA-256 before CLI staging and before Worker replacement. Keep inventory references unchanged. Test both rejection paths.

5. **Expose authenticated reads.** In `packages/worker/src/index.ts`, implement the capability endpoint behind the rollout gate and route Show and Episode queries through existing administrator authentication and no-store responses. Add `packages/worker/src/management.ts` **new** to capture Show state, Episode summaries and relevant delivery outcomes together. Use the current selected reference for detail reads and check that it still matches before returning. Keep ordinary lists free of Episode TOML reads and audio probes. Return Show state even on empty pages, and preserve deleted Show discovery and partial errors. Bind each Episode cursor within one Show to its Show, query, observation time, position and observed revision and delivery state. Reject changed selections before returning a mixed page. Test authorization, empty results, deleted Shows, malformed cursors and an alarm between pages in `packages/worker/test/routing.test.ts` and `packages/worker/test/management.test.ts` **new**. Prepare 100-, 1,000- and 3,000-Episode workloads in `packages/worker/test/archive.test.ts` for Phase D. Test incomplete and successful Show withdrawal with empty and populated lists, and overdue next reservations.

6. **Use one decision for preview and commit.** In `packages/worker/src/show.ts`, share validation, Show stop confirmation, time, delivery and consent checks across preview and submission. The preview route in `packages/worker/src/index.ts` accepts proposed metadata without staging. Report the observation time and the feed and audio effects for each changed target. Recompute the decision at acceptance using current server time. Check the actual transition even for a TOML push. Reject an expired proposed instant. Test an overdue original reservation before work starts, active publication, interrupted delivery, another Episode publishing and completed delivery against the consent rules above. Preserve past times and GUIDs on immediate publication. In `packages/worker/test/updates.test.ts`, verify that preview and unchanged requests leave selected objects, revisions, receipts and alarms untouched. Advance the clock between preview and acceptance and test both values of the force flag.

7. **Commit only against current inputs.** Change the early revision check in `packages/worker/src/show.ts` and the transaction guard in `packages/worker/src/storage.ts` together. Look up the original receipt first. For guarded metadata, compare the preparation revision with the current internal revision, then check every original hash, creation identity and publication guard inside the transaction. Discard stale preparation and revalidate once. Report a conflict if inputs keep changing. Never rewrite the submitted fingerprint. Retain strict revision checks for other operations. In `packages/worker/test/acceptance.test.ts`, verify independent edits, stale targets, all-or-nothing batches, receipt replay after the deadline and conflicts during preparation. Update operation fixtures in `packages/worker/test/migration.test.ts`, `packages/worker/test/inventory.test.ts` and `packages/worker/test/cleanup.test.ts` to exercise existing delivery and object ownership protections with the new records. Apply the original revision guard to retries with no matching receipt. Test a lost response followed by a deliberate revert, an unrelated edit and an unchanged revision.

8. **Report completed releases.** In `packages/worker/src/publication.ts`, associate successful audio delivery and feed inclusion with the same Episode release. Persist the status transitions above before public writes and on revision-checked completion. Preserve status through Show withdrawal. Test interruption after audio and after RSS writes, failed purge, restart, restore, replacement and superseded completion. Keep the existing alarm and copier. Log the affected target and scheduled time on failure. In `packages/worker/test/publication.test.ts`, cover audio success followed by feed failure, a stopped Show, due reservations during a hold, resumption, forced withdrawal and recovery. Verify the same labels in details, list rows and counts.

### Phase C — CLI and integration with the Worker

Run all three unit suites. Enable the advertised capability only once guarded writes, consent, replay and publication checks are enforced. Reject unguarded metadata changes.

9. **Connect CLI queries and output.** Extend `packages/cli/src/api.ts` with capability checks, typed reads, pagination and preview. In `packages/cli/src/main.ts`, register `show info <show>`, `episode list <show>` and `episode info <show> <episode>`, extend `show list` and add JSON output to both local template commands. Add `packages/cli/src/management.ts` **new** for shared table and JSON rendering. Validate positive limits and Episode numbers, handle empty results and apply the overall limit across pages. In JSON mode emit exactly one versioned JSON document on stdout, including on parser errors, and never prompt. In `packages/cli/test/api.test.ts` and `packages/cli/test/commands.test.ts`, compare text and JSON selections, partial failures, unsupported Workers and exit codes. Verify the exit table above, especially future reservation success versus pending immediate delivery.

10. **Build targeted edits.** Register both resources' `update`, `publish` and `unpublish` commands plus `episode schedule <show> <episode> --at` in `packages/cli/src/main.ts`. In `packages/cli/src/management.ts`, read the selected TOML into memory, verify `--if-hash`, apply only requested fields and validate the result. Reject simultaneous inline and file descriptions. Read `--description-file -` once. Resolve the intended instant once for submission. Require `--yes` for a noninteractive Show stop and scope `--force` to rescheduling a public Episode. Use the existing R2 helpers only after preflight. In `packages/cli/src/metadata.ts`, supply each changed file's original hash for push and keep unrelated baselines intact. In `packages/cli/test/commands.test.ts`, exercise edits without local TOML, multiline input, unrelated dirty files, no-op edits, consent, preview and stale hashes. Assert that blocked requests never stage a file.

11. **Protect refresh and retry.** In `packages/cli/src/workspace.ts`, persist the initial local observation with the pending request and provide a same-directory temporary write followed by the final hash check and rename. In `packages/cli/src/metadata.ts`, separate recording acceptance from updating the target baseline. In `packages/cli/src/main.ts`, route initial submission and `operation retry` through the same completion path. Before installing accepted or replayed content, recheck the selected remote reference. If a newer selection superseded it or verification fails, skip replacement, preserve the local file and baseline and advise inspection and pull. Retry only an uncertain submission. Keep delivery recovery separate. In `packages/cli/test/workspace.test.ts` and `packages/cli/test/commands.test.ts`, simulate saves and deletion during submission, lost responses, an already installed file, failed rename and failure between rename and baseline update. Verify that a subsequent pull and push cannot silently undo an unrelated edit. For guarded metadata only, validate the operation ID and require a safe integer `accepted_revision > expected_revision` in both api.ts and recordAcceptedOperation in metadata.ts. Keep the exact one-step check elsewhere. Never advance a whole-Show baseline across a gap or lower a newer revision. Refresh only verified targets. Test read at 7, unrelated edit at 8 and acceptance at 9, including replay after lost response and preservation of unrelated baselines.

### Phase D — Integration, performance and documentation

Complete the end-to-end checks and exercise the documented commands before release.

12. **Verify the complete workflow.** Extend `packages/cli/integration/local-integration.test.ts` to create a Show, schedule an Episode, inspect and move it, observe feed and audio delivery, withdraw it and check that the GUID survives republication. Include a second workspace and a stale preview. Run `bun run test:domain`, `bun run test:cli`, `bun run test:workers`, `bun run typecheck` and the local integration suite. In `docs/verification.md`, record the procedure for measuring archive queries, checking Worker compatibility and verifying delivery separately from client refresh. Record measured results only after running the checks.

Build with `bun run build:cli` and start the two local test Workers as described in [verification](../verification.md). Never deploy these fixtures. In another terminal run the integration entry point.

```sh
CASTLOOP_LOCAL_INTEGRATION_ORIGIN=http://127.0.0.1:18787 bun test scripts/local-integration.test.ts
```

Run the three archive workloads with frequent, sparse, late and absent title matches and full pagination. Record SQL rows read, R2 requests, CPU, memory and elapsed time per page and overall. Identify unavailable metrics. Require consistent results, zero Episode TOML reads or media probes on lists and execution within configured limits. Prioritize the Cloudflare free tier. Keep search in SQLite and review measured bottlenecks before considering additional components. Introduce a separate search service only if measurements demonstrate it is necessary.

13. **Teach administrators and agents.** Update `README.md` and `README_ja.md` with discovery and scheduling examples. In `docs/getting-started.md` and `docs/getting-started_ja.md`, walk through preview, scheduling, listing and cancellation, including the possible delay after the scheduled instant. In `docs/operations.md`, document filters, a date-only example, exit codes, consent, local refresh and recovery. Put the fresh-install requirement in `docs/installation.md` and `docs/installation_ja.md`, Worker-first rollout and pending receipts in `docs/deployment.md`, and management export restrictions in `docs/migration-and-restore.md`. Add `skills/castloop/SKILL.md` **new** for agents. Teach all six statuses, incomplete withdrawal warnings, Show-first interpretation, JSON and hash checks, title search, local description search, timing and the limited scope of delivery probes. Update `AGENTS.md` to link the skill and the finalized design. Check relative links and run the documented examples against the built CLI.
