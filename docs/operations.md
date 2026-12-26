# Castloop operations

This guide describes the current development implementation. It has been tested locally and in an isolated Cloudflare installation, not deployed for production use. See [verification](verification.md) for the remaining integration checks.

## Workspace and credentials

Build the CLI with `bun run build:cli` and run `dist/castloop` from a workspace directory. For release artifacts, run `bun run build:release --target bun-linux-x64` (or `--all` for the five planned targets); this writes binaries and SHA-256 checksums under `dist/release`. Cross-compiled binaries require tests on their native hosts before support is claimed. Run `castloop init` once, then set `management_url`, `account_id`, `management_bucket` and `delivery_bucket` using `castloop config set <key> <value>`. The optional `r2_endpoint` is intended for an alternative compatible endpoint or local test service.

Set `admin_token`, `r2_access_key_id` and `r2_secret_access_key` using `castloop auth set <name>` in an interactive terminal. Alternatively supply `CASTLOOP_ADMIN_TOKEN`, `CASTLOOP_CLI_R2_ACCESS_KEY_ID` and `CASTLOOP_CLI_R2_SECRET_ACCESS_KEY` as environment variables. Credentials are stored separately from workspace TOML under `$XDG_CONFIG_HOME/castloop/credentials.toml`, or `~/.config/castloop/credentials.toml` when the variable is unset. Do not put credentials in Show or Episode TOML.

## Publishing

1. Run `castloop show new`. The command prints the new Show ID and creates a Show TOML draft with `publish = false`.
2. Edit the TOML. Set title, description, HTTPS website, language, timezone, artwork filename, Apple category and explicit flag. Run `castloop push --show <show>`. Validation messages may report the missing cover; a structurally valid draft is still accepted.
3. Run `castloop show upload-cover <show> <path>`. Castloop uses the artwork filename from the accepted Show TOML as the logical name; the local file's basename can differ, but its JPEG/PNG format must match that name. Supported images are square 1400–3000 pixel RGB JPEG or PNG without transparency.
4. Set Show `publish = true` and push. To create an Episode, run `castloop episode new <show>`, edit its TOML and push it. Episode updates require a publication-ready Show.
5. Run `castloop episode upload-audio <show> <episode> <path>` to select MP3, M4A (AAC) or ADTS AAC. Set Episode `publish = true` and a `published_at` TOML datetime, then push. An incomplete Episode remains saved but is not published. Future dates use a per-Show Durable Object alarm; local times use the Show timezone unless the Episode has its own timezone. Explicit UTC offsets are supported.
6. Run `castloop check --show <show>` to inspect validation and delivery status. Add `--delivery` to probe the published feed and an audio range, or `--json` for a machine-readable check report. Use `castloop recover <show>` to retry delivery. Add `--episode <episode>` to limit recovery to one Episode when no migration is pending.

Before switching a Show to `type = "serial"`, assign a positive `episode_number` to each Episode with `publish = true`, including scheduled releases. You can push the Show and Episode changes together. If numbers are missing, Castloop lists the affected Episodes and rejects the whole Show batch. Unpublished drafts can remain unnumbered.

SQLite in the Show Durable Object is authoritative. Direct edits and pushed TOML update the same versioned records. Pull regenerates TOML from accepted values. Comments and original ordering are discarded. On a hash conflict, pull before reapplying edits. `castloop push --json` reports each Show's acceptance and delivery result, including retained operation IDs when the outcome is uncertain. `castloop pull --show <show>` fetches metadata without downloading media. If both local and remote TOML changed, the existing local file is retained as a `.bak` file and the remote file is installed. Compare and edit before pushing. A missing local file is not a deletion request. `pull`, `show list`, `inventory`, `restore`, `restore-resume`, and `cleanup` also support `--json`. After an uncertain rewind, run `castloop restore <show> --status` before taking further action. Mutating recovery commands in JSON mode and cleanup with `--apply` require `--yes` for confirmation.

