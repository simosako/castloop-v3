# PodAerie operations

Run commands in the folder containing `.podaerie`. You can use either `podaerie` or its shorthand alias `podae`. Replace `<show>` and `<episode>` (including the brackets) with the IDs from the first two commands. If you are new to PodAerie, start with [your first Episode](getting-started.md).

```sh
podaerie doctor
podaerie status
podaerie status --local
podaerie show list
podaerie episode list <show> --sort newest --limit 10
podaerie show info <show>
podaerie episode info <show> <episode>
```

| I want to… | What to do |
| --- | --- |
| Back up a workspace in Git or set up a second computer | [Git backup and second-machine setup](#git-backup-and-second-machine-setup) |
| Verify this computer, credentials and Cloudflare access | [Diagnose your environment](#diagnose-your-environment) |
| Check for CLI, Worker, and tool updates | [Check and apply upgrades](#check-and-apply-upgrades) |
| See what needs attention across Shows | [Inspect workspace status](#inspect-workspace-status) |
| Edit a title or schedule a release | [Preview and apply an edit](#inspect-and-change-a-release) |
| Credit a guest or change an image | [Set Episode overrides](#episode-credits-and-images) |
| Replace a recording | [Upload new audio](#replace-audio-or-transfer-hosting) |
| Pause a Show or remove an Episode | [Withdraw content](#withdrawal-and-recovery) |
| Fix a failed edit on this computer | [Recover a local update](#recover-a-local-update) |
| Fix a missing or late Episode | [Check delivery](#recover-a-failed-release) |
| Recover earlier metadata | [Rewind one Show](migration-and-restore.md#rewind-one-existing-show) |

**Saved and published are separate results.** A revision number confirms that PodAerie saved your changes. Check delivery before telling listeners a release is available. A podcast app may still show an older copy after the feed changes.

## Workspace and credentials

For a new workspace, follow the [installation guide](installation.md). Set `admin_token`, `r2_access_key_id` and `r2_secret_access_key` using `podaerie auth set <name>` (or `--profile <name>`) in an interactive terminal. Alternatively supply `PODAERIE_ADMIN_TOKEN`, `PODAERIE_CLI_R2_ACCESS_KEY_ID` and `PODAERIE_CLI_R2_SECRET_ACCESS_KEY` as environment variables. Credentials are stored separately from workspace TOML under `$XDG_CONFIG_HOME/podaerie/credentials.toml`, or `~/.config/podaerie/credentials.toml` when the variable is unset. Workspaces can isolate credentials across installations by setting `profile` in `.podaerie/config.toml` (written automatically as `[profiles.<prefix>]` by `podaerie setup`, or overridden with `PODAERIE_PROFILE`). Run `podaerie auth list` to inspect configured profiles and key presence without printing secret values. Environment variables take precedence, even when empty. When a workspace contains a single Show, `<show>` can be omitted on Show, Episode, recovery, redirect, and delivery commands. Keep secrets out of Show and Episode TOML.

### Git backup and second-machine setup

Use a **private** Git repository if you back up your workspace or sync it across computers. `.podaerie/config.toml` and `.podaerie/installation.json` contain non-secret Cloudflare account/URL identifiers, and `production/` may contain unpublished drafts or transcripts that should not be public. Never commit `~/.config/podaerie/credentials.toml` or any secret tokens.

`podaerie init` and new deployments with `podaerie setup` create `.gitignore` alongside `.podaerie/` and `AGENTS.md` if absent (existing `.gitignore` files are never overwritten). The default template keeps `AGENTS.md`, `.gitignore`, `.podaerie/config.toml`, `.podaerie/installation.json`, `<show-id>/**/*.toml`, `production/<show-id>/GUIDE.md`, and `production/<show-id>/episodes/<episode-key>/{draft.md,transcript.*}` trackable while excluding machine-local `.podaerie/` state (`state.json`, `pending/`, `abandoned/`, `reidentify.json`, `import/`), accidentally placed credentials, `.bak`/`.tmp` files, transcription temp directories, large media binaries, and ONNX caches. If you prefer a smaller repository without transcripts, add `production/**/transcript.*` to `.gitignore`.

To resume work on a second computer (install Node.js `>=22.23.0` and run `npm install -g @podaerie/cli`; `cf` is not needed for day-to-day CLI operations):

```sh
git clone <private-repo-url> my-podcast-workspace
cd my-podcast-workspace
# Configure credentials (or copy ~/.config/podaerie/credentials.toml, or export PODAERIE_* env vars)
podaerie auth set admin_token
podaerie auth set r2_access_key_id
podaerie auth set r2_secret_access_key
podaerie doctor
podaerie pull
```

Without Git, copy `.podaerie/config.toml`, configure credentials, and run `podaerie pull` (or `podaerie pull --show <show>`). Because `.podaerie/state.json` is excluded from Git, running `podaerie pull` initializes the local baseline atomically from Cloudflare without overwriting matching local TOML files (divergent local TOML files are backed up to `.bak` first). Baseline-dependent write commands (`push`, `show new`, `episode new`, and direct Show/Episode mutations) refuse to run until `podaerie pull` initializes `.podaerie/state.json`. Keep your original audio and images backed up separately.

For an existing workspace created before `.gitignore` generation was added, copy the template below into `.gitignore`:

```gitignore
# PodAerie workspace .gitignore
# Recommended for a PRIVATE Git repository (.podaerie/config.toml and installation.json
# contain non-secret Cloudflare account/URL identifiers; drafts and transcripts may be unpublished).

# Machine-local PodAerie state, sync baseline, recovery journals, and import staging
.podaerie/state.json
.podaerie/pending/
.podaerie/abandoned/
.podaerie/reidentify.json
.podaerie/import/

# Defense-in-depth against accidentally placed credentials or secrets
# (PodAerie stores credentials outside the workspace in ~/.config/podaerie/credentials.toml)
credentials.toml
.env
.env.*
*.pem
*.key

# CLI backup and temporary files
*.bak
*.bak.*
*.tmp

# Local transcription temporary working directories (from --keep-temp)
podaerie-transcribe-*

# Large audio and artwork binaries (Cloudflare R2 stores published media; keep originals backed up separately)
*.mp3
*.m4a
*.wav
*.aac
*.ogg
*.opus
*.flac
*.aif
*.aiff
*.jpg
*.jpeg
*.png
*.webp
*.original

# Local ONNX model cache if placed inside the workspace
*.onnx
*.tar.bz2

# OS metadata
.DS_Store
Thumbs.db
```

## Publishing

For a new Show, follow [the publishing walkthrough](getting-started.md). For a podcast already hosted elsewhere, [import the feed](migration-and-restore.md) to preserve the IDs listeners already have.

### Edit local TOML files

1. Save any local edits separately, then run `podaerie pull --show <show>`. The server stores accepted values in SQLite. Pull regenerates TOML and may change comments and key order. If both copies changed, compare the local `.bak` with the downloaded file and reapply the edits you want.
2. Edit `<show>/show.toml` or `<show>/<episode>/episode.toml`. Keep the generated IDs and `schema_version = 1`. The Show description limit is 4,000 UTF-8 bytes. The Episode limit is 10,000 characters.
3. Review **all changed files for this Show**. Run `podaerie push --show <show>` to submit them together. Removing a local file does not delete the remote item. A conflict requires a fresh pull and comparison.
4. Run `podaerie check --show <show> --delivery` (or `podaerie check --delivery --episode <episode> [--show <show>]` to verify a specific Episode’s live RSS item and audio). For an uncertain response, keep the operation ID and follow [recovery](#withdrawal-and-recovery).

With `publish = true` on both Show and Episode, a ready Episode can go live as soon as its time arrives. Use an unquoted TOML datetime such as `published_at = 2030-01-03T10:00:00`. Local times use the Episode timezone, initially taken from the Show. An explicit offset distinguishes repeated local times when clocks change. To set the time from the CLI, [use schedule](#inspect-and-change-a-release).

Before switching a Show to `type = "serial"`, assign a positive `episode_number` to each Episode with `publish = true`, including scheduled releases. You can push the Show and Episode changes together. If numbers are missing, PodAerie lists the affected Episodes and rejects the whole Show batch. Unpublished drafts can remain unnumbered.

### Upload interruptions

If a large audio upload is interrupted, the CLI attempts to abort its multipart transfer and reports that the configured R2 incomplete-multipart lifecycle handles any remaining parts. A hard termination or an unavailable R2 service can prevent the abort request from completing. Configure that lifecycle as described in [deployment](deployment.md).

### Understand a command result

| Exit code | Meaning and next step |
| --- | --- |
| 0 | Success, including an unchanged edit or a saved reservation. |
| 1 | Operation failed, acceptance is uncertain, or delivery is unfinished. Check the result before retrying. |
| 2 | Usage or validation issue. A draft or upload may already have been accepted. Check the revision and reported fields. |
| 3 | Conflict. Compare the current version before editing again. |
| 4 | Confirmation was missing or cancelled. Review the proposed action. |

For automation, `podaerie push --json` reports acceptance and delivery separately for each Show. See the [agent guide](../skills/podaerie/SKILL.md). Use `--yes` only after reviewing actions that require confirmation in JSON mode.

## Episode credits and images

Omit `author` or `artwork` in Episode TOML to inherit the corresponding Show value. An explicit author remains fixed even if it matches the Show. RSS includes item-level `dc:creator` and `itunes:image` only for overrides. Inherited images need no extra copy.

```sh
podaerie episode info <show> <episode> --json
podaerie episode update <show> <episode> --title "On tour" --author "Alex" --clear-artwork --if-hash <sha256> --dry-run
```

Substitute `data.sha256` from the info result for `<sha256>`. Review the preview and repeat the update without `--dry-run` to apply it.

To replace a cover, read the hash again after any edit. Uploading has immediate effect and has no preview.

```sh
podaerie episode info <show> <episode> --json
podaerie episode upload-cover <show> <episode> guest.png --if-hash <sha256>
```

Use `--clear-author` to return to the Show author. On conflict, inspect the latest Episode and reconcile local edits before retrying. A clean local copy is refreshed after acceptance. Uploading uses the image basename and the Show image format rules. Use the upload command even for same-name replacements. A TOML push can retain the registered filename or omit it to clear the override.

If the selected cover disappears, check the affected Episode. A first release waits for repair. A failed replacement preserves the working release. Upload a valid image or clear the selection, then check delivery and recover if needed. Clearing an image preserves the audio. Withdrawal removes both public files.

## Recover a local update

An unchanged edit returns `unchanged`, an operation ID and the current revision with exit code 0. It does not trigger delivery.

If an edit exits 1, check the remote result before taking action. An accepted edit can still have a local error. Keep the operation ID and avoid submitting a second edit.

- `local_refresh_failed` means the CLI could not verify or update the local TOML or its saved hash. Preserve local edits and fix the local problem.
- `local_cleanup_failed` means the CLI could not remove the pending receipt. Check the workspace permissions. The local TOML may already be current.
- For an accepted operation with a retained receipt, run `podaerie operation retry <operation-id>` after fixing the problem. This reuses the original request. If a later edit displaced the receipt, inspect the current remote state and run `podaerie pull --show <show>`. For a confirmed unchanged operation with a leftover receipt, use `podaerie operation abandon <operation-id>` to archive it.

A direct edit leaves an absent local TOML absent. If the target changed during the operation, the CLI skips replacement and advises a pull. Neither case alone causes exit 1.

## Recover a failed release

Run `podaerie check --show <show>` and correct any reported problems. Metadata edits can be accepted while delivery remains failed. Rescheduling stays blocked even with `--force`.

- To publish a due Episode, run `podaerie recover <show> --episode <episode>`. Recovery uses the latest accepted TOML and audio.
- To keep the Episode private, run `podaerie episode unpublish <show> <episode>` first. If withdrawal fails, confirm that the saved TOML has `publish = false` before running recovery. Wait for successful withdrawal before scheduling a new date. A ready Episode returns to `unpublished` and an incomplete one returns to `draft`.
- If the entire Show is stopped and withdrawal failed, run `podaerie recover <show>`. Confirm that `podaerie show info <show> --json` reports `withdrawal` as `applied`. This clears delivery failures for the Show and its Episodes. Enabled, ready Episodes that failed remain scheduled with their original dates and can be rescheduled while the Show is stopped. Resuming the Show can immediately publish overdue Episodes.

## Diagnose your environment

Use `podaerie doctor` to verify that this machine and workspace can communicate with PodAerie before creating a Show or when another command fails with an authentication, configuration, or connectivity error.

```sh
podaerie doctor
podaerie doctor --json
```

| Command | Question it answers | Requirements |
| --- | --- | --- |
| `podaerie doctor [--json]` | Can I operate from this computer? Checks Node/CLI versions, `.podaerie/config.toml`, active profile and credential presence, management API auth/protocol compatibility, `PodAerie-Worker-Version` parity warnings (non-fatal, exit `0`), and read-only management bucket listing (`ListObjectsV2`). | No Show and no `cf` required. Does not verify R2 upload (`PutObject`) permission or query npm. |
| `podaerie upgrade --check [--workspace <dir>] [--skip-npm-check] [--json]` | Are my CLI, deployed Workers, and optional local tools up to date? | Read-only; no `cf` required. Prints ordered manual commands without self-modifying global packages. |
| `podaerie status [--show <show>] [--local] [--json]` | What needs attention across my Shows? Summarizes recorded Episode counts, Show restrictions, upcoming/overdue releases, local TOML edits, pending receipts, and interrupted ID recovery. | `--local` needs no credentials or network. Recorded state does not verify live delivery. |
| `podaerie check [--show <show>] [--delivery] [--episode <episode>] [--local] [--json]` | Are metadata validation, recorded delivery outcomes, and live public feed/audio healthy? | `--delivery` samples the live public feed and one audio range; adding `--episode <episode>` verifies that specific Episode’s RSS GUID, enclosure URL, audio `HEAD`, and `bytes=0-0` range response (`--show` may be omitted in a single-Show workspace). |

`doctor` exits `0` when all required checks pass (including when non-fatal `worker_version_outdated`, `worker_version_unknown`, or `cli_version_outdated` warnings are emitted), `1` when any check fails or is skipped due to missing prerequisites, and `2` for invalid CLI options before any remote check. See [verify the connection](installation.md#3-verify-the-connection) for full text and JSON examples, permission limits, and common finding remedies.

## Check and apply upgrades

When `PodAerie-Protocol` remains compatible (protocol 4), `podaerie doctor` checks the management Worker's `PodAerie-Worker-Version` header during its existing `/v1/capabilities` probe and emits a non-fatal `warning` if versions differ or the header is absent. Successful `podaerie setup` and `podaerie upgrade` runs also record optional non-secret `deployed_version` and `deployed_at` fields in `.podaerie/installation.json`.

```sh
podaerie upgrade --check
podaerie upgrade --check --json
podaerie upgrade --dry-run
podaerie upgrade
```

`podaerie upgrade` never runs `npm install -g` or `npx skills update` automatically. Update `@podaerie/cli` manually first when instructed, then preview (`--dry-run`) and confirm `podaerie upgrade` to redeploy `copier -> management -> delivery` Workers in place via `podaerie setup --update`. Execution blocks on unresolved `.podaerie/pending/` receipts, interrupted `.podaerie/reidentify.json` recovery, stale local CLI versions (unless `--skip-npm-check` is passed), Worker downgrades, or missing `cf`; it exits `4` when confirmation is declined or `--yes` is omitted in JSON mode. See [updating PodAerie and Workers](installation.md#updating-podaerie-and-workers) for details.

## Inspect workspace status

Use `podaerie status` for a read-only overview of all locally known and remotely discovered Shows without modifying workspace files or triggering mutations.

```sh
podaerie status
podaerie status --show <show>
podaerie status --local
podaerie status --json
```

- **Show restrictions and Episode counts** — Each remote Show reports whether publication is enabled or stopped, any active restore hold or incomplete withdrawal, counts by recorded Episode status (`published`, `scheduled`, `publishing`, `unpublished`, `draft`, `error`), overdue scheduled Episode IDs, failed (`error`) Episode IDs, and the earliest upcoming release in ISO 8601 UTC (for example `Next release: e-01234567 at 2030-01-03T10:00:00.000Z (UTC)`), or `none`.
- **Recorded publication vs. live delivery** — `status` reads recorded state from the management API; it does not probe the delivery Worker or R2 custom domain. Run `podaerie check --show <show> --delivery` to verify live feed and audio reachability.
- **Offline and local findings** — `podaerie status --local` skips credentials and network requests, marks remote inspection as skipped, compares local TOML files against `.podaerie/state.json` (new, edited and missing tracked paths), lists active pending operation IDs from `.podaerie/pending/` and reports any interrupted local ID recovery (`.podaerie/reidentify.json`) separately.
- **Exit codes** — `status` exits `0` when every requested source was inspected successfully (even when findings such as overdue releases, error Episodes, stopped Shows, pending receipts or interrupted ID recovery exist), `1` when inspection is incomplete (missing credentials, remote error, mixed revision, unreadable receipt or unavailable baseline) while preserving available partial results, and `2` for usage errors such as a malformed `--show` ID.

## Inspect and change a release

Replace placeholders with IDs from the first two commands. Use a future date.

```sh
podaerie show list
podaerie episode list <show> --sort newest --limit 10
podaerie show info <show> --json
podaerie episode info <show> <episode> --json
podaerie episode list <show> --status scheduled --sort oldest --limit 1 --json
podaerie episode list <show> --search interview --after 2030-01-01 --before 2030-02-01
podaerie episode schedule <show> <episode> --at 2030-01-03T10:00:00 --dry-run
```

Check the UTC time, then rerun the last command without `--dry-run` to save.

### Find an Episode

Combine filters to narrow the list. Use `--episode-id` for the generated ID and `--episode-number` for the number listeners see. The default order is newest first. Undated Episodes sort last and disappear from date ranges.

- **Title** — `--search interview` finds that text anywhere in the title, ignoring English case. To search descriptions, pull the Show and search its `episode.toml` files in your editor.
- **Dates** — Both named days are excluded. The example above selects January 2–31 in the Show timezone. For finer boundaries, supply timestamps with offsets.
- **Results** — A positive `--limit` applies across pages. If the selection changes during listing, repeat the command.

### Read the status

Check the Show first. A stopped Show retains Episode statuses, and a restore hold blocks publication. If withdrawal is incomplete, public files may still be accessible.

| Episode status | What it means |
| --- | --- |
| `draft` | Publication is off and some preparation is missing. |
| `unpublished` | Ready, with publication turned off. |
| `scheduled` | Waiting for release. `(overdue)` means the requested time has passed. Check the Show and delivery before rescheduling. |
| `publishing` | Publication started. Wait for completion. |
| `published` | Audio and feed inclusion were confirmed at release. Apps refresh independently. |
| `error` | Run `podaerie check --show <show>` and follow [release recovery](#recover-a-failed-release). |

### Edit without opening a file

```sh
podaerie episode update <show> <episode> --title "New title" --dry-run
podaerie show update <show> --description-file description.txt --dry-run
```

Resolve unpushed edits first. Review the preview and repeat the chosen command without `--dry-run`. You can combine `--title` with one of `--description`, `--description-file <file>` or `--description-file -` (standard input). Use `--if-hash` as in the [credit example](#episode-credits-and-images) to guard against intervening edits.

- `podaerie episode publish <show> <episode>` publishes now and preserves an existing past date. The GUID stays fixed.
- **Rescheduling a public Episode withdraws it until the new date.** This requires `--force` on schedule or push. It cannot bypass conflicts, validation or unresolved delivery.
- A preview shows changes to the target. A future reservation may say `feed: none` even if PodAerie rewrites the feed without adding the Episode. An identical schedule returns `unchanged`. Check Episode info for the actual status.

### Diagnostics

In Workers Logs, `publication_preparation_failed` and `publication_failed` include `scheduled_at_ms` in Unix milliseconds. For an Episode this is its publication time. For a feed batch it is the earliest applicable outstanding release time. A batch failure may involve several Episodes. The field is null when no time can be identified.

Direct edits and dry runs check Worker support before fetching the target. For `unsupported_worker`, check the management URL and match the CLI and Workers to the installation. A preview exceeding 256 KiB per TOML file or 1 MiB for the entire request returns `preview_too_large` (exit 2). Both limits count UTF-8 bytes. If an interrupted ID change blocks an edit, `local_recovery_required` (exit 1) directs you to run `podaerie operation recover-local` first.

For a late reservation or missing Episode, check the Show first, then run targeted delivery diagnostics for that Episode:

```sh
podaerie check --delivery --episode <episode>
podaerie check --delivery --show <show> --episode <episode> --json
```

Omit `--show` when the workspace contains exactly one local Show; specify `--show <show>` when zero or multiple local Shows exist. Targeted delivery checks separate five read-only stages (`episode`, `feed`, `enclosure`, `audio_head`, and `audio_range`) without sending management credentials to public URLs or following redirects:

- **`feed` / `enclosure` failures** (unavailable or invalid RSS, missing GUID, mismatched enclosure URL, or no advertised audio path) stop before requesting unverified audio and exit nonzero.
- **`audio_head` / `audio_range` failures** preserve earlier `feed` and `enclosure` pass results so you can see whether the feed updated while audio delivery failed.
- **Temporary propagation delays** — Right after publication or an audio format replacement, cached feeds or in-flight updates can cause temporary mismatches; wait briefly and rerun the command before triggering recovery.
- **Scope of range probes** — Verifying HTTP `206` with `Range: bytes=0-0` and a positive total `Content-Range` confirms range headers and reachability only; it cannot establish full audio playback.

## Withdrawal and recovery

**To take a break, unpublish.** You can publish again later with the same Episode ID and audio.

| Goal | Command |
| --- | --- |
| Cancel a reservation or withdraw one Episode | `podaerie episode unpublish <show> <episode>` |
| Stop the feed and all public media | `podaerie show unpublish <show>` |
| Resume a Show, including overdue releases | `podaerie show publish <show>` |

Use `--dry-run` to preview these changes. Stopping a Show requires confirmation. For deletion, use `podaerie episode delete <show> <episode>` or `podaerie show delete <show>` only if you intend to delete the record. Both ask for confirmation. Deletion retains private source versions. It is separate from [cleanup](#retention-and-backups).

Check the public feed and previously shared audio URLs after withdrawal. Cached copies can remain accessible briefly and downloaded files stay on listeners’ devices. If an app still lists an Episode, check the feed directly before repeating the operation.

### When a request is interrupted

If you closed your terminal after an interrupted command or are investigating during an outage, run `podaerie status --local` (or `podaerie status` when online) to inspect the workspace without modifying files. `--local` skips credentials and network requests, compares local TOML files against `.podaerie/state.json` (reporting new, edited and missing tracked paths), lists active pending operation IDs from `.podaerie/pending/` and reports any interrupted local ID-change recovery (`.podaerie/reidentify.json`) in a separate section.

Understand what local findings do and do not prove:

- **Pending receipts are not proof of acceptance or rejection.** A file in `.podaerie/pending/` only shows that the CLI did not finish reconciling or removing the receipt. The management Worker may already have accepted the request (for example, if the connection dropped after acceptance or a local refresh/cleanup failed), or it may never have received or accepted it.
- **Abandoned receipts are archived.** Moving a receipt to `.podaerie/abandoned/` with `podaerie operation abandon <operation-id>` removes it from active pending status, but does not undo a remotely accepted change.
- **Missing local files do not imply remote deletion.** A tracked TOML path missing on disk only means it differs from the saved local baseline; run `podaerie pull --show <show>` if you want to restore the accepted remote copy.
- **Unreadable receipts or unavailable baselines mark the inspection incomplete (exit 1).** `status` omits raw receipt and metadata contents while preserving any other readable entries.

If an operation's response is uncertain, retain the operation ID shown by the CLI (or recover it with `podaerie status --local`) and run `podaerie operation retry <operation-id>`. This replays the saved request; do not invent a new operation for an uncertain outcome. If the server accepted an operation but the CLI could not update local state or remove the receipt, the CLI reports the accepted revision and delivery outcome. Fix the local error, then retry the retained operation; use `pull` if instructed to refresh the baseline. `check` reports stored publication and notification outcomes. Cloudflare Workers Logs contain diagnostic events. `recover` starts the applicable publication work again from current accepted intent; there is no automatic publication retry.

Cloudflare limits cache-purge requests, including those made by Workers Caching. In a rapid bulk-upload test, the source audio was accepted but delivery failed when the purge rate limit was reached. Inspect Workers Logs for the cause, allow the limit to replenish, and run `recover` for the affected Episode or Show. Repeated bulk operations can exhaust the limit again; space out subsequent updates. See [verification](verification.md) for the observed behavior and the applicable Cloudflare documentation.

If the CLI stops during local ID collision recovery, run `podaerie operation recover-local` to restore the pre-move files without contacting Cloudflare. Until that recovery succeeds, commands that could modify the workspace or remote state are stopped; `doctor`, `status`, `check` and `show list` remain available. A `push` also attempts the local recovery before proceeding. If the affected TOML has been edited since interruption, recovery stops and reports the file instead of overwriting the edit.

If the administrator chooses to stop retrying an unresolved operation, `podaerie operation abandon <operation-id>` requires confirmation and moves its record to `.podaerie/abandoned/`. This only changes the local record: the operation may already have been accepted, so pull the Show before preparing another update. Add `--yes --json` for noninteractive use. If the server explicitly rejected an operation but the CLI could not remove its receipt, fix the filesystem error and retry the saved operation or abandon its record. A revision conflict requires pulling the latest metadata before preparing a new update.

## Retention and backups

`podaerie inventory --show <show>` discovers attributable private R2 objects, registers unknown versions and reports unresolved claims. `podaerie cleanup --show <show> --older-than <days>` previews eligible old versions; add `--apply` and confirm to delete them. Current, delivered, pinned and uncertain sources are protected. Review the preview, especially after interrupted uploads.

Retain private R2 objects independently, including old versions needed for recovery. A database rewind will not restore deleted media. See [recovery procedures](migration-and-restore.md) for delivery retries, rebuilds with downtime, SQLite downloads and per-Show point-in-time recovery.

## Episode production workspace and optional transcription

Keep per-Episode drafting artifacts under `production/<show-id>/episodes/<episode-key>/` (where `<episode-key>` matches `e-xxxxxxxx` for an existing Episode or a slug before creation):

- Place bring-your-own (BYO) transcripts (`transcript.md`, `transcript.txt`, `transcript.srt`, `transcript.vtt`, or `transcript.json`) in that directory to reuse them directly with [`podaerie-produce`](../skills/podaerie-produce/SKILL.md).
- For optional CPU-only local transcription and speaker diarization, run `podaerie-transcribe` / `npx @podaerie/transcribe` (requires system `ffmpeg`; models are cached outside the workspace under `~/.cache/podaerie/transcribe/models/` or `PODAERIE_TRANSCRIBE_CACHE_DIR` with explicit download consent). See [`packages/transcribe/THIRD_PARTY_NOTICES.md`](../packages/transcribe/THIRD_PARTY_NOTICES.md).
- The workspace `.gitignore` generated by `podaerie init` and `podaerie setup` already excludes large local media binaries and `podaerie-transcribe-*` temp directories while keeping `GUIDE.md`, `draft.md`, and `transcript.*` trackable in a **private** Git repository. Add `production/**/transcript.*` or `production/` to `.gitignore` if you prefer not to commit them.
- Full verbatim transcript publication is out of scope for v0.9.0; transcripts are used strictly as unproofread drafting material for titles, summaries, show notes, and chapter suggestions.

## Delivery changes

After configuring and verifying the custom domain as described in [deployment](deployment.md), use `podaerie delivery migrate <show> --to https://podcasts.example.com`. `podaerie delivery rollback <show>` selects the previously committed origin, or cancels a pending migration by returning to the current origin. Both require confirmation. `check` reports the current and pending origin. An unsuccessful cutover remains pending for explicit whole-Show `recover`. Clients may retain a permanent redirect after rollback; do not remove the custom domain until affected clients have been addressed.

### Replace audio or transfer hosting

Upload a replacement with `podaerie episode upload-audio <show> <episode> <path>`. MP3, AAC in audio-only MP4 and ADTS AAC retain their original bytes. A change of format changes the enclosure extension and preserves the GUID. PodAerie copies and purges the new audio first, updates and purges the feed, then retires the old URL. A saved feed may need a refresh. If you replaced audio at the same URL, try a fresh download before assuming the replacement failed. Use `podaerie recover <show>` to retry failed delivery. Withdrawal removes every public format.

For incoming RSS and outgoing host changes use [migration and restore](migration-and-restore.md). The CLI retries public route checks for up to 20 seconds per URL while cache changes propagate. An interrupted transfer keeps the Show read-only. Inspect `show redirect-status` and repeat the pending action. If the destination fails during start, use `show redirect-cancel` to restore the original feed. A database rewind cannot rewind an external rule. If a rewind lands inside a transfer, inspect restore status and undo it before choosing a different bookmark.
