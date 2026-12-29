---
name: castloop-migrate
description: Guide offline RSS import, warning triage, resumable media upload, feed verification, and host transfer into or out of Castloop.
---

# Import and migrate a podcast with Castloop

Use this skill to import an existing podcast RSS feed into Castloop, verify feed/media parity, and coordinate host transfer. Keep the old podcast host active until the new Castloop feed is verified in a podcast app. See [migration-and-restore](../../docs/migration-and-restore.md) and [castloop](../castloop/SKILL.md) for detailed command semantics.

## Prerequisites

1. Verify the target Castloop installation exists and note its `.castloop/config.toml` values (`management_url`, `account_id`, `management_bucket`, `delivery_bucket`) and `delivery_base` from `.castloop/installation.json`.
2. Choose a **fresh, empty directory** for the offline import (do not run `castloop import` inside an existing populated workspace).
3. Confirm an explicit IANA timezone (e.g. `Asia/Tokyo`, `UTC`) for imported episode timestamps and confirm the source RSS feed URL (or local snapshot file).

## Confirmation gates

Always obtain explicit user approval before:
- Applying edits (especially bulk edits) to imported `show.toml` or `episode.toml` files.
- Running a >101-copy full rebuild (`--yes` on `show publish` or `castloop recover <show-id> --rebuild`), explaining potential temporary delivery downtime.
- Publishing the imported Show (`castloop show publish <show-id>`).
- Executing any outgoing host-transfer redirect transition (`start`, `cancel`, `finish`), stating the exact destination URLs and timing.

## Step-by-step workflow

### 1. Run offline RSS import in a fresh directory

```sh
mkdir -p <import-dir> && cd <import-dir>
castloop import <rss-url-or-file> --timezone <IANA-timezone> --json
```

- If interrupted while the source feed is unchanged, retry against the saved snapshot in the same directory.
- If the source feed changed or the inventory is incompatible, start fresh in a new empty directory.

### 2. Triage `check --local` diagnostics

```sh
castloop check --local --json
```

1. Read both `summary` counts and individual `issues`.
2. Separate **informational warnings** (normalized tags, stripped unsupported elements, `author_email_removed`) from **blocking errors** (missing required Show/Episode fields, invalid Apple category against [apple-categories.json](../../packages/domain/src/apple-categories.json), unsupported audio formats, invalid cover images).
3. When explaining `author_email_removed`, summarize the count and meaning **without quoting or printing any private email addresses**.
4. **Confirmation gate**: present a concise summary of warnings, blocking errors, and proposed TOML fixes (or media conversion commands for incompatible files) and obtain explicit user approval before modifying files.
5. Re-run `castloop check --local --json` until zero blocking errors remain.

### 3. Connect workspace and run resumable upload

1. Configure the import directory with the target installation settings (`castloop config set management_url ...`, `account_id`, `management_bucket`, `delivery_bucket`) matching the configured installation.
2. Upload metadata and media using **`castloop import upload --json`**—**never substitute ordinary `castloop push` for `castloop import upload`**.
   ```sh
   castloop import upload --json
   ```
3. Require exit code `0` and zero unresolved items:
   - On network/interruption failure, retry the exact same `castloop import upload --json` command in the original import directory.
   - Stop immediately on changed targets, conflicts, or uncertain Show/Episode identities and ask the user before taking action.
4. Keep Show publication **OFF** until upload verification passes.

### 4. Verify staged Show and plan publication

1. Inspect the imported Show and plan copy counts:
   ```sh
   castloop check --show <show-id> --json
   castloop show info <show-id> --json
   ```
   Count one extra copy per explicit Episode cover image when estimating total publish copies.
2. **Confirmation gate (>101 copies)**: if total copies exceed 101, explain that publication requires a full rebuild (which can cause brief downtime if already live) and obtain separate explicit approval before passing `--yes`. If a full rebuild is interrupted, require approval before running `castloop recover <show-id> --rebuild`.
3. **Confirmation gate (Show publication)**: obtain explicit user approval before running:
   ```sh
   castloop show publish <show-id>
   ```
   (Add `--yes` only with explicit approval when a full rebuild is required.)

### 5. Verify old-vs-new feed parity before switching hosts

1. Verify Castloop delivery:
   ```sh
   castloop check --show <show-id> --delivery --json
   ```
2. Compare the original RSS feed against `<delivery_base>/<show-id>/feed.xml` and report a checklist covering:
   - Total published Episode count
   - Exact `<guid>` preservation for every Episode
   - `<pubDate>` consistency
   - Enclosure MIME type and byte lengths
   - HTTP `206` Range support on sampled audio enclosures
3. Only after the user confirms playback in a podcast app, guide them to configure the redirect on the old host (or, if moving to a custom domain on Castloop first, follow [delivery-domains](../../docs/delivery-domains.md) and [custom-domain migration](../../docs/migration-and-restore.md#custom-domain-migration)).

### 6. Outgoing host transfer (moving away from Castloop)

1. Always inspect current state first:
   ```sh
   castloop show redirect-status <show-id> --json
   ```
2. Review drafts and resolve scheduled Episodes before starting a redirect.
3. **Confirmation gate**: obtain explicit approval for each transition (`start`, `cancel`, `finish`), confirming exact destination URLs and retired URLs.
4. Keep the Show read-only and preserve media during forwarding; only retry a pending transition; pull the stopped Show after `finish` before any edits. See [castloop](../castloop/SKILL.md) and [host transfer](../../docs/migration-and-restore.md#move-to-another-podcast-host).

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, R2 S3 keys, `CLOUDFLARE_API_TOKEN`, `CASTLOOP_REDIRECT_API_TOKEN`, `ZONE_PURGE_TOKEN`, or private email addresses stripped by `author_email_removed`.
- If credentials must be supplied by the user, direct them to use environment variables or no-echo terminal prompts outside chat.
