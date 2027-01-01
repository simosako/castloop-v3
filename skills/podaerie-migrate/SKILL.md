---
name: podaerie-migrate
description: Guide offline RSS import, warning triage, resumable media upload, feed verification, and host transfer into or out of PodAerie.
---

# Import and migrate a podcast with PodAerie

Use this skill to import an existing podcast RSS feed into PodAerie, verify feed/media parity, and coordinate host transfer (you can invoke `podaerie` or its shorthand alias `podae`). Keep the old podcast host active until the new PodAerie feed is verified in a podcast app. See [migration-and-restore](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md) and `podaerie` for detailed command semantics, use `podaerie-editorial` to create or update Show editorial guidance (`production/<show-id>/GUIDE.md`) from the imported Show, and use `podaerie-produce` for Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`).

## Prerequisites

1. Verify the target PodAerie workspace is configured (`podaerie show list --json`). You can run `podaerie import` **directly inside that configured workspace** (PodAerie allocates a non-colliding Show ID and blocks accidental `podaerie push` on the unuploaded import), OR prepare in a fresh offline directory and link it later with `--workspace <configured-workspace>`.
2. Confirm an explicit IANA timezone (e.g. `Asia/Tokyo`, `UTC`) for imported episode timestamps and confirm the source RSS feed URL.

## Confirmation gates

Always obtain explicit user approval before:
- Applying edits (especially bulk edits) to imported `show.toml` or `episode.toml` files, or running local `ffmpeg`/`magick` media conversion commands.
- Running a >101-copy full rebuild (`--yes` on `show publish` or `podaerie recover <show-id> --rebuild`), explaining potential temporary delivery downtime.
- Publishing the imported Show (`podaerie show publish <show-id>`).
- Executing any outgoing host-transfer redirect transition (`start`, `cancel`, `finish`), stating the exact destination URLs and timing.

## Step-by-step workflow

### 1. Prepare RSS import locally

Directly inside the configured workspace (recommended):
```sh
podaerie import <rss-url> --timezone <IANA-timezone> --json
```
Or in a separate offline staging directory (linked now or at upload time with `--workspace <configured-workspace>`):
```sh
mkdir -p <import-dir> && cd <import-dir>
podaerie import <rss-url> --timezone <IANA-timezone> --workspace <configured-workspace> --json
```

- If interrupted while the source feed is unchanged, retry against the saved snapshot in the same directory.
- If the source feed changed or the inventory is incompatible, start fresh in a new empty directory.

### 2. Triage `check --local` diagnostics

```sh
podaerie check --local --json
```

1. Read both `summary` counts and individual `issues`.
2. Separate **informational warnings** (normalized tags, stripped unsupported elements, `author_email_removed`) from **blocking errors** (missing required Show/Episode fields, invalid Apple category against [apple-categories.json](references/apple-categories.json), unsupported audio formats, invalid cover images).
3. Media validation failures include tailored `ffmpeg`/`magick` hints referencing the saved `cover.original` / `audio.original` path.
4. When explaining `author_email_removed`, summarize the count and meaning **without quoting or printing any private email addresses**.
5. **Confirmation gate**: present a concise summary of warnings, blocking errors, and proposed TOML fixes (or media conversion commands) and obtain explicit user approval before modifying files.
6. Re-run `podaerie check --local --json` until zero blocking errors remain.

### 3. Run resumable private upload

1. Upload metadata and media using **`podaerie import upload --json`** (pass `--workspace <configured-workspace>` if prepared in an unlinked offline directory)—**never substitute ordinary `podaerie push` for `podaerie import upload`**.
   ```sh
   podaerie import upload --json
   ```
2. Require exit code `0` and zero unresolved items:
   - On network/interruption failure, retry the exact same `podaerie import upload --json` command in the original import directory.
   - Stop immediately on changed targets, conflicts, or uncertain Show/Episode identities and ask the user before taking action.
3. Keep Show publication **OFF** until upload verification passes.

### 4. Verify staged Show and plan publication

1. Inspect the imported Show and plan copy counts:
   ```sh
   podaerie check --show <show-id> --json
   podaerie show info <show-id> --json
   ```
   Count one extra copy per explicit Episode cover image when estimating total publish copies.
2. **Confirmation gate (>101 copies)**: if total copies exceed 101, explain that publication requires a full rebuild (which can cause brief downtime if already live) and obtain separate explicit approval before passing `--yes`. If a full rebuild is interrupted, require approval before running `podaerie recover <show-id> --rebuild`.
3. **Confirmation gate (Show publication)**: obtain explicit user approval before running:
   ```sh
   podaerie show publish <show-id>
   ```
   (Add `--yes` only with explicit approval when a full rebuild is required.)

### 5. Verify old-vs-new feed parity before switching hosts

1. Run automated feed parity and HTTP `206` Range verification:
   ```sh
   podaerie import verify --json
   ```
   (Pass `--sample all` to probe every audio enclosure, or `--old <path-or-url>` / `--new <url>` to compare custom feeds.)
   Report the verification checklist covering:
   - Total published Episode count (`counts`)
   - Exact `<guid>` and `isPermaLink` preservation (`guids`)
   - `<pubDate>` instant equality (`dates`)
   - Enclosure MIME type and byte lengths (`enclosures`)
   - HTTP `206` Range probe results (`range_probes`)
2. Also confirm live delivery with `podaerie check --show <show-id> --delivery --json` and share `feed_url`.
3. Only after the user confirms playback in a podcast app, guide them to configure the redirect on the old host (or, if moving to a custom domain on PodAerie first, follow [delivery-domains](https://github.com/simosako/podaerie/blob/main/docs/delivery-domains.md) and [custom-domain migration](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md#custom-domain-migration)).

### 6. Outgoing host transfer (moving away from PodAerie)

1. Always inspect current state first:
   ```sh
   podaerie show redirect-status <show-id> --json
   ```
2. Review drafts and resolve scheduled Episodes before starting a redirect.
3. **Confirmation gate**: obtain explicit approval for each transition (`start`, `cancel`, `finish`), confirming exact destination URLs and retired URLs.
4. Keep the Show read-only and preserve media during forwarding; only retry a pending transition; pull the stopped Show after `finish` before any edits. See `podaerie` and [host transfer](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md#move-to-another-podcast-host).

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, R2 S3 keys, `CLOUDFLARE_API_TOKEN`, `PODAERIE_REDIRECT_API_TOKEN`, `ZONE_PURGE_TOKEN`, or private email addresses stripped by `author_email_removed`.
- If credentials must be supplied by the user, direct them to use environment variables or no-echo terminal prompts outside chat.
