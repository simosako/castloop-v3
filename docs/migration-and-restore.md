# Migration and restore

## Custom-domain migration

For custom-domain migration, first configure the delivery bucket domain and cache, the management zone-purge credential, and matching custom origins in both Workers. Publish at least one Episode so the preflight can check an existing MP3 with HEAD and a one-byte range. `castloop delivery migrate <show> --to <https-origin>` asks for confirmation and submits a revision-bound change. The server checks custom-domain access, cache status and purge access before accepting it. It writes the full new feed, purges affected caches and commits the new origin before workers.dev starts returning per-Show 301 redirects. MP3 object keys and Episode GUIDs stay unchanged.

Use `castloop check --show <show>` to inspect an incomplete migration and `castloop recover <show>` to retry from current accepted intent. `castloop delivery rollback <show>` confirms a return to the preceding committed origin and regenerates the feed. Clients or directories can cache 301 redirects beyond rollback; keep the prior custom domain available while addressing those clients. Real DNS, cache, range and rollback behavior still require disposable-account tests.

## Retry delivery or rebuild from current data

Run `castloop check --show <show> --delivery` first. For a delivery failure, fix the cause and run `castloop recover <show>`. This retries publication without changing the database history.

If publication exceeds 101 copies including artwork, inspect the accepted Show and run `castloop recover <show> --rebuild`. This pauses edits and alarms, verifies the selected R2 objects and asks for confirmation before clearing delivery. Review the Episode list. Expect downtime until copying finishes and the full feed is written. If you decline, inspect `castloop restore <show> --status` and use `castloop restore <show> --cancel` when allowed. After reset, repeat the rebuild from the beginning if interrupted.

## Rewind one existing Show

Use [Cloudflare point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) for accidental metadata changes within the past 30 days. It rewinds the entire Show database, including reservations and operation receipts. Neither R2 bucket rewinds. Existing public content may remain visible until the rebuild. Keep private media versions separately, especially before cleanup.

1. Before a risky edit, record the bookmark from `castloop restore <show> --get-bookmark` outside the workspace.
2. Run `castloop restore <show> --bookmark <bookmark>` and confirm. Alternatively use `--time 2026-12-20T13:30:00Z` with a recent UTC timestamp for an approximate target.
3. Check `castloop restore <show> --status`, especially after a disconnect. Do not repeat a rewind blindly. Follow `allowed_actions`. If the wrong state was restored and undo is available, run `castloop restore <show> --undo` while still held and inspect the result again.
4. Run `castloop restore-resume <show>`. Verify the preview before confirming downtime. Previously withdrawn Episodes may return. Missing media must be addressed before reset. After interruption, repeat this command for a fresh verification and rebuild. Keep the CLI connected through completion.
5. Check the RSS and audio with `castloop check --show <show> --delivery`. Pull into a clean workspace before editing again. Keep earlier edits separately for comparison.

## Optional offline SQLite copy

Use the deployment operator's authenticated [Cloudflare CLI](https://developers.cloudflare.com/api/tooling/durable-objects/export/) and replace the example names.

```sh
cf durable-objects export --worker my-castloop-management --class ShowDO --name s-01234567 --output show.sqlite
```

Protect this file as private data. Record the snapshot bookmark and verify its freshness because the default snapshot can lag. The file excludes media. Castloop has no file import, cross-installation restore or replacement for a deleted namespace.
