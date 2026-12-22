# Show and Episode metadata storage

**Author:** Akira Shimosako

**Status:** Approved on 2026-12-20, including the technical plan, alternatives and detailed implementation plan. Independent review is complete. See the [review decisions](reviews/metadata-storage/goldfish_review_report.md). Phases A–F are implemented on the feature branch. The main Free deployment checks passed through 1,000 Episodes. The release checklist below still includes additional fault scenarios. See the [test evidence](../verification.md#sqlite-metadata-verification).

**Scope:** Normal publication, scheduled releases and management of existing Shows, including archives with 1,000 Episodes. This design affects [podcast migration](migration.md). The [MVP](castloop-mvp.md) and [CLI management](cli-management.md) designs still govern deployed behavior.

For the new release, this design supersedes the earlier rules for metadata storage, discovery, protocol compatibility and backup. Existing publication and CLI behavior applies wherever this document leaves it unchanged.

## Overview

Each Show keeps its editable metadata and version history in its own SQLite-backed Durable Object. The CLI reads and writes TOML through the authenticated management API. Routine publication rebuilds RSS from SQLite and checks media in R2 on first promotion (including scheduled releases) and replacement. A full rebuild after database recovery or for large publications uses CLI-controlled batches.

[Technical plan](#technical-plan) · [Alternatives](#alternatives-considered) · [Detailed implementation plan](#detailed-implementation-plan) · [Release verification](#verification-before-release) · [Migration checkpoint](#migration-review-checkpoint)

## Why this needs a separate decision

Adding one Episode to an existing Show failed on the Free plan even though only one new audio object needed copying. Bulk copying during a host transfer is a separate problem. Both ordinary edits and scheduled releases need to rebuild the feed while the administrator's computer can be offline.

The [2026-12-20 live test](../verification.md#adding-one-episode-to-a-published-archive) used synthetic archives on real R2 and SQLite at commit `06eb4c5`. Setup populated the existing records and objects directly. The final Episode used the existing management API. Each timing covers a single request including network time, excluding file staging.

| Published → requested | Metadata request | Audio request | Observed feed and new audio |
| --- | --- | --- | --- |
| 100 → 101 | 2.650 s | 2.073 s | 101 unique GUIDs, matching audio |
| 499 → 500 | 7.759 s | 3.941 s | 499 original GUIDs, new audio returned 404 |
| 999 → 1,000 | 25.861 s | 30.318 s | 999 original GUIDs, new audio returned 404 |

Both writes were accepted in each run. The two larger runs reported delivery failure starting with metadata registration. A separate GET/HEAD loop in the Show Durable Object hit an explicit per-invocation API request limit. The normal publication error was generic. These observations establish a read budget problem. The exact first failing size, XML CPU cost and performance with long descriptions remain unmeasured.

At that schema 1 checkpoint, candidate preparation read and validates every active Episode TOML and checked the source audio for each complete Episode. For N complete Episodes with a cover, this takes 2N + 2 R2 reads. Eight-way grouping limits concurrency. The total still reaches 1,002 at 500 Episodes and 2,002 at 1,000. The [Free internal service limit](https://developers.cloudflare.com/workers/platform/limits/#subrequests) is 1,000 per invocation. Removing TOML reads alone still leaves 1,000 audio checks plus other work.

## Design goals

- Give administrators and agents one authoritative version of each editable field. Keep local TOML editing, offline preparation, direct CLI edits, preview, pull, push and explicit conflict handling.
- Keep publication and scheduling on Cloudflare. Rebuild the entire RSS document from eligible Episodes on each change. Preserve GUIDs, release instants, enclosure URLs and the last usable feed when Show validation fails.
- Bound R2 requests for routine changes by the number of changed assets. Make full checks and backup practical at 1,000 Episodes.
- Reuse the existing per-Show Durable Object, management Worker and two R2 buckets. Keep media uploads direct to private R2. Avoid additional infrastructure and per-item recovery workflows.

## Agreed editing contract

Show and Episode TOML files are administrator-facing input and output. Editing TOML and using direct CLI commands operate on the same metadata. When writing a file during `pull`, Castloop generates standard TOML from the saved values. Preserve supported field values and types, including dates, offsets and omitted optional fields. Comments, field order, whitespace and other formatting may change or disappear.

This applies to regenerated files. Existing safeguards for unpushed local edits and conflict backups still apply. Test round trips by comparing parsed values and verify that repeated exports of the same data produce stable output.

## Agreed storage model

Move both Show and Episode metadata into their Show's SQLite database. Keep the GUID, resolved time, publication intent, media references, operation receipts and delivery state there. Treat the administrator's local TOML as an editable working copy. Private R2 retains immutable audio and artwork. Delivery R2 retains generated RSS and public media. Optional SQLite downloads never participate in normal reads.

Store editable Show and Episode fields in typed SQLite columns. Each accepted version has one authoritative value per field. Use those columns directly for [CLI queries](cli-management.md#L66) and feed generation. For example, filter by Episode number and order by release instant without extracting fields from a JSON document. List queries can omit descriptions. Keep delivery state separate from editorial intent. An accepted draft can differ from what listeners currently receive.

Accept schema migrations when adding fields. Reconsider JSON for individual future fields only if their structure warrants it. Keep the metadata model independent of the management API wire format.

See [Alternatives Considered](#alternatives-considered) for the storage trade-offs.

## Agreed metadata history

Keep every accepted Show and Episode metadata version in SQLite, including supported incomplete drafts. Store each version once in an immutable row in `show_versions` or `episode_versions`. A rejected request, a replay of an accepted operation or a feed rebuild alone creates no new metadata version.

Each Show and Episode tracks two references to its own versions.

- `current_revision` selects the latest accepted metadata for editing and validation. Update it in the same transaction that inserts the version.
- `published_revision` selects the metadata used by the last successfully delivered feed. Update it only after successful delivery, using the version actually delivered. It is empty before first publication and after successful withdrawal.

Both references normally select the same row for a published item. If a Show edit is invalid, the administrator can correct the current version while the previous published version remains available for delivery. Build the feed from selected versions only. The number of past edits must not determine the number of descriptions read.

Retain metadata history after ordinary withdrawal or logical deletion. Restoring an individual metadata version and pruning metadata history are future extensions. Existing R2 media cleanup remains a separate operation. Keeping a metadata version does not guarantee that its former audio or artwork will remain available after explicit cleanup.

## Agreed media verification policy

Verify new and replacement audio and artwork at registration and check the affected source when promoting it to delivery R2, including scheduled publication. For unchanged assets, use accepted facts and successful delivery references. Routine feed rebuilds and metadata edits skip per-object R2 checks for unchanged media. A manual deletion outside Castloop can go unnoticed until an explicit check. Run full media verification through `castloop check` in bounded batches.

### Agreed media references

Reuse the per-Show [`source_assets` ledger](../../packages/worker/src/storage.ts#L25-L30). Today [audio registration](../../packages/worker/src/show.ts#L22-L57) records the reference and facts in both the ledger and the Episode record. Move media facts into typed ledger columns keyed by the immutable management R2 object key. Store size, ETag, checksum, media type, duration for audio, ownership, registration time and source state there.

Use `episode_versions.audio_object_key` and `show_versions.cover_object_key` to reference the ledger. A draft may have no selected asset. Accepting the first audio file or a replacement creates a new Episode version even when the editable text stays the same. Apply the same rule to Show artwork. Commit the ledger registration, version and current reference together. A title edit reuses the existing key. Resolve the current and published selections through their respective version references. Keep successful delivery records in `delivery_refs` because a registered private object alone does not establish public availability.

Preserve the [read-only check contract](castloop-mvp.md#L279). Report missing sources separately from public delivery failures. Running diagnostics leaves the ledger, version references and public feed unchanged.

### Agreed response to missing media

| Missing object | Response |
| --- | --- |
| Management source only | Report the missing source and preserve the working public copy and feed. |
| Public copy only | Report the missing copy. Use `castloop recover` to copy the source again if publication is still intended. |
| Both copies | Report the loss and ask the administrator to upload the asset again. |
| Source required for a scheduled release | Keep the release out of RSS and record the failure for `check`. Follow the [notification policy](castloop-mvp.md#L287). |

When recovery requires a copy, verify the selected management object against its ledger entry before deleting the corresponding public object. If verification fails or cannot complete, stop that replacement and report the error. Explicit withdrawal and deletion require no copy and remain possible even if the source is missing.

On explicit whole-Show `castloop recover`, check the intended public cover and its private source even when the delivery record shows success. Repair a missing public cover from a verified source. Report a missing private source or inconclusive probe without deleting a working copy. Test all four combinations of source and public availability. Keep `check` read-only. Use Episode-specific recovery for missing audio and leave unrelated audio untouched.

## Agreed Show discovery

Keep one Durable Object per Show. A separate catalogue adds coordination for a small list. Combining unrelated Shows would make them share one object's resource limits. Both alternatives are rejected.

Keep the existing management R2 prefix scan. R2 [groups keys by prefix](https://developers.cloudflare.com/r2/objects/#prefixes-and-folders). On Show creation, ensure a zero-byte object keyed `<show-id>/` exists before committing acceptance in SQLite, following the [dashboard folder convention](https://developers.cloudflare.com/r2/objects/upload-objects/). No separate `.show` file is needed. Exclude the placeholder from media inventory and ordinary cleanup so removing the last media object preserves discovery.

Use each prefix only to locate the Show Durable Object. SQLite determines existence and status, including logical deletion. Ignore a prefix left by an abandoned creation when SQLite confirms no Show exists. Keep reporting failed lookups as incomplete listings. This supersedes the [MVP discovery rule](castloop-mvp.md#L100) against permanent markers.

## Agreed compatibility boundary

This release requires a fresh deployment. Document the breaking change in the release notes and installation guide. Leave existing installations and their R2 objects untouched. Provide no in-place conversion, legacy operation replay or restore from old backups. Preserve the local Show and Episode TOML fields wherever possible.

Continue using the existing [`schema_meta.schema_version`](../../packages/worker/src/storage.ts#L4-L9) in each Show database. The R2 TOML design uses version 1. Initialize the typed-column schema as version 2 only in an empty application database. Create its tables and record the version in one transaction. Reject version 1, unknown versions and existing application tables with missing version information before writing anything. Return a clear error explaining which version is supported and when a fresh deployment is required.

Keep database schema versions independent of content revisions and API versions. Check schema compatibility after a rewind before allowing publication. Future schema changes must define supported upgrade paths and advance the stored version only after successful conversion.

### Agreed CLI and Worker compatibility

Use management API protocol version 2. Keep `GET /v1/capabilities` as the discovery endpoint. Its response includes `{"protocol_version": 2}`. The CLI checks compatibility before remote management operations, including before staging uploads. If discovery is missing or the version is unsupported, stop and report `unsupported_worker` with guidance on matching CLI and Worker versions. Never fall back to protocol 1.

The Worker independently rejects incompatible management requests before applying changes, even if the caller skipped discovery. Public feed and media requests require no protocol negotiation. Version the Castloop release, API protocol, database schema and content revisions independently. The protocol and schema both start this release at 2 and may advance separately.

## Agreed backup and recovery strategy

Use Cloudflare point-in-time recovery (PITR) through Castloop for recent recovery of an existing Show. Document `cf durable-objects export` as an optional offline SQLite download. Retire Castloop’s JSON export and file-based restore commands, endpoints, staging and 16 MiB envelope limit in the new release. Do not build a chunked replacement or a scheduled backup service. Keep `castloop recover` for retrying delivery from current intent without rewinding the database.

Restoring a downloaded file, recreating a lost DO, moving a database to another installation and recovering beyond the PITR window are outside this release. Administrators must protect R2 media separately.

- **SQLite file export.** [Cloudflare CLI](https://developers.cloudflare.com/api/tooling/durable-objects/export/) can download a single SQLite file for a named Show DO. The default cold-storage snapshot may lag recent writes. Record and verify the exported bookmark. The [beta REST export](https://developers.cloudflare.com/api/durable-objects/namespaces/methods/export/) returns a ZIP with SQLite and WAL files. Treat an `INCOMPLETE.txt` entry as a failed backup. The [public DO API](https://developers.cloudflare.com/api/durable-objects/) lists no corresponding file import. Export bypasses Castloop's JSON limit but cannot by itself restore a replacement installation.
- **Point-in-time recovery.** The [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) can rewind one DO's entire SQL and KV state within the past 30 days. Choose a bookmark or approximate timestamp, schedule recovery for the next session and restart the object. Save the returned undo bookmark outside the restored DO. Local development does not support PITR. [Workers Free supports SQLite DOs](https://developers.cloudflare.com/durable-objects/platform/pricing/). Verify SQLite download and PITR on a disposable Free deployment before relying on them.

PITR rewinds the entire Show, including metadata history and delivery records. The rewind itself leaves R2 media, RSS and CDN caches unchanged. Require administrator confirmation before reconciling public delivery and rescheduling alarms.

### Agreed restore hold

The Show DO creates `<show-id>/_maintenance/restore.json` in management R2 before scheduling PITR. Record a unique hold ID, Show ID, mode, start time and target bookmark. Follow the [write order](#pitr-and-rebuild-protocol) below. Add the undo bookmark returned by the restore API before requesting restart. This temporary object survives the database rewind. Exclude it from media inventory and cleanup.

Set the in-memory hold when starting recovery. On each DO startup, check the marker before accepting updates or processing alarms. Cache the result for that DO instance. If the marker cannot be read reliably, report the error and keep updates and scheduled publication paused. A missing undo bookmark after interruption must not release the hold. Allow read-only diagnostics and explicit recovery controls.

Keep the marker across CLI disconnection and failed rebuilds. Delete it after successful recovery or a verified safe cancellation, then clear the in-memory hold. A failed deletion leaves the Show paused and reports the failure.

### Agreed CLI-controlled full rebuild

1. `castloop restore` pauses updates and scheduled publication for the target Show across the PITR restart. Keep existing public delivery intact during review. Allow read-only diagnostics with `castloop check`.
2. `castloop restore-resume` checks the schema, discovery placeholder and required sources in bounded requests. Preview the intended restored publication set, including overdue releases. Warn that a rewind can bring back withdrawn Episodes. Require confirmation of the rebuild and downtime. No pre-recovery delivery snapshot or diff is required.
3. Clear only the target Show's delivery prefix and purge its cache. The CLI drives successive requests to copy all eligible media directly between R2 buckets. Reuse the migration A3 batching design. Keep management media intact.
4. After SQLite confirms all required copies for this attempt and revision, generate the complete feed once for a published Show. Leave a stopped Show offline. Purge the affected cache, recalculate alarms and release the hold.

An interruption before confirmation leaves public delivery intact. Failure or disconnection during the rebuild can extend downtime. Keep the hold until successful completion. Rerun `restore-resume` from the beginning without repeating PITR or resuming at a saved batch number. Routine edits and scheduled publication remain independent of this CLI workflow. For a current-intent rebuild, rerun `castloop recover <show-id> --rebuild` instead.

### Free plan assessment for a clean rebuild (2026-12-20)

The administrator accepts temporary downtime during an explicit rebuild. For 1,000 published Episodes with one cover, a clean rebuild needs 1,001 media copies and one feed write. The [current copier contract](../../packages/worker/src/copy-contract.ts) caps each attempt at 101 copies and sends four items per call. Removing the cap alone would require 251 calls, exceeding the [32 Worker invocations per request](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/). Checking all sources in one invocation also exceeds the [Free internal service limit](https://developers.cloudflare.com/workers/platform/limits/#subrequests). The [previous 100-Episode recovery](../verification.md#copy-delegation-representative-large-objects) took about 43 seconds. It does not establish 1,000-Episode feasibility.

Reuse the CLI-controlled batches proposed for migration A3. Before deleting anything, check the required sources in batches against a fixed restored revision. Stop on missing or unreadable sources. After confirmation, list and delete only the target Show's delivery prefix using [R2 pagination and bulk deletes](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/). Keep management media intact. For custom domains, [purge the prefix](https://developers.cloudflare.com/cache/how-to/purge-cache/) after removal and after rebuilding. Avoid per-batch purges.

Start with 50 media objects per independent CLI request (21 requests, at most 13 copier calls each). Ignore rewound delivery success records when deciding what to copy. Confirm all copies for this attempt before rendering the complete feed once. A failed attempt starts over. Do not rerun an archive-wide check for each batch. Verify final rendering, SQL row use and end-to-end time on Free before adopting the batch size.

[R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/) includes 10 GB-month of storage. At 30–50 MB per Episode, keeping two copies of 1,000 Episodes for a full month requires roughly 60–100 GB-month before older versions. Deleting the delivery prefix first avoids retaining a third full set. The standing storage cost is independent of the recovery frequency.

## Technical Plan

### Data flow

```text
Local TOML or direct CLI edit
    | authenticated preview or submit with inline TOML
    v
Management Worker ---> Show DO ---> SQLite versions, asset ledger and outcomes
                            |                 |
CLI --- direct upload ---> management R2      | eligible versions
                            |                 v
                       copier Worker     complete RSS
                            |                 |
                            +--> delivery R2 <-+
                                       |
                             delivery Worker or CDN
```

The CLI coordinates large rebuilds. The Show DO owns acceptance, eligibility, delivery and alarms. Ordinary publication runs with the CLI offline. Existing installations remain on their original release and resources.

### SQLite schema 2

Define the schema in [storage.ts](../../packages/worker/src/storage.ts). Add a Worker module for mapping typed rows to the [domain schemas](../../packages/domain/src/validation.ts). Use bound SQL parameters. Store text as TEXT, flags as 0 or 1, and counters, sizes and epoch milliseconds as INTEGER. Use NULL for absent optional values, preserving explicit false and empty strings. Keep TOML schema version 1 independent of storage version 2.

| Table and key | Columns and invariants |
| --- | --- |
| `schema_meta(singleton)` | Store `schema_version = 2`. Validate the version before creating indexes or touching application rows. |
| `show_control(singleton)` | Show ID, monotonic acceptance revision within the current database history, current and published version references, deleted flag, delivery origin and migration state, last operation receipt and acceptance time. |
| `episodes(episode_id)` | Unique stable GUID, current and published version references, deleted flag and [status](cli-management.md#L123-L129) (`draft`, `unpublished`, `scheduled`, `publishing`, `published` or `error`). Keep the ID and GUID reserved on deletion. |
| `show_versions(revision)` | TOML hash, acceptance time, publish, title, description, website, language, author, artwork, explicit, timezone, type, copyright, complete, Apple verification, admin name/email, presence flags for admin and categories, nullable cover object key. |
| `show_categories(revision, position)` | Ordered category name and optional subcategory. Preserve an explicitly empty category list. |
| `episode_versions(episode_id, revision)` | TOML hash, acceptance time, publish, title, description, original typed publication datetime encoded as local or offset text, resolved timezone and instant, website, explicit, Episode and season numbers, Episode type and nullable audio object key. |
| `source_assets(object_key)` | Typed [media fields](#agreed-media-references), asset kind, Episode ID where applicable, upload operation, stored time, artwork dimensions, color and alpha, cleanup claim and state. Allow unknown facts for unregistered inventory discoveries. |
| `publication_outcomes(target)`, `delivery_refs(target)`, `source_pins(object_key, execution_id)` | Retain delivery errors, attempts, public paths, version and asset references and transient protection for in-use sources. Remove the aggregate TOML snapshot. Read delivered metadata through published version references. |
| `rebuild(singleton)` | Temporary [recovery state](#pitr-and-rebuild-protocol) with hold ID, phase, attempt ID, revision, evaluation time and expected, verified and confirmed media counts. Populate attempt fields at preview. |

Use the accepted Show revision as the version number for all entities changed by a transaction. Numbers can skip within an Episode. New entities start with a null published reference. Join current rows by primary key for browsing, validation and scheduling. Join published rows for an explicitly permitted withdrawal during an invalid Show edit. Keep the existing claim index and unique GUID constraint. Check query plans with 1,000 current Episodes and multiple historical versions. Add indexes only for measured needs.

### Management API and CLI

Keep the existing authenticated route paths in [index.ts](../../packages/worker/src/index.ts). For this plan, require `Castloop-Protocol: 2` on all management requests except capability discovery. Check it before dispatch. Require body versions where defined to agree. Return protocol 2 in responses. Reject old clients with a structured compatibility error. Update [contracts.ts](../../packages/domain/src/contracts.ts) and [api.ts](../../packages/cli/src/api.ts) together. Keep CLI JSON output versioning separate.

The table uses paths relative to `/v1/shows/{showId}/` except where absolute.

| Route | Request and result |
| --- | --- |
| GET `/v1/capabilities`, GET `/v1/shows` | Discover protocol support, then list verified Show summaries with the existing cursor and incomplete-list diagnostics. |
| GET `info`, `episodes`, `episodes/{id}` | Retain filters, counts, limits, ordering and separate Show status. Project list fields in SQL. Return full metadata and hash on detail reads. |
| GET `snapshot` | Return revision, entries with ID, canonical TOML and SHA-256, and next cursor. Bound the encoded page size. Reject a changed revision on subsequent pages and restart pull. |
| POST `preview`, `operations` | Use the same inline TOML items, IDs, create or hash guards, time intent and consent. Keep the operation ID for replay on submit. Media operations carry the staged object reference and facts. Return accepted revision, target hashes, validation issues and delivery state. Preview writes nothing. |
| GET `check` | Page diagnostics by revision and cursor. Bound media probes per call. Report missing sources, public delivery problems and incomplete checks separately. |
| POST `recover`, inventory and cleanup routes | Support explicit delivery retry and current-intent rebuilds, inventory and claim/complete behavior. Protect current, published, pinned and active assets. Exclude placeholders and restore markers. |
| POST `restore`, `restore-resume` | Replace file input with target time or bookmark. Return hold status after reconnect. Resume requests cover preflight, confirmed reset, ordered copy batches and finalization. |
| Legacy GET `export` and JSON restore | Remove CLI file export, snapshot upload and file ingestion, including obsolete domain schemas and tests. Document the separate Cloudflare download command. |

Cap each snapshot and check page at 1 MiB of UTF-8 JSON including envelope and cursor. Start with at most 50 R2 probes per check or rebuild verification request. Stop at the first bound. Return the next cursor or offset and identify any single entry that cannot fit. Tune probe counts after live tests.

Define shared TypeScript schemas and CLI/Worker fixtures for these actions.

- `restore` accepts `start` with a confirmed Show and exactly one time or bookmark, `status`, `undo` and `cancel`. Return the hold ID, mode, outcome, undo availability and allowed next actions.
- `restore-resume` and the rebuild mode of `recover` use `preview`, `verify`, `reset`, `copy` and `finalize`. Bind post-preview requests to hold ID, attempt ID, revision and evaluation time. Require the next offset on verify and copy. Reset requires explicit consent to the previewed publication set and downtime.
- Test exact limits, one byte over, Unicode, JSON escaping and stale cursors. Return structured errors and safe next actions for pending or unknown recovery, unavailable undo, stale attempts, incomplete verification and missing consent.

### Editing and conflict detection

1. In [toml.ts](../../packages/domain/src/toml.ts), serialize validated fields in schema order with stable newline and datetime formatting. Resolve omitted Episode timezones on acceptance and preserve the stored instant across Show timezone edits. Recompute only for changed time input. Test equivalent output under Bun and the Worker runtime.
2. Hash the UTF-8 canonical TOML returned by the server for `--if-hash`. Keep a separate hash of actual local bytes in [workspace.ts](../../packages/cli/src/workspace.ts). A media-only version may retain the TOML hash. Always carry forward the latest asset key on a text edit. Keep revision checks for asset changes. Preserve unsent local edits, conflict backups and direct edits without a workspace.
3. Check syntax and schema before upload. Enforce 256 KiB per submitted and regenerated TOML and 1 MiB per encoded mutation. Preflight the entire ordinary push locally. If it cannot fit, reject before sending and identify the affected files. Do not silently split an atomic edit. Explicit bulk workflows may submit separate bounded requests while the Show is stopped.
4. In [show.ts](../../packages/worker/src/show.ts), check a matching receipt before stale guards. Share preparation with preview. Recheck target hashes and dependencies at commit. Allow unrelated edits when their dependencies still hold. In one synchronous SQL transaction append versions, update selections, ledger, receipt and pending outcomes. Return publication issues for accepted drafts. Perform external I/O outside that transaction. Reject malformed TOML, unknown fields and wrong types before mutation. Accept structurally valid incomplete drafts. A missing title, missing audio or other required publication data prevents publication of that version. Test both outcomes in preview and submit.
5. Stage pull results locally until all pages pass the snapshot check. On conflict preserve the existing `.bak` behavior. Advance baselines only for confirmed changes. Never reuse old R2 object references as protocol 2 metadata guards.

### Publication and recovery

- Assemble the entire feed from SQLite. Keep long descriptions out of list queries. Capture the intended revision and guard final delivery updates. Preserve existing behavior for invalid Episodes, invalid Show edits, withdrawal and stable GUIDs.
- If a Show edit fails validation and one Episode must be withdrawn, rebuild using the published Show version and remaining published Episode versions. Protect media needed by current selections, successful delivery and active work.
- Test alarm publication with the CLI offline. Keep explicit recovery from the beginning for a failed publication. Share the full rebuild batch mechanism with migration A3.

In [candidate.ts](../../packages/worker/src/candidate.ts), for ordinary publication select current versions and their registered media facts. Reuse the domain readiness, selection and RSS escaping rules. Exclude invalid Episodes and withdraw their public media. Block new releases for an invalid Show while retaining successful delivery. Permit confirmed stops and deletion. Capture one revision and evaluation time, then recheck the revision before applying delivery results. Avoid writing unchanged Episode outcomes or published pointers on every rebuild.

Before loading full descriptions, estimate aggregate bytes with bounded SQL projections. Account for drafts read during preparation, XML escaping, fixed markup and simultaneous buffers. Use the same measured budget for preview, ordinary and scheduled publication, recovery and rebuild preflight. Check before changing delivery. On overflow preserve existing delivery, distinguish accepted edits from delivery failure and report estimated size, supported size and how to reduce descriptions. Keep explicit stops and deletions available.

Count required copies including artwork before public changes. If the ordinary 101-copy limit would be exceeded, preserve delivery, report the accepted revision and direct the administrator to `castloop recover <show-id> --rebuild`. Never trigger a destructive rebuild automatically. For this command, require a valid Show for publication and create a current-intent hold without a rewind target. Skip PITR and undo. Use the same verified preview, confirmation, reset, batches and finalization as `restore-resume`. Keep GUIDs stable.

In [publication.ts](../../packages/worker/src/publication.ts), keep the existing copier for changed media. Update published references only after the relevant delivery succeeds. Record failed attempts for explicit recovery. A scheduled release reaches published status only after success. Recalculate the next alarm after delivery or repair. Attempt mail only when configured. Record unavailable or failed notification separately. Keep recipient addresses out of diagnostics. Change [management.ts](../../packages/worker/src/management.ts) and the delivery-domain migration path to read version references without recopying audio.

### PITR and rebuild protocol

Implement the hold in the Show DO and replace the contents of [Worker restore](../../packages/worker/src/restore.ts) and [CLI restore](../../packages/cli/src/restore.ts). Never hold a SQL transaction open across requests.

1. Authenticate, confirm the Show and target, exclude concurrent work and pause mutations. Resolve the bookmark first. Commit a fresh random hold ID in the temporary SQLite row, then persist the same ID in the management R2 marker. Only then schedule PITR. A SQL row alone grants no authority. Save the returned undo bookmark externally before requesting restart. A reconnect to the scheduling session reports restart pending.
2. On a fresh DO session, read the marker, validate schema and Show identity, then compare IDs before replacing any row. Under the single-writer rule, a matching ID still in the pre-rewind phase means the rewind did not occur. Allow explicit retry or cancellation of that unperformed request. Absence of this fresh ID in a valid database indicates that the rewind occurred. Discard any restored attempt and record the verified outcome with the external ID so later restarts recognize it. A missing undo bookmark disables undo. A failed read or incompatible schema proves nothing. Keep the hold on uncertainty, permit diagnostics and resolve any pending restart before a newly confirmed recovery to a valid bookmark.
3. Apply the same sequence with a fresh ID for undo. Retain the previous hold information until the new marker is durable. Cancellation of an unapplied undo returns to the prior hold. Require fresh preview and consent after either rewind. Permit cancellation of a current-intent rebuild before reset. Never cancel into normal operation after destructive work begins.
4. Start a new attempt at preview under the active hold. Store the ordered selection in `rebuild_media(position, object_key, path)` for this attempt only. Clear it on a new attempt or release. Fix the revision and evaluation time. Check schema, placeholder, origin and rendering budget. Record the attempt ID and expected media count with zero verified and confirmed counts. The DO derives keys in stable order and accepts only the next offset. Advance the verified count only after checking every source on the page. Invalidate the preview on failure. Mark verification complete explicitly, including an empty selection.
5. Under the Show guard, require the matching hold, attempt, revision, instant, completed verification, equal verified and expected counts and explicit consent. Consume consent once. Clear only this Show’s delivery prefix and purge before enabling copies. Reject skipped checks, direct reset, stale or replayed consent and missing final-page sources without changing public keys.
6. The CLI requests the next ordered group by hold ID, attempt ID and offset. The DO derives keys from SQLite in stable order, verifies ownership and delegates copies. Advance the confirmed count only after successful completion of that exact group. Reject gaps, stale attempts and revisions. The count proves completeness for finalization. Discard it on a fresh attempt. A failed copy or interrupted run requires another confirmed reset.
7. Require the same active hold and attempt and equal confirmed and expected counts before writing RSS. Rebuild delivery references from this attempt, clear obsolete references and recalculate the next alarm including releases that became due during recovery. Complete the [hold release](#agreed-restore-hold) before normal work resumes. Test an interrupted finalization and verify that the next attempt can start cleanly.

### Implementation phases and exit criteria

| Phase | Change | Evidence before moving on |
| --- | --- | --- |
| A. Contracts | Domain codecs, typed mappings, protocol fixtures and workspace hashes | Round trips preserve omitted fields, offsets, categories, incomplete drafts and stable hashes. Legacy protocol requests fail safely. |
| B. Storage | Schema initialization, version selection, media ledger, placeholder and inventory | Reopen a new database, reject schema 1 unchanged, exercise concurrent guards, media replacement, logical deletion and cleanup protection. |
| C. Management | Switch Worker and CLI together to inline TOML, SQL list queries, paged pull and check | Exercise two workspaces, interrupted pull, unpushed edits, replay, oversized batches and matching preview and commit outcomes. No TOML reaches R2. |
| D. Publication | Replace archive reads, integrate alarm, withdrawal, recovery and delivery-domain changes | Add one Episode to 999, assert unchanged sources receive no R2 probes, verify GUIDs and invalid Show withdrawal. |
| E. Recovery | Remove legacy export and restore, implement marker, PITR and CLI-controlled rebuilds | Simulate failures before deletion, during copy and at finalization. Verify isolation of a second Show and restart from zero. |
| F. Free deployment | Run disposable tests, update English and Japanese guides, CLI skill and release notes | Record results in [verification](../verification.md). Confirm resource cleanup, no unresolved P0/P1 issues and explicit fresh-install guidance. |

Keep each phase on the feature branch and commit tested changes separately. Test each phase’s new behavior. Diagnose existing test failures and document any temporary failures caused by unfinished later phases. Require the full suite to pass when implementation is complete. Preserve a working release on the original resources. Do not deploy intermediate builds. Before release run `bun run test:domain`, `bun run test:cli`, `bun run test:workers`, `bun run typecheck` and `bun run verify:bundles`. Extend `bun run test:live` with an opt-in scale and PITR scenario. Keep normal smoke tests small. A failed trial leaves the existing deployment untouched.

### Management, backup and compatibility

| Area | Impact | Required work |
| --- | --- | --- |
| [Registration and validation](../../packages/worker/src/show.ts) | High | Replace TOML object selection, update operation fingerprints and version storage, preserve replay and stale-write checks |
| [CLI operations](../../packages/cli/src/operations.ts#L108-L117) | High | Remove the full Show check currently called before audio upload. Validate the Show and affected Episode directly. Keep R2 credentials for media |
| [Show listing](../../packages/worker/src/index.ts#L587) | Medium | Test delimiter listing with only the trailing-slash object, after restore and after media cleanup. Verify SQLite filters abandoned creations |
| [Checks](../../packages/worker/src/show.ts#L73-L117) and cleanup | High | Page full media checks across invocations, retain revision consistency and protect selected media. Exclude TOML from the new media ledger |
| [Export](../../packages/worker/src/export.ts) and [restore](../../packages/worker/src/restore.ts) | High | Remove JSON snapshot handling. Implement same-Show PITR and document optional SQLite download |
| Scheduling, routing and redirects | Medium | Replace reliance on selected TOML keys for withdrawal and finish. Keep read-only behavior while forwarding |
| Media transport and delivery | Low | Retain direct uploads, copier, public paths, range support and CDN behavior |

The [SQLite-backed Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/) include 1 GB per object and 5 GB across a Free account. At 10 KB per Episode, 1,000 current versions occupy about 10 MB before indexes, history and delivery state. Measure storage, row operations, peak memory and CPU with realistic descriptions. Budget exported data separately. Avoid making a single unbounded row or response the unit of storage or transport.

## Alternatives Considered

The [live measurements](#why-this-needs-a-separate-decision) show why routine publication must avoid reading every object in R2. They do not compare SQLite layouts or establish a CPU bottleneck in RSS rendering.

### Metadata and history

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Keep authoritative TOML in R2 and cache it in SQLite | Preserve the existing source archive and accelerate reads | Rejected by author: two copies require rules for invalidation, rebuilding and resolving disagreement. |
| Split archive reads across requests | Preserve the R2 layout | Rejected by author: every edit still reads the entire archive. Scheduled releases would need to coordinate several requests while the CLI is offline. |
| Store each record as JSON in SQLite | Add fields without changing the table | Rejected by author: common filters would extract JSON fields or require extra indexes. Typed columns support direct queries. Individual future fields remain open to reconsideration. |
| Store original TOML bytes in SQLite | Retain comments, field order and spacing | Rejected by author: those details can be discarded on pull. Storing source text would require repeated parsing or separate query fields. |
| Retain only current and published versions, or cap history at a fixed count | Bound storage growth | Rejected by author: both discard older edits. A fixed cap also needs pruning rules for versions still in use. Full history costs more space and leaves pruning for later. |
| Probe every source during each feed rebuild | Detect manual R2 deletions sooner | Rejected by author: even after moving TOML, 1,000 audio checks consume the internal request budget. Explicit checks can find missing objects in batches. |

### Show discovery and upgrades

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Add a catalogue DO | List Shows from a single registry | Rejected by author: synchronizing a second registry adds work for installations with only a few Shows. |
| Combine all Shows in one DO | List and query Shows in one database | Rejected by author: independent Shows would share one object's limits. |
| Write a separate `.show` file | Keep empty Shows discoverable | Rejected by author: the zero-byte trailing-slash object already serves this purpose. |
| Provide a converter or upgrade in place | Carry legacy data into schema 2 | Rejected by author: conversion would need to preserve both accepted and published versions across storage models. This release accepts a fresh installation and leaves old resources intact. |

### Backup and recovery

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Maintain chunked JSON export and file restore | Support portable recovery beyond the PITR window | Rejected by author: this would require a separate transfer, consistency and validation protocol. The accepted scope covers recent recovery of an existing Show. |
| Restore directly from a downloaded SQLite file | Recreate a lost DO from a local copy | Deferred. The [public API](https://developers.cloudflare.com/api/durable-objects/) documents export without a matching file import. |
| Save the restore hold in Show SQLite alone | Keep operational state in one database | Rejected by author: PITR can rewind the hold itself and allow scheduled publication before confirmation. |
| Compare the restored state with a saved delivery snapshot | Reduce copying and downtime | Rejected by author: preserving and comparing pre-rewind state adds complexity. Temporary downtime is acceptable during explicit recovery. |
| Run all copies in one request or chain alarms | Finish without a connected CLI | Rejected by author: one request exceeds the [invocation budget](#free-plan-assessment-for-a-clean-rebuild-2026-12-20) at the target scale. Alarm chains need extra failure handling. CLI batches can report failure directly and restart the rebuild. |

## Detailed Implementation Plan

Paths in the tables are relative to the repository root. Each row is a change to an existing file unless marked **add** or **remove**. Keep shared files in the phase that first needs the change and extend them in later phases as listed. Land the protocol switch across client and server on the feature branch. Release only the complete set.

### A. Define the shared data and wire formats

| Files | Work and reason |
| --- | --- |
| `packages/domain/src/validation.ts`, `packages/domain/src/toml.ts` | Enumerate supported fields in a stable order and reconstruct the correct Temporal type before serialization. Preserve absent flags, empty tables and ordered categories. Share one canonical UTF-8 representation for pull and hashing. |
| `packages/domain/src/time.ts`, `packages/domain/src/management.ts` | Resolve time input once. Compare normalized local or offset time and timezone to detect a real scheduling edit. Carry the resolved instant through title edits and Show timezone changes. Preserve existing ambiguity and consent rules. |
| `packages/domain/src/contracts.ts`, `packages/domain/src/index.ts` | Define protocol 2 requests, responses, compatibility errors, inline guarded metadata, paged checks and restore controls. Export shared definitions. Keep identity, GUID, media reference and replay validation. Separate old file snapshot types until their removal in E. |
| `packages/cli/src/workspace.ts` | Store the last remote canonical hash separately from the exact local hash at synchronization. Version pending receipts containing inline input. Reject incompatible pending operations before replay and retain the local files. |
| `packages/domain/test/metadata.test.ts`, `packages/domain/test/time.test.ts`, `packages/domain/test/management.test.ts`, `packages/domain/test/contracts.test.ts`, `packages/cli/test/workspace.test.ts` | Cover both datetime forms, a repeated daylight-saving hour, schema-invalid input, omitted versus false, empty categories, Unicode, byte limits, formatting-only differences and stale guards. Verify that a media-only version cannot overwrite a newer text edit. |

### B. Build the per-Show database and media ledger

| Files | Work and reason |
| --- | --- |
| `packages/worker/src/storage.ts` | Implement the [schema 2 tables](#sqlite-schema-2) including the temporary rebuild row from the restore protocol. Inspect existing application tables and version before writing. Initialize in one transaction. Keep operation results small by storing IDs, fingerprints and outcomes without inline TOML. |
| **Add** `packages/worker/src/versions.ts` | Map typed Show, category, Episode and media rows to domain values. Provide helpers for current and published selections, insertion, hash guards and bounded reads. Keep acceptance and delivery pointer updates distinct. |
| `packages/worker/src/show.ts`, `packages/worker/src/objects.ts` | Validate staged media identity and ownership before acceptance. Insert ledger entry and immutable version in the same transaction as the pointer, revision and receipt. A replay returns the prior result. Replacing media preserves the GUID. Create the trailing-slash placeholder before first acceptance. |
| `packages/worker/src/source-ownership.ts`, `packages/worker/src/inventory.ts`, `packages/worker/src/cleanup.ts` | Restrict source registration to owned media keys. Skip the exact discovery and maintenance keys. Keep abandoned uploads discoverable. Resolve cleanup protection through current, published and active references and recheck at claim time. A historical reference alone does not protect a retired file. |
| `packages/worker/test/acceptance.test.ts`, `packages/worker/test/episode.test.ts`, `packages/worker/test/updates.test.ts`, `packages/worker/test/objects.test.ts` | Exercise fresh creation, restart, unsupported databases, duplicate IDs, transactional rollback, invalid drafts and replacement while an earlier version remains public. Compare canonical bytes with phase A fixtures. |
| `packages/worker/test/inventory.test.ts`, `packages/worker/test/cleanup.test.ts` | Cover abandoned uploads, changed selection between preview and claim, historical media removal, Show deletion and survival of both reserved keys. |

### C. Switch management operations and local editing together

| Files | Work and reason |
| --- | --- |
| `packages/worker/src/index.ts`, `packages/cli/src/api.ts` | Implement the [route table](#management-api-and-cli). Authenticate discovery. Check the protocol before dispatch or staging. Validate request and response sizes in bytes. Bind cursors to Show, revision and last emitted ID. Return an explicit restart error on revision mismatch. |
| `packages/worker/src/management.ts`, `packages/worker/src/show.ts`, `packages/worker/src/storage.ts` | Replace JSON extraction and R2 metadata reads with typed projections. Preserve status, title search, ID, number, date and ordering filters, counts and stable ties. Use one preparation path for preview and submit. Recheck guards under the SQL transaction. Page diagnostics separately from list queries. |
| `packages/cli/src/main.ts`, `packages/cli/src/metadata.ts`, `packages/cli/src/management.ts` | Discover Shows through the Worker. Stage pull pages locally. Compare both hashes before installation. Leave local-only edits intact, back up divergent edits and refuse direct updates over dirty files. Submit one bounded inline batch per ordinary push. Retain local creation, stdin and description-file handling, JSON output and exit codes. |
| `packages/cli/src/operations.ts`, `packages/cli/src/cleanup.ts`, `packages/cli/src/r2.ts` | Use verified Show listing and focused detail reads. Remove direct TOML download, staging and prefix-based CLI discovery. Keep S3 credentials for direct media transfers and maintenance that accesses R2. Collect all check pages before declaring success. |
| `packages/cli/test/api.test.ts`, `packages/cli/test/commands.test.ts`, `packages/cli/test/r2.test.ts`, `packages/worker/test/management.test.ts`, `packages/worker/test/routing.test.ts` | Verify compatibility in both directions, no writes on failed discovery, cross-page changes, byte limits and unchanged agent output. Exercise metadata-only commands without CLI R2 credentials. Verify that a direct client cannot bypass the protocol check. |
| `packages/cli/integration/local-integration.test.ts`, `packages/worker/test/local-integration/bridge.mjs` | Run two workspaces against local Workers. Detect unexpected TOML object operations. Cover interrupted pull, a stale edit, successful retry, media upload and discovery of a Show without assets. |

### D. Rebuild RSS from selected rows

| Files | Work and reason |
| --- | --- |
| `packages/worker/src/candidate.ts`, `packages/worker/src/management.ts` | Select current rows once for a consistent candidate. Feed the existing domain selection and rendering functions. For withdrawal under an invalid Show, read the last delivered versions and exclude withdrawn items. Keep normal preview free of archive media probes. |
| `packages/worker/src/publication.ts`, `packages/worker/src/index.ts` | Compute media changes from selected keys and successful delivery references. Verify replacements before public deletion. Retain the per-Show runner, alarm and explicit recovery. Advance published pointers only for the delivered revision. Avoid rewriting every unchanged row. |
| `packages/worker/src/delivery.ts`, `packages/worker/src/notification.ts` | Validate the configured origin after a rewind. Read notification recipients from accepted Show fields and preserve failure reporting across delivery attempts. Keep the existing public URLs, cache purge and audio-copy transport. |
| `packages/worker/test/archive.test.ts`, `packages/worker/test/publication.test.ts`, `packages/worker/test/updates.test.ts` | Replace R2 metadata fixtures and old request-count expectations. Instrument reads and writes. Check zero unchanged audio probes on ordinary edits, complete RSS, failed delivery, scheduled releases and stable GUIDs after replacement. |
| `packages/worker/test/migration.test.ts`, `packages/worker/test/delivery.test.ts`, `packages/worker/test/notification.test.ts` | Verify origin changes reuse audio, a restored origin must be configured and failed alarms report the intended recipient without exposing credentials. |

### E. Replace file restore with PITR

| Files | Work and reason |
| --- | --- |
| **Remove** `packages/domain/src/export.ts`, `packages/worker/src/export.ts`, `packages/cli/src/export.ts`, `packages/domain/test/export.test.ts`, `packages/worker/test/export.test.ts` | Retire the old envelope, object traversal, file writer and tests for a format no longer produced. Preserve incompatible-request tests in the route and command suites. |
| `packages/domain/src/index.ts`, `packages/domain/src/contracts.ts`, `packages/cli/src/main.ts`, `packages/cli/src/api.ts`, `packages/cli/src/r2.ts` | Remove old exports, command help, file upload and acceptance paths. Keep ordinary delivery recovery separate. Map restore time, Show ID, confirmation and resume to the new contract. |
| `packages/worker/src/restore.ts`, `packages/worker/src/index.ts` | Implement the [PITR sequence](#pitr-and-rebuild-protocol). Check the marker on startup before serving mutations or alarms. Gate cleanup as well. Persist the undo bookmark before intentional restart. Expose hold information to diagnostics without logging the marker contents. |
| `packages/worker/src/publication.ts`, `packages/worker/src/copy-contract.ts` | Share the rebuild driver between current-intent recovery and PITR. Extract reusable prefix deletion and bounded delegation. Keep the ordinary copy limit. Check a batch against the active attempt and derive the next keys from the fixed candidate. Keep the existing four-item copier. Finalize only after all expected copies, including artwork, succeed. |
| `packages/cli/src/restore.ts` | Drive preflight, confirmation, reset, ordered requests and finalization. On failure identify the Show and explain whether to inspect the hold or restart the rebuild. No automatic rewind retry. | Extend `packages/cli/src/operations.ts` and `packages/cli/src/main.ts` for `recover --rebuild` using the same driver.
| `packages/worker/test/restore.test.ts`, `packages/worker/test/routing.test.ts`, `packages/cli/test/commands.test.ts`, `packages/cli/integration/local-integration.test.ts` | Replace file-based tests. Simulate restart and bookmark failures locally. Test disconnects before and after scheduling, repeated restarts, lost undo, a rewind into an old attempt, skipped verification, rejected reset, a stale attempt, duplicate batch, missing source, stopped Show, interrupted deletion, failed purge and marker cleanup. Reserve real PITR for phase F. |

### F. Verify the release and publish operating instructions

| Files | Work and reason |
| --- | --- |
| `packages/cli/integration/live.ts`, `scripts/live/cloud.ts`, **add** `packages/cli/integration/live-recovery.ts` | Reuse disposable deployment and cleanup. Add an opt-in run that creates up to 1,000 synthetic Episodes in bounded operations. Capture a bookmark, change public state, rewind, interrupt one attempt and retry. Check RSS, selected media and another Show before teardown. Restrict cleanup to the test resources. |
| `scripts/live/cloud.ts`, `packages/cli/test/live.test.ts` | Persist resource IDs and the two allowed Show IDs locally before seeding. Before deletion enumerate all pages in both disposable buckets and reject foreign keys outside the exact allowed prefixes. Delete in bounded groups. Verify emptiness and resource removal before clearing the local record. Test interruption, cleanup retry, pagination and foreign keys. |
| `packages/cli/test/live.test.ts`, `docs/verification.md` | Test option validation and cleanup on failure. Record actual counts, timings, limits and any unavailable metrics. Distinguish local simulations from real PITR evidence. |
| `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/deployment.md` | Publish fresh-install notes in the GitHub Release. Announce the fresh-install requirement and matching protocol. Explain that schema 1 remains on its old deployment. Document credentials by operation and the limits of local SQLite downloads. |
| `docs/getting-started.md`, `docs/getting-started_ja.md`, `docs/operations.md`, `docs/migration-and-restore.md`, `skills/castloop/SKILL.md` | Update examples for canonical pull, conflict resolution, media checks, hold inspection, undo, downtime and full rebuild. Distinguish delivery retry from database rewind and explain the separate R2 backup responsibility. |
| `AGENTS.md`, `docs/designs/castloop-mvp.md`, `docs/designs/cli-management.md`, `docs/designs/metadata-storage.md` | Maintain the design links and compatibility boundary. Update implementation status after verification. Preserve the migration checkpoint for the separate migration review. |

Run the [phase checks](#implementation-phases-and-exit-criteria) and the release checks below. Keep the public delivery Worker, deployment bindings, dependencies and release workflows unchanged. If evidence requires a change to those boundaries, document it before expanding the plan.

## Verification before release

- Test a protocol 2 CLI against a protocol 1 Worker and a missing discovery endpoint. Neither case may stage an upload. Send legacy mutation requests directly to a protocol 2 Worker and verify no state changes. Verify compatible clients can operate across different application releases.
- Restart the Show DO during a restore hold. Verify that updates, cleanup and due alarms cannot publish or mutate the Show, diagnostics remain available and successful completion removes the marker. Repeat with a missing undo bookmark and an interrupted CLI.
- Verify fresh initialization and reopening. Confirm legacy, unknown and unversioned nonempty databases produce explicit errors without changing existing data. Verify that legacy file restore cannot modify the installation.
- Repeat 100 → 101, 499 → 500 and 999 → 1,000 on disposable Free resources. Build each published baseline in bounded increments within mutation and copy limits, counting artwork. Pace cache purges where enabled. Verify the baseline feed and media before timing the last addition. Use the real CLI as well as the management API. Check every expected GUID, the new enclosure and returned bytes. Record R2 calls, elapsed time, SQLite work and CPU where observable.
- At 1,000 Episodes exercise an edit, scheduled release, invalid Show followed by Episode withdrawal, missing media, explicit recovery, full check, SQLite download and PITR. Test interruption before confirmation, a withdrawal after the chosen bookmark, missing R2 sources and undo on a disposable Free deployment. Verify the chosen TOML round-trip policy, hash guards, conflict backups and Show discovery before media upload.
- Compare results with the measurements above. Require complete publication without omitted Episodes and no full-archive R2 scan on a routine change. Optimize XML generation only if measurements justify it.
- Test first publication, stop and republication with artwork and 100, 101 and 1,000 Episodes. Verify the ordinary boundary and the confirmed rebuild path without PITR. Check GUIDs and ensure the new feed appears only after all copies succeed.
- Measure realistic, long and escape-heavy descriptions and excluded drafts on Free up to 1,000 Episodes. Record the aggregate rendering limit and headroom from measurements. Test a supported workload and an over-budget case with unchanged public assets, including before reset. Consider streaming only if measurements justify it.

## Migration review checkpoint

The [approved migration design](migration.md) remains the record of migration goals. Its [Goldfish resolution](reviews/migration/goldfish_review_report.md) paused during A3. The original recommendations in that report predate the following decisions. No resolution batch has been applied.

- **A3.** The administrator selected CLI-controlled batches for large media copies and SQLite confirmation of completed copies. Verify the revision and all copies before publishing the complete feed. Explicit recovery starts over. The earlier chained Alarm proposal is superseded. Batch size remains provisional.
- **A5.** Import published Episodes only. Preserve original publication instants, report future dates as validation errors and set Episode publication on. Keep the Show unpublished until verification and explicit authorization. The original proposal to schedule future imports is superseded.
- **Reuse.** Preserve the RSS conversion, GUID and permalink rules, media format decisions, offline workspace, redirect requirements and review evidence.
- **Resume.** After schema 2 implementation and Free deployment verification, revisit A3 and A5 first. Update the registration, version guard, retry, backup and redirect-finish proposals that depend on R2 TOML references. Resume the remaining [consolidated actions](reviews/migration/consolidated_review_report.md) from their current dispositions. Keep unrelated decisions intact.
