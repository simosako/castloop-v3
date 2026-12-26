# Episode credits, artwork and import diagnostics

* **Author** — Akira Shimosako
* **Status** — Draft
* **Date** — 2026-12-26

## Overview

Castloop v0.5.0 will let an administrator credit a guest author or choose
a cover for a single Episode. Episodes inherit the Show defaults unless
the administrator or an imported feed supplies an override. The CLI will
show which values listeners receive and where each value came from.

Before publishing an imported Show, an administrator can review changes
locally, correct problems and verify the private upload. Agents can read
the same findings individually in JSON.

## The Problem

The [v0.4.0 playback trial](../../../verification.md#spotify-import-and-playback-on-2026-12-26)
succeeded, but importing 36 Episodes produced 75 warnings. Of these, 37
concerned matching author names and 36 concerned repeated Show artwork.
Only two described changes to the Episode descriptions. The same importer
can discard a guest credit or a distinct cover from another feed.

The distinction matters when a Show changes. A host who retires should
still receive credit for Episodes that named them explicitly. A Show that
rebrands should be able to replace its repeated cover in one place.

The upload command can also combine several problems into one message
or stop at the first validation error. Administrators may need several
attempts to discover which Episodes need edits.

## Goals

* Preserve explicit Episode credits even when they match the current Show
  author. Keep contact addresses private. Emit explicit credits as
  item-level `dc:creator` and custom covers as item-level `itunes:image`.
  Preserve Episode GUIDs and publication dates.
* During import, reuse the Show cover when the resolved URLs match or
  different URLs yield identical bytes. Avoid a second download for the
  same URL and a second stored asset for identical content.
* Let administrators inspect, set and clear each override independently
  through TOML and the CLI. Clearing an override restores inheritance.
  Changing a cover leaves the audio intact.
* Preserve current delivery if a replacement upload fails or a TOML push
  selects an invalid cover. If a selected cover becomes unavailable at
  publication, block the affected Episode and explain how to fix it in
  `castloop check`. Cover scheduled releases, withdrawal and recovery.
* Across `import`, `check --local` and `import upload`, report every
  safely detectable error, retain earlier findings on fatal failure and
  count each issue once. Group routine notices for readers and keep
  individual findings in verbose and JSON output. Only errors block progress.
* Repeat the same 36-Episode import with zero extra cover downloads,
  zero errors, zero warnings and two informational notices for removed
  HTML link attributes. Identify Episodes 20 and 19 at RSS positions
  17 and 18 respectively.

## Non-Goals

* Upgrading existing Castloop databases or import workspaces, or filling
  in missing credits and covers from earlier snapshots. Use a fresh
  installation and a new import directory. Reject incompatible versions
  before staging media or changing data.
* Deduplicating covers across Shows or automatically merging artwork
  selected by an administrator after import.
* Publishing a Show automatically after import or private upload.

## Technical Plan (Architecture)

### Private import and Episode cover registration

An import can contain several Episodes with a file named `cover.jpg`.
Each file belongs to its own Episode. The CLI stages the bytes directly in
private R2. The Show Durable Object accepts each metadata batch and its
cover selections in one SQLite transaction. The transaction covers one
batch. Earlier batches remain private if a later batch fails.

```text
RSS and media
  -> CLI import and local checks
  -> import inventory v2 and editable TOML
  -> CLI upload with the Show unpublished
       |-- validated cover bytes -> private R2
       |-- metadata.batch with cover references -> Show Durable Object
       |      |-- check object identities in R2
       |      +-- commit asset registrations and Episode versions in SQLite
       |-- separate audio uploads and registrations
       +-- verify metadata, both media roles and Show state
  -> administrator reviews the private Show before publication
```

1. In `packages/cli/src/import.ts`, record audio and optional artwork
   separately for each Episode. Resolve image URLs against the feed and
   skip the Show URL. For different URLs compare the downloaded bytes by
   SHA-256 with the Show cover. Keep only distinct overrides. Include
   retained files in the existing download budget and retry checks.
2. In `packages/cli/src/import-upload.ts`, check inventory version 2,
   management protocol 4 and target Show schema 4 independently before
   staging. A new Show uses schema 4. Stop on an incompatible existing
   Show. Validate each image with the Show cover checks before upload.
3. Assign the batch operation ID before staging. Use the private key
   `<show>/<episode>/_versions/<operation-id>/<filename>`. In
   `packages/domain/src/contracts.ts`, extend each import-only Episode
   create or update with an optional cover reference, logical filename
   and validated image facts. Keep image bytes out of the request.
   Retain the CLI limit of 20 Episodes and the 900,000-byte batching
   threshold including references. Check the complete 1 MiB envelope
   before submission. Split oversized batches and report an individual
   edit that cannot fit.
4. Extend `packages/worker/src/source-ownership.ts` and `assets.ts` to
   distinguish Episode covers from audio under the same prefix. Verify
   the owner, operation, filename, image facts and digest. Use one R2
   HEAD per new cover to check size, ETag and digest metadata, at most
   20 additional HEAD requests per import batch. Measure the full request
   cost with 20 distinct covers on the free plan. The Worker never
   decodes the image.
5. In `acceptance.ts`, perform remote checks before the transaction.
   Recheck the expected revision and private Show state at commit.
   Register covers in `source_assets` with their Episode IDs. Store
   nullable `author`, `artwork` and `cover_object_key` on
   `episode_versions` alongside the independent `audio_object_key`.
   Preserve existing audio, GUID and publication date on a cover change.
   Reject the whole batch if any selection fails. Uncommitted uploads
   remain eligible for the existing cleanup process.
6. Reuse the upload journal and operation fingerprint for an uncertain
   response. Compare metadata and each media role independently on retry.
   A matching TOML hash alone cannot establish that a same-name cover
   replacement succeeded. Save the local baseline only after the final
   snapshot and remote check confirm the intended private Show.

### Public artwork and publication

Keep the Show cover at `/<show>/covers/<sha256>.<ext>`. Give each custom
Episode cover its own public URL under the active delivery origin.

```text
/<show>/<episode>/covers/<sha256>.<ext>
```

Use the validated Show and Episode IDs, 64 lowercase hexadecimal digits
from the image bytes and the extension `jpg` or `png` from the verified
MIME type. A filename change alone leaves the URL unchanged. Two Episodes
using identical bytes have separate public objects. Removing one cannot
invalidate the other or the Show cover.

* In `packages/worker/src/candidate.ts`, derive the path from the selected
  asset. Pass the absolute URL to `packages/domain/src/rss.ts` for the
  item's `itunes:image`. Omit the tag for inherited artwork. A delivery
  domain change replaces the origin and preserves the object path.
* Extend the delivery and purge rules in `packages/delivery/src/serve.ts`,
  `packages/worker/src/delivery.ts` and the CLI delivery checks in
  `packages/cli/src/operations.ts`. Accept the exact new path shape.
  Keep private keys and arbitrary filenames outside the public routes.
* Track the published cover separately from the Episode audio in
  `delivery_refs`. In `packages/worker/src/publication.ts`, copy the new
  cover before writing the feed. Keep the old cover until the new feed
  has been written and its cache purged. Then delete and purge the old
  path only when it differs from the new one. A failed feed write leaves
  the previously advertised cover available for recovery.
* Clearing artwork removes the item image on the next successful feed
  update and retires the old public cover. Withdrawal or deletion removes
  both public media roles and purges their paths. Include leftover staged
  public copies from interrupted replacements when cleaning the Episode
  prefix. Keep private versions subject to existing retention rules.
* Apply the same checks to immediate and scheduled publication. Validate
  the selected name, ownership and facts, and verify affected sources
  before promotion. Reuse unchanged verified references. A missing or
  invalid explicit cover blocks that Episode. Report its ID, filename
  and how to replace or clear it through `castloop check`.
* Count actual copies in preview and execution. With one Show cover and
  custom artwork on every Episode, first publication needs 101 copies
  for 50 Episodes and 103 for 51. Above the existing 101-copy limit,
  use the confirmed CLI rebuild flow. Include both media roles in the
  verification and copy batches in `packages/worker/src/restore.ts`.
  Exercise both sides of the threshold and verify recovery after a
  failed feed write or purge.

### Editing and inspecting Episode overrides

Extend the existing commands in `packages/cli/src/management.ts` and
`main.ts`. Keep the Show commands unchanged.

| Command | Effect |
| --- | --- |
| `episode update <show> <episode> --author <name>` | Store an explicit display name, even when it matches the Show. |
| `episode update <show> <episode> --clear-author` | Remove the explicit credit. |
| `episode upload-cover <show> <episode> <path>` | Validate, upload and select the file in one command. |
| `episode update <show> <episode> --clear-artwork` | Remove the selection and inherit the Show cover. |
| `episode info <show> <episode>` | Show each effective value and its source, Show or Episode, in human and JSON output. |

Allow either author option and artwork removal alongside title and
description edits in one update. Reject conflicting author options and
blank names. Keep `--dry-run` on update and support `--json` throughout.

Extend `packages/domain/src/validation.ts` and `metadata.ts` with optional
Episode `author` and `artwork`. Only explicit fields appear in canonical
TOML. An info response reports inherited values separately from editable
TOML. A Show edit changes inherited values without rewriting Episode
versions. Pulling and pushing an unchanged Episode preserves inheritance.

Apply the existing direct-edit checks before any upload or mutation.
Stop on pending operations, unpushed edits to the target or a mismatched
`--if-hash`. Ask the administrator to resolve local edits or read the
latest metadata. Never push local edits implicitly. Without a local file,
work from remote metadata in memory. Refresh a previously clean local
copy after acceptance only if it is still unchanged.

Use the selected file's basename as the logical name. Extend the protocol
4 cover operation with an Episode target. Reuse the import checks and
transaction for that target without requiring a prior TOML push. A TOML
hash cannot detect different bytes under the same filename. Check the
Show revision observed before staging at acceptance too. On a conflict,
leave the winning selection intact and ask the caller to inspect and retry.

For a direct TOML push, resolve an explicit filename against the Episode's
registered selection. Reject missing, mismatched or invalid artwork before
saving. Tell the administrator to use `episode upload-cover` for a new
file. Use the same rule in preview and acceptance. Omitting the field
clears the selection. Keep the audio reference in both cases.

### Credit selection and RSS output

In `packages/domain/src/feed-inspection.ts`, compare display names within
the channel or a single item. Select the first usable name in this order.

| Scope | First | Second | Fallback |
| --- | --- | --- | --- |
| Show | `itunes:author` | `dc:creator` | Display name from `author` |
| Episode | `dc:creator` | `itunes:author` | Display name from `author` |

Ignore bare email addresses and administrator contacts. Report conflicting
names with the selected and discarded source fields, without exposing
contact details. Matching names and different names across scopes need
no warning. Keep explicit item credits on import even when the channel
credit matches. In `rss.ts`, retain channel `itunes:author`, declare
`xmlns:dc="http://purl.org/dc/elements/1.1/"` when needed and emit
escaped item `dc:creator` only for explicit credits.

### Diagnostics from import through verification

Share issue handling across `import`, `check --local` and `import upload`
in `packages/cli/src/import.ts`, `import-upload.ts` and `main.ts`.
Assign a stable code where each issue originates, including Worker
readiness checks. Preserve the code through the protocol and CLI.

* Each issue carries `code`, `severity`, `path` and `message`. Include
  `episode_id`, `episode_number` and RSS `position` when available.
  The RSS position is one-based and independent of the Episode number.
* Collect all independent validation failures before staging. During
  private registration, suppress only known temporary missing-media
  codes for the specific targets still awaiting upload. Never compare
  message text. Check all targets again after upload without suppression.
* Keep each verification mismatch and remote validation issue separate.
  On a fatal failure, stop and append the failure to earlier findings.
  Keep operation and retry details. Count each occurrence once before
  rendering output. Preserve existing nonzero failure exit codes.
* Print errors individually. Group warnings about possible losses and
  informational notices about routine conversions by cause. Show counts
  and identify small groups by Episode number or ID. With `--verbose`,
  print individual findings. With `--json`, always return individual
  `issues` and a `summary` counting `error`, `warning` and `info`.
  Warnings and information alone return zero.

### Compatibility and verification

Reject incompatible requests, snapshots and restores without upgrading
existing data. Direct administrators to matching CLI and Worker builds,
a fresh installation for incompatible storage or a fresh import directory
for an old inventory. Keep the protocol, schema and inventory checks
independent.

Use synthetic feeds for conflicting names, different images with the
same filename, identical bytes at different URLs and interrupted uploads.
Test local edit conflicts, concurrent replacements, Show edits, scheduled
failures and cleanup of one of two Episodes with identical images.
Compare grouped, verbose and JSON reports, including a fatal error after
earlier findings. Repeat the 36-Episode rehearsal against the saved
snapshot and verify the goals above before publishing a test Show.

## Alternatives Considered

### Infer Episode credits from matching names

Dropping names that match the Show saves a field. Copying the Show name
into every draft makes each draft readable in isolation.

Rejected by author: Dropping a matching credit changes historical attribution
when a new host takes over. Copying defaults prevents later Show edits from
reaching Episodes that should inherit them. Preserve explicit credits and
resolve omitted names when displaying the Episode.

### Keep every imported image or compare URLs alone

Keeping every image preserves a separate copy for each item. Comparing
URLs alone avoids downloading images that use the Show URL.

Rejected by author: Both approaches can store redundant copies when two
URLs serve identical bytes. Compare checksums after downloading from a
different URL. An imported image identical to the Show cover then follows
future Show edits. Administrators can upload an explicit override later.

### Register Episode covers after the metadata batch

A second command could reuse the ordinary cover upload path and keep
the batch request smaller. The Show stays private throughout import.

Rejected by author: An interruption between commands leaves accepted
metadata that differs from the intended TOML. Retrying would require
recognizing that temporary state. Including staged references in the batch
costs up to one additional R2 check per cover and lets SQLite accept the
metadata and cover selections together.

### Share public cover objects by content hash

A shared Show directory saves space when multiple Episodes use the same
custom image. A global service could extend those savings across Shows.

Rejected by author: Deleting or replacing a shared image requires checking
other owners before cleanup. A global service also couples independent
Shows. Episode paths allow independent withdrawal and recovery at the
cost of duplicate storage for identical custom covers. An Episode that
inherits Show artwork uses no additional public object.

### Add separate commands for each metadata edit

Dedicated commands make each action easy to name and keep the option
list for each command short.

Rejected by author: Changing a title and author together would require two
submissions. Extending `episode update` keeps one conflict check and one
metadata change. Uploading image bytes remains a separate operation.

### Suppress repeated diagnostics

Keeping one issue per cause shortens long import reports.

Rejected by author: Discarding occurrences hides affected Episodes and
can conceal conflicting credits. Keep individual issues for agents and
verbose output. Group only warnings and information in the default human
display so that counts remain consistent across formats.

## Detailed Implementation Plan

Implement in six phases. Keep protocol 4 builds together and deploy only
after all phases pass. Paths below identify files to modify unless marked
as new or renamed. The existing Bun scripts, Wrangler bindings, Worker
classes, credentials and CI jobs suffice. The wire schemas live in
TypeScript. No new package, service, configuration file or database
migration is required.

### Phase A — Define the contracts and storage boundary

* [`packages/domain/src/validation.ts`](../../../../packages/domain/src/validation.ts) and [`packages/domain/src/metadata.ts`](../../../../packages/domain/src/metadata.ts) — validate optional
  Episode fields, preserve omission in canonical TOML and reject empty
  credits, unsafe filenames and invalid XML text.
* [`packages/domain/src/contracts.ts`](../../../../packages/domain/src/contracts.ts) — define protocol 4 payloads for Episode cover
  uploads, import-only batch references, previews, snapshots, details,
  readiness issues and recovery. Expose audio and artwork independently.
  Enforce request size, unique targets and import restrictions. Keep
  operation identity sensitive to the cover digest.
* [`packages/worker/src/storage.ts`](../../../../packages/worker/src/storage.ts) — create schema 4 directly, including existing
  GUID and transfer fields. Remove the schema 2 upgrade branch. Reject
  existing incompatible schemas before writes. Store separate Episode
  media keys and distinguish audio and artwork in delivery records.
* [`packages/worker/src/versions.ts`](../../../../packages/worker/src/versions.ts) — read and write both keys in current and
  published versions. Include both roles in snapshot pagination and
  its byte budget. Keep inherited values out of metadata hashes.
* [`packages/worker/src/index.ts`](../../../../packages/worker/src/index.ts) and [`packages/cli/src/api.ts`](../../../../packages/cli/src/api.ts) — align capability checks,
  request parsing and error responses. Confirm target storage
  compatibility through the Show read before staging. Distinguish a
  missing Show from an incompatible one.
* [`packages/cli/src/workspace.ts`](../../../../packages/cli/src/workspace.ts), [`packages/cli/src/metadata.ts`](../../../../packages/cli/src/metadata.ts) and [`packages/cli/src/restore.ts`](../../../../packages/cli/src/restore.ts) —
  consume the new contracts, reject incompatible pending work and
  preserve existing workspaces on rejection.

**Verify.** Rename [`packages/domain/test/protocol3.test.ts`](../../../../packages/domain/test/protocol3.test.ts) to
`packages/domain/test/protocol4.test.ts`. Keep negative cases for the previous
protocol. Update [`packages/domain/test/contracts.test.ts`](../../../../packages/domain/test/contracts.test.ts), [`packages/domain/test/metadata.test.ts`](../../../../packages/domain/test/metadata.test.ts)
and [`packages/domain/test/canonical.test.ts`](../../../../packages/domain/test/canonical.test.ts) for both media roles and omitted fields.
Use [`packages/worker/test/versions.test.ts`](../../../../packages/worker/test/versions.test.ts), [`packages/worker/test/routing.test.ts`](../../../../packages/worker/test/routing.test.ts),
[`packages/worker/test/media-storage.test.ts`](../../../../packages/worker/test/media-storage.test.ts), [`packages/cli/test/api.test.ts`](../../../../packages/cli/test/api.test.ts) and
[`packages/cli/test/workspace.test.ts`](../../../../packages/cli/test/workspace.test.ts) to check fresh creation, legacy rejection,
snapshot boundaries and zero staging or mutation on mismatch.

### Phase B — Accept covers and expose direct edits

* [`packages/worker/src/source-ownership.ts`](../../../../packages/worker/src/source-ownership.ts) and [`packages/worker/src/assets.ts`](../../../../packages/worker/src/assets.ts) — identify
  Episode images by path and validated type. Reuse the existing object
  verification in [`packages/worker/src/objects.ts`](../../../../packages/worker/src/objects.ts) for digest, size and ETag.
  Reject wrong owners, operation IDs and MIME mismatches.
* [`packages/worker/src/acceptance.ts`](../../../../packages/worker/src/acceptance.ts) — validate all staged references before
  committing any selection. Share selection checks with preview. Reject
  a stale revision even when a same-name replacement leaves TOML unchanged.
  Preserve the other media role on both cover and audio changes.
* [`packages/worker/src/management.ts`](../../../../packages/worker/src/management.ts) and [`packages/domain/src/readiness.ts`](../../../../packages/domain/src/readiness.ts) — return effective
  values and their sources on detail reads. Report missing or invalid
  selected artwork consistently during preview, acceptance and publication.
* [`packages/cli/src/main.ts`](../../../../packages/cli/src/main.ts) and [`packages/cli/src/management.ts`](../../../../packages/cli/src/management.ts) — add the approved Episode
  options, reject contradictory flags and apply local-change checks,
  hash guards, preview and local refresh rules.
* [`packages/cli/src/operations.ts`](../../../../packages/cli/src/operations.ts) and [`packages/cli/src/r2.ts`](../../../../packages/cli/src/r2.ts) — stage validated bytes under
  the Episode owner and submit one cover selection. Reuse Show image
  inspection in [`packages/cli/src/media.ts`](../../../../packages/cli/src/media.ts). Keep invalid images out of R2.

**Verify.** Exercise replacement, clearing, inheritance after Show edits,
replayed requests and failed registration in [`packages/worker/test/acceptance.test.ts`](../../../../packages/worker/test/acceptance.test.ts),
[`packages/worker/test/episode.test.ts`](../../../../packages/worker/test/episode.test.ts), [`packages/worker/test/management.test.ts`](../../../../packages/worker/test/management.test.ts) and
[`packages/worker/test/updates.test.ts`](../../../../packages/worker/test/updates.test.ts). Cover missing images, owner mismatch and
digest mismatch in [`packages/domain/test/readiness.test.ts`](../../../../packages/domain/test/readiness.test.ts) and [`packages/worker/test/objects.test.ts`](../../../../packages/worker/test/objects.test.ts).
Use [`packages/cli/test/commands.test.ts`](../../../../packages/cli/test/commands.test.ts) and [`packages/cli/test/r2.test.ts`](../../../../packages/cli/test/r2.test.ts) to verify combined
edits, clean and dirty workspaces, a missing local file and stale hashes.

### Phase C — Import and verify private media

* [`packages/domain/src/feed-inspection.ts`](../../../../packages/domain/src/feed-inspection.ts) — select credits by scope, exclude contacts,
  identify conflicts and retain item image URLs and RSS positions.
* [`packages/cli/src/import.ts`](../../../../packages/cli/src/import.ts) — read and write inventory 2, reject older inventories
  before changing files, account for retained media on retry and compare
  each imported image with the Show cover. Keep independent custom covers
  even when two Episodes have identical bytes.
* [`packages/cli/src/import-upload.ts`](../../../../packages/cli/src/import-upload.ts) — plan batches including cover references,
  journal the exact operation, stage each new cover and register it with
  its Episode. Upload audio separately. Verify both roles, hashes, GUIDs,
  publication dates and private Show state before saving the baseline.
  On uncertain acceptance, reconcile the pending operation before staging
  a replacement. Never publish as part of import.

**Verify.** Add synthetic RSS cases in [`packages/domain/test/import.test.ts`](../../../../packages/domain/test/import.test.ts) and
[`packages/cli/test/import.test.ts`](../../../../packages/cli/test/import.test.ts). Count downloads and retained assets for equal
URLs, equal bytes and distinct covers. Exercise 20 and 21 items, the byte
threshold, interrupted staging, a rejected final cover in a batch and a
lost acceptance response. Check that an earlier committed batch stays
private and retries preserve identities.

### Phase D — Publish, withdraw and recover

* [`packages/domain/src/rss.ts`](../../../../packages/domain/src/rss.ts) — emit escaped explicit item credits and custom image
  URLs. Keep inherited fields out of items and preserve channel tags.
* [`packages/worker/src/candidate.ts`](../../../../packages/worker/src/candidate.ts) and [`packages/worker/src/publication.ts`](../../../../packages/worker/src/publication.ts) — plan independent
  audio and image copies, verify changed sources, update the full feed
  and retire replaced paths after feed success. Include scheduled runs
  and interrupted replacements in withdrawal tests.
* [`packages/worker/src/copy.ts`](../../../../packages/worker/src/copy.ts) — allow the four-part Episode cover key and verify
  its owner, digest and extension against the source and MIME type.
  Keep existing three-part Show cover and audio checks.
* [`packages/delivery/src/serve.ts`](../../../../packages/delivery/src/serve.ts), [`packages/worker/src/delivery.ts`](../../../../packages/worker/src/delivery.ts) and [`packages/cli/src/operations.ts`](../../../../packages/cli/src/operations.ts) —
  align allowed delivery, purge, redirect and diagnostic paths for both
  origins. Reject unrelated and private paths.
* [`packages/worker/src/media-cleanup.ts`](../../../../packages/worker/src/media-cleanup.ts) — protect current, published and in-use
  cover references. Verify inventory discovery with [`packages/worker/src/inventory.ts`](../../../../packages/worker/src/inventory.ts)
  and prevent cleanup from reclaiming selected images.
* [`packages/worker/src/restore.ts`](../../../../packages/worker/src/restore.ts) and [`packages/cli/src/restore.ts`](../../../../packages/cli/src/restore.ts) — compare unique Episode
  IDs in stable order for confirmation. Count every media object separately
  in copy estimates, verification offsets and rebuild completion. Use
  the same selection in preview, acceptance and recovery.

**Verify.** Update [`packages/domain/test/rss.test.ts`](../../../../packages/domain/test/rss.test.ts), [`packages/worker/test/publication-fixture.ts`](../../../../packages/worker/test/publication-fixture.ts),
[`packages/worker/test/publication.test.ts`](../../../../packages/worker/test/publication.test.ts) and [`packages/worker/test/migration.test.ts`](../../../../packages/worker/test/migration.test.ts) for
explicit versus inherited fields, scheduled failures, same-name replacements,
failed feed writes and purge recovery. Check valid and rejected paths in
[`packages/delivery/test/delivery.test.ts`](../../../../packages/delivery/test/delivery.test.ts) and [`packages/worker/test/delivery.test.ts`](../../../../packages/worker/test/delivery.test.ts). Exercise
shared bytes under separate owners, cleanup and restore in
[`packages/worker/test/inventory.test.ts`](../../../../packages/worker/test/inventory.test.ts), [`packages/worker/test/cleanup.test.ts`](../../../../packages/worker/test/cleanup.test.ts) and
[`packages/worker/test/restore.test.ts`](../../../../packages/worker/test/restore.test.ts). Assert 50 Episodes and 101 objects versus
51 Episodes and 103 objects, then add one Episode to a published Show
and verify that unchanged covers incur no copies.

### Phase E — Preserve diagnostics through every command

* [`packages/domain/src/readiness.ts`](../../../../packages/domain/src/readiness.ts), [`packages/domain/src/feed-inspection.ts`](../../../../packages/domain/src/feed-inspection.ts) and
  [`packages/worker/src/diagnostics.ts`](../../../../packages/worker/src/diagnostics.ts) — assign stable codes at the source and
  retain Episode identity and repair instructions. Distinguish missing
  media from invalid media even if the human wording changes.
* Create `packages/cli/src/import-diagnostics.ts` for issue aggregation, severity
  counts and human and JSON rendering. Keep one record per occurrence.
  Include earlier findings when a fatal failure stops collection.
* [`packages/cli/src/import.ts`](../../../../packages/cli/src/import.ts), [`packages/cli/src/import-upload.ts`](../../../../packages/cli/src/import-upload.ts) and [`packages/cli/src/main.ts`](../../../../packages/cli/src/main.ts) —
  share the formatter and verbose option across all three commands.
  Replace message comparisons, first-error exits and joined verification
  strings. Limit temporary exemptions to expected missing media during
  registration and remove every exemption at final verification.

**Verify.** In [`packages/cli/test/import.test.ts`](../../../../packages/cli/test/import.test.ts) and [`packages/cli/test/commands.test.ts`](../../../../packages/cli/test/commands.test.ts)
compare grouped, verbose and JSON results for identical inputs. Include
missing Episode numbers, multiple errors in one Episode, two Episodes
with the same warning, a fatal failure after earlier findings and a
remote verification failure. Assert counts, exit codes and retry guidance.

### Phase F — Document and rehearse the complete workflow

* [`docs/operations.md`](../../../operations.md), [`docs/getting-started.md`](../../../getting-started.md), [`docs/getting-started_ja.md`](../../../getting-started_ja.md)
  and [`skills/castloop/SKILL.md`](../../../../skills/castloop/SKILL.md) — explain inheritance, combined edits,
  artwork replacement, conflict recovery and machine-readable diagnostics.
* [`docs/installation.md`](../../../installation.md), [`docs/installation_ja.md`](../../../installation_ja.md), [`docs/deployment.md`](../../../deployment.md) and
  [`docs/release-notes.md`](../../../release-notes.md) — document matching builds, fresh storage and
  how to keep older installations separate.
* [`docs/migration-and-restore.md`](../../../migration-and-restore.md) and [`docs/verification.md`](../../../verification.md) — document
  inventory compatibility, private retries, issue examples, copy counts
  and measured results. Keep historical trial results dated.
* [`AGENTS.md`](../../../../AGENTS.md) and [`docs/designs/migration.md`](../../migration.md) — link the finalized design
  and identify the rules it supersedes. Update [`docs/backlog.md`](../../../backlog.md) when the
  feature ships.
* [`packages/cli/integration/local-integration.test.ts`](../../../../packages/cli/integration/local-integration.test.ts) — exercise import through
  private verification, explicit publication, edit and withdrawal.
  [`packages/cli/integration/live.ts`](../../../../packages/cli/integration/live.ts) and [`packages/cli/integration/live-recovery.ts`](../../../../packages/cli/integration/live-recovery.ts) — add
  disposable image fixtures, batch measurements and checks after rebuild
  and point-in-time recovery. Keep real podcast assets out of Git.

### Verification plan

1. Run `bun run test:domain`, `bun run test:cli` and `bun run test:workers`
   for the affected phases. Before deployment run `bun run typecheck` and
   `bun run verify:bundles`. The CLI suite builds the standalone binary.
2. Follow the local integration instructions in [`docs/verification.md`](../../../verification.md).
   Confirm that no Episode media is reachable before publication and
   that clearing a cover preserves playable audio.
3. Rehearse the saved 36-Episode snapshot in a fresh local directory.
   Require zero extra image downloads, zero errors, zero warnings and
   two informational findings. Check RSS positions 17 and 18 against
   Episode numbers 20 and 19. Do not publish the source podcast.
4. On a disposable installation run `bun run test:live` and
   `bun run test:live --recovery`. Verify a 20-cover batch on the free
   plan, both sides of the copy limit, scheduled publication, image
   bytes, withdrawal and restored credits. Confirm resource cleanup.
   Keep the separate `--scale` run for changes affecting large archives.
5. Record failures and measurements in the verification guide. Resolve
   release-blocking findings and rerun affected tests before release.
