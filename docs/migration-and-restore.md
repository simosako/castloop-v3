# Migration and restore

| Goal | Procedure |
| --- | --- |
| Bring a podcast to PodAerie | [Prepare the feed locally](#prepare-a-podcast-from-another-host), then [upload privately and publish](#register-and-publish). |
| Leave PodAerie | [Forward the old feed](#move-to-another-podcast-host). |
| Keep PodAerie and change its public address | [Switch delivery domains](#custom-domain-migration). |
| Fix delivery while keeping current edits | [Retry or rebuild](#retry-delivery-or-rebuild-from-current-data). |
| Undo unwanted metadata changes | [Rewind one Show](#rewind-one-existing-show). |

Run each command separately. You can use either `podaerie` or its shorthand alias `podae`. Replace bracketed names with your own values. An RSS import transfers public feed items. Keep a separate copy of private drafts and scheduled Episodes.

## Prepare a podcast from another host

You can run `podaerie import` directly inside an existing configured workspace (PodAerie allocates a non-colliding Show ID and prevents accidental `podaerie push` on the in-progress import), or in a fresh offline directory and link it with `--workspace <configured-workspace>`:

```sh
podaerie import https://example.org/podcast/rss --timezone Asia/Tokyo
podaerie check --local
```

Both commands support `--json`. Preparation needs network access to the source, but no Cloudflare credentials. The local check reads only the workspace. The CLI saves the RSS and inventory under `.podaerie/import/` and writes editable TOML and media under the generated Show ID. Keep this directory private. The default combined download limit is 64 GiB. Use `--max-download-bytes` to change it. Repeat the option when retrying the download because retained files count toward the limit. `check --local` and `import upload` verify the existing files without applying the download budget again.

### Review the import

Compare the item count with your archive. Only items present in the saved feed can be imported. Check that each existing GUID (the ID podcast apps use for an Episode) is preserved. If an item had no GUID, review the generated one.

Use a fresh directory if you have an older import inventory. Version 2 tracks Episode images. PodAerie reuses the Show cover when URLs or image bytes match. It registers distinct Episode images privately with metadata in batches of up to 20. Audio uploads separately. A retry checks both.

Show credits prefer `itunes:author`, Episode credits prefer `dc:creator`. Both try the other field and then a display name from `author`. The `author_email_removed` notice means an address was excluded. It becomes a warning when no safe name remains. Check the generated TOML. Keep the original RSS private.

Import, local checks and private upload group repeated notices. Use `--verbose` for individual findings or `--json` for all `issues` and `summary.error`, `summary.warning` and `summary.info`. Warnings and notices alone allow exit 0. Fix errors before publishing. With a Show image and custom artwork on every Episode, 50 Episodes require 101 copies. At 51 Episodes the 103 copies require a confirmed rebuild.

Keep the source unchanged during preparation. Repeat the same import command after an interruption to reuse verified files and keep your TOML edits. If the podcast changes, start in a fresh directory. Inspect warnings about omitted fields, converted descriptions and generated GUIDs. Resolve all errors and repeat the local check. Keep the Show unpublished and each imported Episode enabled. A successful local check does not publish or upload anything. Do not use ordinary push to register imported episodes because it would assign new GUIDs.

### Register and publish

Stay in the import directory. If you prepared the import in a separate offline directory without `.podaerie/config.toml`, pass `--workspace <configured-workspace>` to link the non-secret installation configuration automatically (or run `podaerie init` and `podaerie config set` manually). Keep the inventory, RSS and upload journal together. The journal binds the import to this installation.

**Keep the Show unpublished until verification succeeds.** Publishing during upload can expose an incomplete archive.

```sh
podaerie import upload --json
podaerie check --show <show-id>
```

Require exit code 0 and zero unresolved Episodes. Inspect any warnings. A lost response can leave an accepted operation on the server. Retry `import upload` with the same files to reconcile it and skip matching audio. Stop on a conflicting revision or target. Inspect the installation and the remote Show before proceeding. A different Show cannot be merged into this import.

Once you have verified the archive and decided to publish, run these commands separately.

```sh
podaerie show publish <show-id>
podaerie import verify --json
podaerie check --show <show-id> --delivery
```

A batch requiring more than 101 copies including artwork triggers a confirmation for a full rebuild. Keep the CLI connected. Expect downtime after reset. On interruption use `podaerie recover <show-id> --rebuild` to start over. For [recovery](#retry-delivery-or-rebuild-from-current-data), check the hold and allowed actions before retrying.

`podaerie import verify` automatically compares the saved old RSS (or `--old <path-or-url>`) against the live PodAerie feed (or `--new <url>`), checking Episode counts, exact `<guid>` and `isPermaLink` preservation, `<pubDate>` instants, enclosure MIME types and byte lengths, and HTTP `206` Range probes (`--sample <count|all>`). Test the artwork and playback in a podcast app. Only then configure a permanent feed redirect at the previous host. PodAerie never changes the previous hosting account.

## Move to another podcast host

First import your public RSS at the destination and verify the new feed and media independently. Publish or remove scheduled Episodes, review unpublished drafts and resolve pending delivery, domain and cleanup work. The destination must remain reachable and must not redirect back to either old feed. Custom domains need [zone permissions](deployment.md#optional-outgoing-feed-redirects).

```sh
podaerie show redirect <show-id> https://new.example.org/feed.xml
podaerie show redirect-status <show-id>
```

Confirm the exact URL. Only the old feed returns HTTP 301. Existing audio and artwork remain online, and the Show becomes read-only. Check status periodically and allow time for apps and directories to refresh. There is no automatic expiration.

- If status reports a missing custom-domain rule during active forwarding, repeat `podaerie show redirect` with the same Show and destination. Confirm recreation only after checking the URL. If the rule conflicts with an existing rule, inspect the zone before proceeding.
- The preflight checks read access and available rule slots. A read-only token may fail when the CLI creates the rule. Correct its permissions and retry, or cancel the pending start.
- To resume hosting here, run `podaerie show redirect-cancel <show-id>`. You can also cancel an incomplete start if the destination becomes unavailable. Confirm cancellation and wait for PodAerie to verify the original feed before editing. Clients can retain cached redirects.
- To retire the old URLs permanently, run `podaerie show redirect-finish <show-id>` and confirm. This removes the public feed, artwork and audio and ends forwarding. The private sources and stopped Show remain. Run `podaerie pull --show <show-id>` before editing. Explicit publication is required to resume.
- If interrupted, inspect `redirect-status` and repeat the pending command with the same destination. Leave the Show frozen until verification succeeds. After finish begins, cancellation is unavailable. In JSON mode use `--yes` only with explicit approval.

## Custom-domain migration

Review the [delivery options](delivery-domains.md) before switching. First configure the delivery bucket domain and cache, the management zone-purge credential, and matching custom origins in both Workers (`podaerie setup --update --workspace <dir> --custom-domain <host>`). Publish at least one Episode so the preflight can check existing audio with HEAD and a one-byte range. `podaerie delivery migrate <show> --to <https-origin>` asks for confirmation and submits a revision-bound change. The server checks custom-domain access, cache status and purge access before accepting it. It writes the full new feed, purges affected caches and commits the new origin before workers.dev starts returning per-Show 301 redirects. Audio object keys and Episode GUIDs stay unchanged.

Use `podaerie check --show <show>` to inspect an incomplete migration and `podaerie recover <show>` to retry from current accepted intent. `podaerie delivery rollback <show>` confirms a return to the preceding committed origin and regenerates the feed. Clients or directories can cache 301 redirects beyond rollback; keep the prior custom domain available while addressing those clients. The [v0.5.0 trial](verification.md#publication-and-listener-experience) verified redirects, cache refresh and byte ranges on one domain. Test rollback in an isolated environment before relying on it. Switching delivery domains does not test outgoing forwarding to another host.

## Retry delivery or rebuild from current data

Run `podaerie check --show <show> --delivery` first. For a delivery failure, fix the cause and run `podaerie recover <show>`. This retries publication without changing the database history.

If publication exceeds 101 copies including artwork, inspect the accepted Show and run `podaerie recover <show> --rebuild`. This pauses edits and alarms, verifies the selected R2 objects and asks for confirmation before clearing delivery. Review the Episode list. Expect downtime until copying finishes and the full feed is written. If you decline, inspect `podaerie restore <show> --status` and use `podaerie restore <show> --cancel` when allowed. After reset, repeat the rebuild from the beginning if interrupted. If a cache purge is unconfirmed during reset or finalization, pause before retrying. Check restore status first, then use the same recovery mode. For a current-data rebuild repeat `podaerie recover <show> --rebuild`. For a completed rewind repeat `podaerie restore-resume <show>`. Never repeat the rewind to retry a copy or purge.

## Rewind one existing Show

Use [Cloudflare point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) for accidental metadata changes within the past 30 days. It rewinds the entire Show database, including reservations and operation receipts. Neither R2 bucket rewinds. Existing public content may remain visible until the rebuild. Keep private media versions separately, especially before cleanup.

1. Before a risky edit, record the bookmark from `podaerie restore <show> --get-bookmark` outside the workspace.
2. Run `podaerie restore <show> --bookmark <bookmark>` and confirm. Alternatively use `--time 2026-12-20T13:30:00Z` with a recent UTC timestamp for an approximate target.
3. Check `podaerie restore <show> --status`, especially after a disconnect. Do not repeat a rewind blindly. Follow `allowed_actions`. If the wrong state was restored and undo is available, run `podaerie restore <show> --undo` while still held and inspect the result again.
4. Run `podaerie restore-resume <show>`. Verify the preview before confirming downtime. Previously withdrawn Episodes may return. Missing media must be addressed before reset. After interruption, repeat this command for a fresh verification and rebuild. Keep the CLI connected through completion.
5. Once the hold lifts, run `podaerie show redirect-status <show>` to check the first response on each feed URL. Then run `podaerie check --show <show> --delivery` for RSS and audio. A rewind cannot restore external redirect rules. Investigate any unexpected redirect in the delivery zone before editing. Pull into a clean workspace before editing again. Keep earlier edits separately for comparison.

## Optional offline SQLite copy

Record the current revision with `podaerie show info <show> --json`. Use the deployment operator’s authenticated [Cloudflare CLI](https://developers.cloudflare.com/api/tooling/durable-objects/export/) and replace the example names.

```sh
cf durable-objects export --worker my-podaerie-management --class ShowDO --name s-01234567 --output show.sqlite
```

**A successful export can omit recent changes.** Cloudflare exports the latest snapshot in cold storage by default. After a bulk import, for example, an export contained revision 28 while the live Show was already at revision 40. A later export contained all 36 Episodes and their media references.

After exporting, check the file with the SQLite CLI.

```sh
sqlite3 -readonly show.sqlite 'SELECT show_id, revision FROM show_control;'
```

Compare the query result with `data.show_id` and `data.revision`. If the ID differs, check the deployment and Show name. If the revision is behind, wait and export again to a new filename. Keep the previous verified copy until you confirm the new one. Record the snapshot bookmark if available.

Protect this file as private data. Back up private R2 media separately. PodAerie has no file import, cross-installation restore or replacement for a deleted namespace.