If a large audio upload is interrupted, the CLI attempts to abort its multipart transfer and reports that the configured R2 incomplete-multipart lifecycle handles any remaining parts. A hard termination or an unavailable R2 service can prevent the abort request from completing. Configure that lifecycle as described in [deployment](deployment.md).

The CLI uses exit code 2 for invalid command arguments and local validation errors, 1 for operational or transport failures and accepted operations whose delivery remains pending, 3 for revision or identity conflicts, and 4 for a cancelled or missing confirmation. Code 0 indicates success. A pending result means the intent was saved but publication or withdrawal has not finished. Run `castloop check --show <show> --delivery`, then `castloop recover <show>` if still pending. An explicitly empty `--show` is invalid; omit the option to target discovered shows.

## Episode credits and images

Omit `author` or `artwork` in Episode TOML to inherit the corresponding Show value. An explicit author remains fixed even if it matches the Show. RSS includes item-level `dc:creator` and `itunes:image` only for overrides. Inherited images need no extra copy.

```sh
castloop episode info <show> <episode> --json
castloop episode update <show> <episode> --title "On tour" --author "Alex" --clear-artwork --if-hash <sha256> --dry-run
castloop episode upload-cover <show> <episode> guest.png --if-hash <sha256>
castloop episode update <show> <episode> --clear-author
```

Use the latest `data.sha256` for each change. Review the preview and repeat the update without `--dry-run` to apply it. On conflict, inspect the latest Episode and reconcile local edits before retrying. A clean local copy is refreshed after acceptance. Uploading uses the image basename and the Show image format rules. Use the upload command even for same-name replacements. A TOML push can retain the registered filename or omit it to clear the override.

If the selected cover disappears, check the affected Episode. A first release waits for repair. A failed replacement preserves the working release. Upload a valid image or clear the selection, then check delivery and recover if needed. Clearing an image preserves the audio. Withdrawal removes both public files.

## Recover a local update

An unchanged edit returns `unchanged`, an operation ID and the current revision with exit code 0. It does not trigger delivery.

If an edit exits 1, check the remote result before taking action. An accepted edit can still have a local error. Keep the operation ID and avoid submitting a second edit.

- `local_refresh_failed` means the CLI could not verify or update the local TOML or its saved hash. Preserve local edits and fix the local problem.
- `local_cleanup_failed` means the CLI could not remove the pending receipt. Check the workspace permissions. The local TOML may already be current.
- For an accepted operation with a retained receipt, run `castloop operation retry <operation-id>` after fixing the problem. This reuses the original request. If a later edit displaced the receipt, inspect the current remote state and run `castloop pull --show <show>`. For a confirmed unchanged operation with a leftover receipt, use `castloop operation abandon <operation-id>` to archive it.

A direct edit leaves an absent local TOML absent. If the target changed during the operation, the CLI skips replacement and advises a pull. Neither case alone causes exit 1.

## Recover a failed release

Run `castloop check --show <show>` and correct any reported problems. Metadata edits can be accepted while delivery remains failed. Rescheduling stays blocked even with `--force`.

- To publish a due Episode, run `castloop recover <show> --episode <episode>`. Recovery uses the latest accepted TOML and audio.
- To keep the Episode private, run `castloop episode unpublish <show> <episode>` first. If withdrawal fails, confirm that the saved TOML has `publish = false` before running recovery. Wait for successful withdrawal before scheduling a new date. A ready Episode returns to `unpublished` and an incomplete one returns to `draft`.
- If the entire Show is stopped and withdrawal failed, run `castloop recover <show>`. Confirm that `castloop show info <show> --json` reports `withdrawal` as `applied`. This clears delivery failures for the Show and its Episodes. Enabled, ready Episodes that failed remain scheduled with their original dates and can be rescheduled while the Show is stopped. Resuming the Show can immediately publish overdue Episodes.

## Inspect and change a release

Replace placeholders with IDs from the first two commands. Use a future date.

