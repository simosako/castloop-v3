# Moving a podcast into or out of Castloop

[Episode metadata](episode-metadata.md) supersedes this design for credits, artwork, import inventory and diagnostics, copy counts and storage compatibility.

* **Author:** Akira Shimosako
* **Status:** Approved
* **Date:** 2026-12-14
* **Predecessor:** [Approved concepts brief](working-notes/migration/concepts_brief.md)
* **Baseline:** [Castloop MVP](castloop-mvp.md), [CLI management](cli-management.md) and [SQLite metadata storage](metadata-storage.md)

--------------------------------------------------------------------------------

[Review decisions](reviews/migration/goldfish_review_report.md) incorporated on 2026-12-23. This design extends v0.3.0. See [implementation verification](../verification.md#podcast-migration) for tested paths and remaining checks.

## Overview

A podcast administrator can move a public Show to Castloop, verify the new feed and audio, and then direct listeners to the new host. An administrator leaving Castloop can forward the old feed to another host while listeners continue to play episodes from saved links. The administrator decides when to retire those links.

## The Problem

Podcast apps can use an episode’s RSS identifier (GUID) to recognize an episode they have already seen. Changing that identifier during a move can make an entire archive appear new. In the [OTF Talk sample](working-notes/migration/concepts_brief.md), all 36 episodes use identifiers that Castloop’s ordinary creation process would reject. The archive spans two seasons and lists about 1.5 GB of audio. A failed transfer near the end should cost the administrator only the work still outstanding.

Moving listeners takes longer than copying files. An app may still use an old audio URL after the new feed goes live. Taking the old Show offline immediately would break playback. Continuing to publish on both hosts could leave listeners with different episode lists. The administrator needs to control when the new feed takes over and when the old media stops serving requests.

## Goals

### Move to Castloop

* Import one public RSS snapshot, its audio and cover into a local workspace without Cloudflare credentials. Generate editable TOML and allow repeated local validation. Account for every feed item, warn about information lost in conversion and identify errors the administrator must resolve.
* Preserve each episode’s GUID and its meaning, publication instant, season and episode numbers. For the OTF Talk sample, verify that the published feed contains the same 36 episodes exactly once across both seasons.
* Let the administrator retry interrupted downloads and uploads without losing edited TOML, duplicating episodes or transferring matching registered media again.
* Keep the new Show private throughout upload. Verify that all expected items and files are present before the administrator explicitly publishes. Let the administrator test the public feed and audio before switching the old host’s feed.

### Move away from Castloop

* Verify the destination feed and require confirmation. Block the move while episodes are scheduled and warn about drafts that the public feed omits.
* Make the Show read-only before forwarding begins. Keep inspection and backup available. Redirect only the Show’s feed with HTTP 301 on both workers.dev and custom domains. Keep existing audio and artwork accessible.
* Let the administrator check forwarding and retry interrupted changes. Cancellation restores Castloop delivery. Finishing stops forwarding and public media delivery while retaining private source files. Neither action runs automatically.

### Shared delivery goals

* Keep normal delivery costs unchanged at equal traffic and media volume. Use existing Cloudflare services and preserve unrelated domain rules.
* Accept supported audio formats beyond MP3 for both imports and ordinary Episode uploads. Deliver the original bytes without re-encoding.

## Non-Goals

* Continuous synchronization, merging into an existing Show or recovering episodes absent from the source RSS. If the source changes during import, start again in a fresh workspace.
* Automatic publication or changing settings on another hosting service. The administrator controls the switch at the old host.
* Forcing apps to refresh on a particular schedule or reversing permanent redirects already cached by listeners.
* Changing how Castloop assigns GUIDs to newly created episodes or replacing the existing command for moving a Castloop Show to a custom domain.
* Editing audio, transcoding it or guaranteeing playback of arbitrary files in every podcast app.

## Technical Plan (Architecture)

### Compatibility and storage

Upgrade the Workers and CLI together before resuming administration. Use protocol 3 for all management API operations. Keep the existing `GET /v1/capabilities` discovery path and check `protocol_version` before staging any upload. Reject mismatched clients independently on the Worker before writes. Report `unsupported_worker` with upgrade guidance. Public RSS and media have no protocol handshake.

Upgrade existing v0.3.0 Show databases in place. Version schema changes independently of the API protocol. Preserve existing rows, revisions, GUIDs, receipts, media references and public URLs. Existing audio defaults to MP3 and existing GUIDs have a false permalink flag. Keep the schema 1 exclusion from the [storage design](metadata-storage.md). SQLite in each Show Durable Object (DO) holds accepted metadata, version history and selected media references. R2 holds media and delivery objects. Local TOML remains editable.

### Local import and publication times

Run `castloop import <rss-url> --timezone <IANA-name>`. The CLI requires a valid zone before it downloads anything. It never infers the zone from the machine running the command. Save the zone with the local snapshot and write it to both Show and Episode TOML. The separate `import upload` command reads the prepared workspace.

Read each RSS `pubDate` as an instant using its source offset. Convert that instant to the chosen zone and write `published_at` with the offset in effect on that date. For example, `Tue, 24 Mar 2026 22:00:00 GMT` becomes `2026-03-25T07:00:00+09:00` in `Asia/Tokyo`. Check that [resolvePublicationTime](../../packages/domain/src/time.ts) returns the original instant. Test both occurrences of a repeated hour when daylight saving time ends. Report missing or ambiguous source dates for correction instead of guessing.

Import published Episodes only. Every saved RSS item must map to exactly one valid Episode with `publish = true`, a verified audio file and its original publication instant. Report future instants as validation errors. Never schedule, silently omit or change the date of such an item. Block upload until the entire snapshot passes.

Keep the source RSS, stable IDs, file paths and hashes in the workspace. Download media to temporary files and keep verified completed downloads on retry. Preserve edited TOML. Report conversion warnings and unresolved errors per item in text and JSON. Reuse the domain validation rules in `castloop check --local` without contacting Cloudflare. If the source changes during preparation, start again in a fresh directory.

Verification reads and hashes local files even when a download can be reused.

### Download limits

Use the same public HTTP(S) policy for source RSS, media and destination RSS probes. Reject embedded credentials and nonpublic addresses. Check resolved addresses on every hop and connect only to a validated address. Follow at most five redirects. Generate local paths from Castloop IDs and detected formats. Reject XML document types.

Enforce decoded limits while streaming, even with missing or incorrect length headers. Allow 16 MiB per RSS document before parsing, 20 MiB per cover and 1 GiB per audio file. Count retained downloads and in-progress bytes against a 64 GiB import budget adjustable with `--max-download-bytes`. On failure report the item and violated limit. Remove only the active temporary download, preserving verified files and edits.

### Publication during import

The CLI generates `show.toml` with `publish = false`. The administrator controls when publication starts. The Worker uses the existing Show publication flag throughout the upload. It stores no additional import lock or completion flag.

```text
Saved RSS and local files
    -> castloop check --local
    -> castloop init and configure the installation if needed
    -> castloop import upload
    -> verify the unpublished Show against the saved import
    -> administrator runs castloop show publish <show>
    -> verify the public feed and playback before switching hosts
```

Before writing anything remotely, including on retry, validate the full workspace and require local Show publication off. Display the management URL, Show ID, Episode count, total bytes and publication setting. Before the first write save the normalized management URL, installation identity (account, bucket names and R2 endpoint) and Show ID under `.castloop/import/`. Never store credentials there. Reject a changed target before retrying.

Require an absent Show on creation. For each subsequent import commit the DO must atomically check that publication is still off and the exact expected Show revision matches. Advance that revision only from accepted receipts. Stop on an intervening publish or edit, report the conflict and require inspection. Never silently rebase or reverse another command.

Retry `castloop import upload` in the same workspace. Resolve uncertain registrations using their original operation IDs and [receipts](../../packages/cli/src/operations.ts) first. Compare local identities and hashes against a consistent Show snapshot of selected metadata and media. Skip matching registered media. If R2 accepted bytes but registration never occurred, upload that file again under a fresh key. Leave unselected objects to normal guarded cleanup. An unknown result is not proof of absence.

Report completed, skipped and unresolved items against the saved total. Require a final revision-consistent comparison of the unpublished Show, cover, every Episode and selected audio against the local plan. Any extra, missing or mismatched item fails verification. The CLI saves the accepted workspace baseline only after successful verification.

An explicit publication command can expose a partial archive. The [migration guide](../migration-and-restore.md) and [agent guide](../../skills/castloop/SKILL.md) must tell operators to wait for successful verification before running `show publish` or pushing a Show with `publish = true`. An agent must not infer permission to publish from a successful upload.

### Large publication

Use the same `castloop show publish <show>` for ordinary and imported Shows. Count required copies, including artwork. When the ordinary limit of 101 copies would be exceeded, explain the full rebuild, downtime and need to keep the CLI connected. Obtain explicit confirmation, including for agents, before committing to the rebuild. Declining must not start publication. Recheck the approved revision and publication set before proceeding.

Reuse the [current-intent rebuild](metadata-storage.md#pitr-and-rebuild-protocol) with the accepted publish intent. Verify sources before reset. The CLI drives bounded batches and SQLite confirms copies for this attempt and revision. Write the complete feed only after every required copy succeeds. Never publish a subset. On interruption after reset, restart via `castloop recover <show> --rebuild` from the beginning. No database rewind or alarm chain is needed.

### Episode identity on import

Preserve each supplied GUID exactly, including its permalink meaning. Never add a prefix to an existing identifier. If two items share a GUID, identify both items and block upload. Do not silently replace either value.

Extend the [operation contracts](../../packages/domain/src/contracts.ts) and [Show registration](../../packages/worker/src/show.ts) to distinguish imported identities from ordinary creation. Only imports may supply arbitrary source GUIDs. An Episode creation with `imported` requires `import_only = true` on its metadata batch. Ordinary previews reject imported identities. Carry the permalink flag through SQLite versions, point-in-time recovery (PITR) and [RSS generation](../../packages/domain/src/rss.ts). Existing Castloop records retain false. An imported RSS GUID with no attribute means true.

If an item has no GUID, generate one with Castloop’s standard `newGuid()` function and set `isPermaLink="false"`. Warn that podcast apps may treat this episode as new. The warning alone does not block upload.

Before downloading media, save the generated GUID and Episode ID in the local import file against the item's position in the saved RSS snapshot. On retry, use the same snapshot and reuse both identifiers. Positions have meaning only within that snapshot. Never match items by position across different feeds. Keep the GUID through upload, metadata edits, feed rebuilds and PITR.

### Native audio delivery

Use the same audio checks for imports, ordinary uploads and replacements. Inspect the file contents locally to identify the container and audio encoding, measure duration and record the byte count and SHA-256 hash. A filename or source RSS media type alone cannot establish the format. Report unsupported audio against the affected Episode. Preserve the downloaded original for the administrator.

Store and serve the original bytes. Carry the detected format through registration, publication, replacement, PITR and rebuilds. The RSS enclosure and HTTP response must agree on the media type and byte length. Existing MP3 URLs remain valid while the selected format stays MP3. Verify each supported format by comparing the downloaded file hash with the original and testing partial playback requests.

Support these three formats from the first release of this feature.

| Audio encoding and container | File extension | RSS and HTTP media type |
| --- | --- | --- |
| MP3 | `.mp3` | `audio/mpeg` |
| AAC in audio-only MP4 | `.m4a` | `audio/mp4` |
| AAC in ADTS | `.aac` | `audio/aac` |

For example, an M4A file containing lossless ALAC audio falls outside this list. [Apple’s RSS audio guidance](https://podcasters.apple.com/support/893-audio-requirements) recommends MP4 over ADTS for seeking and streaming. Castloop accepts both without converting between them.

### Audio replacement and public URLs

Use `/<show-id>/<episode-id>/audio.<extension>` on both delivery paths. Select the extension from the detected format. Replacing audio in the same format keeps the URL. Every replacement preserves the Episode GUID.

When the format changes, publish the new audio and purge its cached URL before rebuilding the feed. Once the new feed is served and its cache purged, delete the previous public object and purge its URL. Retain the private source under the existing retention policy. For example, replacing MP3 with M4A retires `audio.mp3` after the feed points to `audio.m4a`. Apps using a saved feed may need to refresh it to resume playback.

If publication fails, report the failure and let `castloop recover <show>` rebuild from the selected source. On withdrawal, remove all public variants of the Episode, including any left by an interrupted replacement.

### Moving listeners to another host

The CLI verifies the destination RSS and asks for confirmation. The management Worker checks for scheduled Episodes again before making the Show read-only. Scheduled Episodes block the move. Drafts produce a warning because the receiving host cannot import them from public RSS. The Show Durable Object enforces the restriction for all writers, including alarms. Reads, backup and migration controls remain available.

```text
castloop show redirect <show> <destination>
    -> management Worker -> Show Durable Object makes Show read-only
    -> workers.dev       -> delivery Worker redirects the Show feed
    -> custom domain     -> CLI configures a zone rule for the Show feed
    -> verify HTTP 301 and Location on the applicable public paths
```

Only the feed redirects. Existing audio and images remain available. For a custom domain, the CLI needs permission to manage Single Redirects in the selected zone. It must leave unrelated rules untouched. Keep these transfers separate from the existing delivery-domain migration commands.

Before freezing edits, fetch and parse the destination RSS under the [download limits](#download-limits). Reject any hop back to any normalized feed URL for this Show, including both workers.dev and custom-domain aliases. Reject an active publication alarm, ongoing or unresolved publication or withdrawal, a restore hold or a pending delivery-domain change. Rejection leaves current routing intact. After configuration, check each old feed’s first response without following redirects. Require HTTP 301 with the exact requested Location. Independently follow the destination to a successful, valid RSS response.

* `redirect-status` compares the intended destination with the public response without following the redirect. Report any mismatch and how to retry.
* `redirect-cancel` removes the forwarding configuration and verifies original delivery before allowing writes. It cannot undo redirects already saved by clients.
* `redirect-finish` retires the old public media and feed through Show withdrawal and removes forwarding. Retain the private source. Verify the old URLs no longer serve the Show or redirect.

If a change fails partway through, keep the Show read-only and let the administrator repeat the same command. Check the current configuration before applying changes so retries do not create duplicate rules. No timer ends forwarding.

### Transfer state and recovery

| SQLite state | Feed | Media | Ordinary edits |
| --- | --- | --- | --- |
| `normal` | Normal publication rules | Normal publication rules | Allowed |
| `forwarding` | 301 to destination | Served | Frozen |
| `finishing` | Keep forwarding through withdrawal | Removing | Frozen |
| `stopped` | Offline | Offline | Allowed |

Record start and cancel operations with their ID and expected revision. Freeze writes while either is pending. Retry the same action and payload after a lost response, reconciling actual routes and owned rules before repeating changes. Return recorded results before rejecting an already accepted revision. A confirmed cancel may replace a pending start using a new operation ID and the current revision, without probing the destination. Reject other conflicting operations. Verify forwarding before completing start and verify original feed delivery before completing cancel.

On confirmed finish, atomically record `finishing`, select a new SQLite Show version with publication off and all other metadata unchanged, advance the revision and record withdrawal intent. From then on reject cancel. Serve the feed redirect ahead of normal missing-route checks. Delete public audio variants, artwork and feed, purge caches and verify withdrawal at the origin before removing the owned redirect rule and Worker forwarding. Verify all old feed URLs and media are offline before marking `stopped` and releasing edits. Retry failed finish from the beginning, tolerating already absent objects and rules. Keep private media and metadata. Subsequent edits must leave publication off until explicit republication returns the Show to `normal`.

## Alternatives Considered

### Import and publication

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Generate a new GUID for every Episode | Reuses ordinary Episode creation unchanged. | Rejected by author: listeners could see the entire archive as new. Preserve existing identifiers. |
| Block import when a GUID is absent | Avoids assigning an identity that a listener’s app may not recognize. | Rejected by author: a missing identifier would prevent moving the Show. Generate it once and warn. Duplicate identifiers still block upload. |
| Fetch the live feed on every retry | Picks up newly published items. | Rejected by author: changes in item order or content can invalidate saved mappings and overwrite local edits. Start a fresh import when the source changes. |
| Default to the computer’s time zone | Saves a command-line argument. | Rejected by author: the same import on an administrator’s laptop and an agent’s server could produce different local dates and Show defaults. |
| Add a server-side import lock | Prevents an explicit publish command from exposing a partial archive. | Rejected by author: abandoned imports would need a separate way to release the lock. The administrator accepts the risk of early manual publication and waits for upload verification. |

### Audio delivery

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Accept MP3 only or require AAC to use an MP4 container | Reduces the number of formats to inspect and test. | Rejected by author: administrators would have to convert or repackage existing audio, including AAC in ADTS. |
| Convert other formats to MP3 with FFmpeg | Keeps a single delivery format. | Rejected by author: an external tool adds installation work and re-encoding can reduce audio quality. Serve supported files unchanged. |
| Use an extensionless audio URL | Keeps saved links valid across format changes. | Rejected by author: existing MP3 links would need special handling and some clients may rely on extensions. A format change can therefore require listeners to refresh their feed. |

### Moving to another host

| Alternative | Benefit | Decision |
| --- | --- | --- |
| Withdraw old media when forwarding starts | Frees public storage immediately. | Rejected by author: apps with a saved feed still request the original files. Keep them available until the administrator finishes the move. |
| Deploy a dedicated forwarding service | Gives both delivery paths a single place to manage redirects. | Rejected by author: a permanent service adds deployment and maintenance work for an occasional operation. Use the existing delivery Worker and zone rules. |

## Detailed Implementation Plan

Apply these changes in order. Paths are relative to the repository root. Modify existing files unless marked new. No files need deletion.

1. **Define audio formats and imported identities.**
   * `packages/domain/src/audio.ts` (new) defines the three accepted combinations of encoding, extension and media type above. Provide helpers for constructing and recognizing audio keys so validation, RSS and delivery agree. Export them from `packages/domain/src/index.ts`.
   * `packages/domain/src/contracts.ts` extends audio facts and defines protocol 3 with matching client and server guards. Extend Episode creation in `metadata.batch` with an explicit imported identity carrying the original GUID and permalink flag. Keep ordinary creation checks and prohibit changing identity on update. Include the import fields in operation fingerprints. Define the forwarding requests and status response described below.
   * `packages/domain/src/readiness.ts` accepts the supported types with positive byte counts and durations. Distinguish an absent reference from bad audio. Keep Show artwork validation intact. `packages/domain/src/rss.ts` uses each item's actual type, extension and permalink flag when rendering enclosures and GUIDs.
   * `packages/worker/src/storage.ts` upgrades schema 2 in a transaction. Persist GUID permalink meaning, media format and Show transfer state. Verify the upgrade preserves existing data on reopen.

2. **Prepare the offline workspace.**
   * `packages/domain/src/feed-inspection.ts` shares the existing XML reader between inspection, import and destination verification. Reject malformed feeds and document types. Keep text identifiers intact, including leading zeroes. Read channel metadata, artwork, categories and item descriptions, dates, numbering, explicit flags, GUIDs and audio enclosures. Report unsupported fields that lose content. `packages/domain/src/html.ts` adds an import-only conversion pass. Preserve text and safe links, report removed markup and validate the result with the existing renderer.
   * `packages/cli/src/import.ts` (new) handles offline preparation and local checks. Save the fetched RSS and a versioned import file under `.castloop/import/` before downloading media. Record source URL, snapshot hash, zone, Show ID, item positions, Episode IDs, GUIDs, permalink flags, relative paths and file hashes. Derive local paths from generated IDs and detected types. Never use a remote path as a filesystem path. Keep the existing Show directory layout with `show.toml`, a cover and one directory per Episode containing `episode.toml` and audio.
   * Apply [download limits](#download-limits) without management credentials. Stream to a sibling temporary file, verify the result and rename on success. Reuse verified files. Keep edited TOML and report conflicting identities. Reject a different source URL or zone in an existing import workspace. Report source changes as a reason to start fresh in both guides.
   * `packages/cli/src/media.ts` keeps MP3 frame checks and the existing size limit. Use the installed metadata reader to inspect audio tracks, reject video or unsupported encodings, and verify duration against representative MP4 and ADTS samples. Hash the original bytes. If the reader cannot establish a valid duration, report the file and stop its registration.
   * `packages/cli/src/workspace.ts` allows offline setup before Cloudflare configuration and allows `init` to preserve an existing import directory without overwriting configuration or state. `packages/cli/src/metadata.ts` shares TOML parsing, stable IDs and time validation with the importer. Write Show publication off and eligible Episode publication on. Report incomplete records without dropping their source items.
   * `packages/cli/src/main.ts` adds `import <rss-url> --timezone <zone>`, `import upload` and `check --local`. Dispatch the upload subcommand separately from URL input. Local checks read the saved inventory, current TOML and media without requiring credentials. Reject combining local and delivery checks. Provide text and `--json` with totals, stage, affected IDs, issues, operation ID when known and recovery instructions. Use the existing exit codes. Warnings alone allow success.

3. **Register through the existing operations.**
   * `packages/cli/src/api.ts` and `packages/worker/src/versions.ts` extend the paged Show snapshot with selected cover and audio references, media facts and permalink flags. Keep the page revision check. Require protocol 3 before upload.
   * Ordinary operations and imports share `submitOperation` in `packages/cli/src/api.ts`. The importer tracks pending operations in its upload journal. Separate a single audio submission from the ordinary command’s full Show fetch and check. `packages/cli/src/r2.ts` uploads the verified original with the matching key and content type. Send bytes directly to private R2. Only references and facts enter registration requests.
   * `packages/cli/src/import-upload.ts` calls `prepareImport` in `packages/cli/src/import.ts` for local validation before registration. Start a new unpublished Show or retry the same recorded import against its original installation. Stop on identity conflicts, an unrelated Show or a published Show. Resolve pending receipts first. Read one consistent Show snapshot and carry forward each accepted revision. Stop on concurrent changes and require inspection before retry.
   * Register inline Show TOML via `metadata.batch` first, then attach its matching cover via `cover.set`. The initial accepted Show may lack only the pending cover. Check Show readiness before adding Episodes. Submit inline Episode TOML in bounded batches under the existing request and Worker limits. Use one `audio.set` per missing Episode audio. No combined registration endpoint or server import lock is needed.
   * Only the importer may continue past an accepted metadata response with missing media. Match the exact issue path to a known absent reference and a locally verified file awaiting registration. Never suppress a rejected write, invalid media, an unrelated issue or a remaining error after attachment. Preserve ordinary push behavior. For 36 new Episodes, count 36 audio registrations plus however many metadata batches are required. This excludes Show setup, reads, file transfers and retries.
   * `packages/worker/src/show.ts` checks imported GUIDs for uniqueness across the batch and stored rows, preserves identities on edits and validates media facts on selection. Keep revision and receipt checks. After submission, compare a fresh Show snapshot with the local plan by IDs, identities and selected file hashes. Run the remote readiness check. Fail on any missing, extra or mismatched entry. The CLI saves the accepted workspace baseline for normal management. Success leaves the Show unpublished.

4. **Carry media types through publication and recovery.**
   * `packages/worker/src/source-ownership.ts` and `packages/worker/src/inventory.ts` recognize the three exact audio basenames under the expected Show, Episode and operation. Keep cleanup protection for selected assets. `packages/worker/src/management.ts` returns the selected audio URL.
   * `packages/worker/src/candidate.ts` includes audio format and permalink meaning in the candidate and saved feed. `packages/worker/src/publication.ts` applies the replacement order above, records the actual public paths and purges stale variants. Rebuild from current accepted data on recovery. Include all variants on withdrawal without issuing a separate read for every possible extension.
   * `packages/worker/src/copy-contract.ts` carries the expanded media types. `packages/worker/src/copier.ts` validates delegated requests and `packages/worker/src/copy.ts` checks source key, destination key and type before copying. Retain copy delegation for large archives. Extend `show publish` to use the [confirmed rebuild](#large-publication) when required.
   * `packages/worker/src/delivery.ts` accepts the new paths for purges and domain probes. `packages/delivery/src/serve.ts` serves them with correct types for GET, HEAD and byte ranges. Preserve access restrictions on private paths.
   * Share the public audio path recognizer between CLI delivery checks in `packages/cli/src/operations.ts` and domain migration probes in `packages/worker/src/delivery.ts`, called from `packages/worker/src/publication.ts`. Reject malformed paths and private keys.
   * `packages/worker/src/restore.ts` preserves media facts and identities through PITR. The restore hold pauses mutations and alarms during recovery. Existing delivery can continue until reset. A rewind cannot restore external zone rules or R2 objects. Check configured origins during the rebuild. After the hold is released, the administrator verifies public routing with `castloop show redirect-status <show>` and checks media with `castloop check --show <show> --delivery` before resuming edits. SQLite downloads are for offline inspection only.

5. **Control outgoing redirects.**
   * `packages/cli/src/main.ts` registers the four Show commands. `packages/cli/src/redirect.ts` (new) checks the destination for a valid public RSS feed, rejects loops to the Show’s own feeds, displays the destination and requests confirmation. Require explicit confirmation for finish and show which URLs will stop working. Use existing noninteractive confirmation and JSON conventions.
   * `packages/cli/src/redirect.ts` uses `managementRequest` in `packages/cli/src/api.ts` to submit authenticated transitions with the Show revision and operation ID. `packages/worker/src/redirect.ts` persists the intended destination, transition, operation identity and applicable zone rule reference with the Show. Keep this distinct from the existing delivery-domain migration. An absent transfer means normal operation.
   * `packages/worker/src/index.ts` handles start, status, cancel and finish through the Show Durable Object and delegates transitions to `packages/worker/src/redirect.ts`. Check the published Show, active delivery work and reservations before committing read-only mode. Reject conflicting writes, including recovery, restore, cleanup and domain changes. Recheck before committing in-flight writes. Reservations protect sources used by active operations. Keep reads, SQLite downloads and transfer controls available. Suppress publication alarms during transfer. Expose only the required public routing information.
   * `packages/delivery/src/index.ts` returns a feed-only 301 with the exact destination URL. Preserve normal audio and artwork routes, including existing workers.dev links to a custom domain. The separate domain redirect guard restricts redirects to the configured delivery origin.
   * `packages/cli/src/redirect.ts` manages a Single Redirect matching the exact custom hostname and Show feed path. For custom domains only, read `CASTLOOP_REDIRECT_ZONE_ID` and use the administrator’s `CLOUDFLARE_API_TOKEN` on the CLI. An explicitly set `CASTLOOP_REDIRECT_API_TOKEN` overrides it. Scope Dynamic URL Redirects Write to that zone. Check zone read access and available rule capacity before freezing edits. The first actual rule change tests write permission. If denied, correct permissions and retry or cancel the pending start. Do not create a probe rule. Keep the Worker purge secret separate. Require neither variable for workers.dev. Use a stable Show-specific rule reference and verify ownership before updating or deleting. Never replace the zone’s entire rule list. Keep zone credentials on the CLI. If a write response is lost, look up the rule before retrying.
   * Send Show ID, action, expected revision, operation ID and destination when starting. Return state, revision, operation ID, destination, owned rule reference, withdrawal outcome and next action. Compare intended and observed state on status and retry. If a completed transfer loses its custom-domain rule, repeating start with the same destination can recreate the missing rule after explicit confirmation and a fresh state check. Status is read-only. Verify the public first response without following it. On cancel, restore normal feed routing before releasing the lock. On finish, withdraw public objects under the redirect before removing it, then verify retirement. Persist the stopped Show before allowing ordinary edits again. Never roll back automatically after a partial failure.

6. **Update operator documentation.**
   * `docs/migration-and-restore.md` separates host transfer from domain changes and backup. Describe offline preparation, the frozen source, retry, verification, manual publication, switching at the old host, cached redirects and explicit retirement. `skills/castloop/SKILL.md` gives agents the same stop conditions and requires separate publication authorization.
   * `docs/deployment.md` documents the optional zone-scoped Dynamic URL Redirects Write permission for the CLI. `docs/operations.md` explains media replacement and transfer recovery. `docs/getting-started.md` and `docs/getting-started_ja.md` list the formats and link to migration instructions. `README.md` and `README_ja.md` update the feature list and links. `AGENTS.md` points to the finalized design once approved.

7. **Add regression and integration coverage.**
   * `packages/domain/test/import.test.ts` (new) checks feed parsing, HTML conversion, malformed input, exact GUIDs, omitted permalink attributes and duplicate GUIDs. `packages/domain/test/time.test.ts` verifies offset round trips. `packages/domain/test/contracts.test.ts`, `packages/domain/test/readiness.test.ts`, `packages/domain/test/rss.test.ts` and `packages/worker/test/restore.test.ts` cover operation validation, missing versus invalid audio, enclosure output and SQLite recovery respectively.
   * `packages/cli/test/fixture.m4a` and `packages/cli/test/fixture.aac` (new) provide short generated samples with the existing MP3 fixture. `packages/cli/test/media.test.ts` checks detected format, incorrect suffixes, truncation and duration. `packages/cli/test/import.test.ts` (new) uses synthetic RSS and a controlled download transport to test interrupted downloads, local edits, missing GUID retries, no credentials and offline checks. `packages/cli/test/commands.test.ts` checks dispatch, help and exit codes. `packages/cli/test/api.test.ts` checks inventory pages and stale revisions.
   * `packages/worker/test/episode.test.ts` verifies imported identities survive edits and ordinary creation stays strict. `packages/worker/test/publication.test.ts` checks replacement order, failed copies, purge errors and withdrawal. `packages/worker/test/restore.test.ts` verifies restoration of non-MP3 audio and imported GUIDs. `packages/delivery/test/delivery.test.ts` checks paths, ranges and types.
   * `packages/cli/test/redirect.test.ts` (new) exercises destination validation, lost rule responses, insufficient permissions and preservation of unrelated rules with a simulated zone. `packages/worker/test/redirect.test.ts` (new) verifies read-only enforcement, alarms, draft warnings, scheduled rejection, cancellation and finish. `packages/worker/test/routing.test.ts` distinguishes feed-only forwarding from domain migration.
   * `packages/cli/integration/local-integration.test.ts` exercises a multi-batch unpublished import, interruption after accepted metadata and after a lost audio response, retry, manual publication and retirement. Update routing mocks and MP3 smoke helpers for all supported formats. Assert that only unregistered or changed files transfer again and that errors other than expected missing references stop the import. `packages/cli/integration/live.ts` adds disposable synthetic media and workers.dev forwarding checks. `docs/verification.md` describes the separate isolated zone test and records results when run.

### Verification Plan

* Run `bun run test:domain`, `bun run test:cli`, `bun run test:workers`, `bun run typecheck` and `bun run verify:bundles`. Run the local integration fixture using the documented procedure in `docs/verification.md`.
* Test old and new CLI/Worker pairs for push, import and AAC. Reject protocol mismatches before staging or mutation. Upgrade a populated v0.3.0 database and verify identities, delivery URLs and revision history after reopening.
* Test missing or incorrect lengths, oversize streams and aggregate limits, forbidden redirects, temporary file cleanup and preservation of edits. Reject future dates, changed installations, local publication enabled on first upload or retry, and intervening remote edits or publication. Interrupt immediately after R2 upload and separately after registration. Confirm only the unregistered file is resent.
* Count full checks and registrations in a synthetic 36-item import and verify first publication. Test 100 and 101 due Episodes plus artwork, decline, stale approval, interruption and restart, and a 1,000-item rebuild. Verify all GUIDs before switching hosts. Exercise mixed-format `check --delivery` and AAC-only `delivery migrate`.
* Exercise all formats with `bun run test:live` on disposable resources. Compare hashes, MIME types, lengths and range responses. Check the Show remains inaccessible before publication. Verify no missing or duplicate Episodes after retry. Measure registration calls separately from reads and uploads. Confirm the CLI does not repeat a full archive check per audio file.
* Test indirect loops via either feed alias, unreachable destinations, active delivery alarms, unresolved delivery, pending domain changes and missing zone credentials. Confirm refused starts preserve original delivery. Interrupt each external step, retry and verify an edit after finish cannot republish the Show.
* Use an isolated custom hostname and synthetic Shows for the zone test. Verify forwarding, media availability, read-only behavior, interrupted cancel and finish, rule cleanup and preservation of unrelated routes. Remove only test resources.
* Rehearse the 36-item OTF Talk snapshot privately. Compare the locally generated feed with the saved RSS for every GUID, instant and season/episode pair, including the converted descriptions for #19 and #20. Use synthetic equivalents for public tests. Verify the real public feed at the administrator’s actual cutover. Do not redirect Spotify or republish the archive as part of automated tests.