```sh
castloop show list
castloop episode list <show> --sort newest --limit 10
castloop show info <show> --json
castloop episode info <show> <episode> --json
castloop episode list <show> --status scheduled --sort oldest --limit 1 --json
castloop episode list <show> --search interview --after 2030-01-01 --before 2030-02-01
castloop episode schedule <show> <episode> --at 2030-01-03T10:00:00 --dry-run
castloop episode schedule <show> <episode> --at 2030-01-03T10:00:00
```

Filters combine. Use `--episode-id` for an ID and `--episode-number` for the editorial number. Title search matches literal substrings with English case folding. Run `castloop pull --show <show>` and then `rg -i interview <show> -g episode.toml` to search descriptions locally. The date example selects January 2 through 31 in the Show timezone. Both named days are excluded. For finer boundaries supply timestamps with offsets. Undated rows sort last and are omitted from date ranges. The default order is newest first. A positive limit applies across pages in both formats. If the selection changes, repeat the list.

Check Show publication, withdrawal and restore hold first. A stopped Show retains Episode statuses. Incomplete withdrawal can leave public files accessible. With publication off, an Episode is `draft` if incomplete and `unpublished` if ready. A `scheduled` release waits until at least its requested instant. In text output, `show info`, `episode list` and `episode info` mark a reservation that has passed its requested time as `(overdue)`. This label alone does not indicate failure. `publishing` means work began and `published` confirms audio and feed inclusion. Inspect `error` with `check`. Podcast apps poll independently. See the [agent guide](../skills/castloop/SKILL.md) for automation.

- Use `show update <show>` or `episode update <show> <episode>` with `--title` and/or one of `--description`, `--description-file <file>` and `--description-file -` (stdin). Add `--if-hash <sha256>` using the target info result. Direct edits read remote TOML into memory. An absent local file stays absent. Resolve unpushed edits to the target first. If local refresh is skipped, inspect the files and pull before editing again.
- Use `episode publish <show> <episode>` for immediate publication or `episode unpublish <show> <episode>` to cancel or withdraw. The GUID stays fixed. Rescheduling a published release withdraws it until due and requires `--force` on schedule or push. This cannot bypass conflicts, validation or unresolved delivery.
- Use `show publish <show>` to enable a Show and `show unpublish <show>` to withdraw it. Confirm the stop with `--yes` in scripts. Preview direct changes with `--dry-run`. The server checks again at submission. Preview effects describe changes to the target's public content. A future reservation can show `feed: none` even when Castloop rewrites the feed without adding the Episode. An identical schedule returns `unchanged` locally. Inspect Episode info to check its current status.

In Workers Logs, `publication_preparation_failed` and `publication_failed` include `scheduled_at_ms` in Unix milliseconds. For an Episode this is its publication time. For a feed batch it is the earliest applicable outstanding release time. A batch failure may involve several Episodes. The field is null when no time can be identified.

Direct edits and dry runs check Worker support before fetching the target. If you receive `unsupported_worker`, upgrade the management Worker before retrying. A preview exceeding 256 KiB per TOML file or 1 MiB for the entire request returns `preview_too_large` (exit 2). Both limits count UTF-8 bytes. If an interrupted ID change blocks an edit, `local_recovery_required` (exit 1) directs you to run `castloop operation recover-local` first.

Direct management commands support `--json` without prompts. Exit 0 includes unchanged edits and valid future reservations. Exit 1 covers operational failure, uncertain acceptance or unfinished immediate delivery. Exit 2 means usage or validation error, 3 means conflict and 4 means missing or cancelled confirmation. Read acceptance before retrying. For a late reservation check the Show, then use `check --show <show> --delivery` and inspect the target feed entry. That probe checks only one audio range.

## Withdrawal and recovery

Set an Episode's `publish = false` and push, or run `castloop episode delete <show> <episode>`. To stop an entire Show, set Show `publish = false` and push, or run `castloop show delete <show>`. Show stop and deletion require confirmation; noninteractive use requires `--yes`. These operations remove public delivery while retaining private source versions. Replacing audio uses `episode upload-audio` again; already downloaded copies are unaffected.

If an operation's response is uncertain, retain the operation ID shown by the CLI and run `castloop operation retry <operation-id>`. This replays the saved request; do not invent a new operation for an uncertain outcome. If the server accepted an operation but the CLI could not update local state or remove the receipt, the CLI reports the accepted revision and delivery outcome. Fix the local error, then retry the retained operation; use `pull` if instructed to refresh the baseline. `check` reports stored publication and notification outcomes. Cloudflare Workers Logs contain diagnostic events. `recover` starts the applicable publication work again from current accepted intent; there is no automatic publication retry.

Cloudflare limits cache-purge requests, including those made by Workers Caching. In a rapid bulk-upload test, the source audio was accepted but delivery failed when the purge rate limit was reached. Inspect Workers Logs for the cause, allow the limit to replenish, and run `recover` for the affected Episode or Show. Repeated bulk operations can exhaust the limit again; space out subsequent updates. See [verification](verification.md) for the observed behavior and the applicable Cloudflare documentation.

If the CLI stops during local ID collision recovery, run `castloop operation recover-local` to restore the pre-move files without contacting Cloudflare. Until that recovery succeeds, commands that could modify the workspace or remote state are stopped; `check` and `show list` remain available. A `push` also attempts the local recovery before proceeding. If the affected TOML has been edited since interruption, recovery stops and reports the file instead of overwriting the edit.

If the administrator chooses to stop retrying an unresolved operation, `castloop operation abandon <operation-id>` requires confirmation and moves its record to `.castloop/abandoned/`. This only changes the local record: the operation may already have been accepted, so pull the Show before preparing another update. Add `--yes --json` for noninteractive use. If the server explicitly rejected an operation but the CLI could not remove its receipt, fix the filesystem error and retry the saved operation or abandon its record. A revision conflict requires pulling the latest metadata before preparing a new update.

## Retention and backups

`castloop inventory --show <show>` discovers attributable private R2 objects, registers unknown versions and reports unresolved claims. `castloop cleanup --show <show> --older-than <days>` previews eligible old versions; add `--apply` and confirm to delete them. Current, delivered, pinned and uncertain sources are protected. Review the preview, especially after interrupted uploads.

Retain private R2 objects independently, including old versions needed for recovery. A database rewind will not restore deleted media. See [recovery procedures](migration-and-restore.md) for delivery retries, rebuilds with downtime, SQLite downloads and per-Show point-in-time recovery.

## Delivery changes

After configuring and verifying the custom domain as described in [deployment](deployment.md), use `castloop delivery migrate <show> --to https://podcasts.example.com`. `castloop delivery rollback <show>` selects the previously committed origin, or cancels a pending migration by returning to the current origin. Both require confirmation. `check` reports the current and pending origin. An unsuccessful cutover remains pending for explicit whole-Show `recover`. Clients may retain a permanent redirect after rollback; do not remove the custom domain until affected clients have been addressed.

### Replace audio or transfer hosting

Upload a replacement with `castloop episode upload-audio <show> <episode> <path>`. MP3, AAC in audio-only MP4 and ADTS AAC retain their original bytes. A change of format changes the enclosure extension and preserves the GUID. Castloop copies and purges the new audio first, updates and purges the feed, then retires the old URL. A saved feed may need a refresh. Use `castloop recover <show>` to retry failed delivery. Withdrawal removes every public format.

For incoming RSS and outgoing host changes use [migration and restore](migration-and-restore.md). The CLI retries public route checks for up to 20 seconds per URL while cache changes propagate. An interrupted transfer keeps the Show read-only. Inspect `show redirect-status` and repeat the pending action. If the destination fails during start, use `show redirect-cancel` to restore the original feed. A database rewind cannot rewind an external rule. If a rewind lands inside a transfer, inspect restore status and undo it before choosing a different bookmark.
