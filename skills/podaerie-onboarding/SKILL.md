---
name: podaerie-onboarding
description: Guide a user from a configured PodAerie workspace through creating a new podcast Show and publishing the first Episode.
---

# Launch a new podcast with PodAerie

Use this skill in an already-configured PodAerie workspace to create a new Show and publish its first Episode (you can invoke `podaerie` or its shorthand alias `podae`). If Cloudflare hosting or the CLI workspace is not set up yet, start with `podaerie-setup`. For ongoing edits, schedules, and recovery after launch, use `podaerie`. For Show editorial guidance (`production/<show-id>/GUIDE.md`), use `podaerie-editorial`. For Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`), use `podaerie-produce`.

## Prerequisites

1. Verify the workspace is configured by running `podaerie show list --json` (and `podaerie auth list --json` if troubleshooting credentials).
2. In a workspace with a single Show, `<show-id>` can be omitted on Show and Episode commands; when multiple Shows exist, pass `<show-id>` explicitly.

## Confirmation gates

Always obtain explicit user approval before:
- Running `podaerie show publish` (makes the Show feed publicly accessible).
- Running `podaerie episode publish ...` or `podaerie episode schedule ...` without `--dry-run` (publishes or schedules audio for listeners).
- Running local `ffmpeg` or `magick` media conversion commands that write new files to disk.

## Step-by-step workflow

### 1. Gather Show details and validate inputs

Collect from the user:
- Show title, description, website link (HTTPS), language (BCP 47, e.g. `ja` or `en`), `explicit` (`true`/`false`), author, optional owner name/email, IANA timezone (e.g. `Asia/Tokyo`).
- Primary category (and optional subcategory): validate exact spelling against [apple-categories.json](references/apple-categories.json) (`Name` or `Name:Subcategory`).
- Cover artwork file (square 1400–3000 px RGB JPEG/PNG without transparency) and first Episode audio file (MP3, M4A AAC, or ADTS AAC).

### 2. Create the Show and upload cover in one unpublished step

Run `podaerie show create` (validates metadata and cover locally before making any writes, absorbs expected intermediate missing-cover steps, and leaves `publish = false`):

```sh
podaerie show create \
  --title "<title>" \
  --description "<description>" \
  --website "https://..." \
  --language "ja" \
  --author "<author>" \
  --category "<Category[:Subcategory]>" \
  --timezone "Asia/Tokyo" \
  --explicit false \
  --cover /path/to/cover.jpg \
  --json
```

- If cover validation fails (exit code 2), the CLI prints a tailored, copy-pasteable `magick` command. **Confirmation gate**: show the command to the user and ask approval before running it, then re-run `podaerie show create` with the converted file.
- For manual TOML editing instead of one-shot flags, `podaerie show new` -> edit -> `podaerie push` -> `podaerie show upload-cover` remains supported.
- **Confirmation gate**: summarize the created Show metadata, cover details, and expected feed URL (`data.feed_url`) and ask for explicit approval before enabling Show publication:
  ```sh
  podaerie show publish
  ```
  (Pass `<show-id>` explicitly if the workspace has multiple Shows.)

### 3. Create, preview, and publish the first Episode

1. Create the Episode and upload audio (and optional Episode-specific `--cover`) in one unpublished step (`publish = false`, exit code 0):
   ```sh
   podaerie episode create \
     --title "<episode-title>" \
     --description "<episode-description>" \
     --audio /path/to/episode.m4a \
     --json
   ```
   - If audio or cover validation fails (exit code 2), the CLI prints a tailored `ffmpeg` or `magick` command. **Confirmation gate**: ask approval before running local conversion commands, then re-run `podaerie episode create`.
   - Capture `<episode-id>` from `data.episode_id`.
2. Preview publication or schedule:
   ```sh
   podaerie episode publish <episode-id> --dry-run --json
   ```
   (Or `podaerie episode schedule <episode-id> --at <YYYY-MM-DDTHH:MM:SS> --dry-run --json` for a future release; prefix `<show-id>` when multiple Shows exist.)
   Inspect the resolved UTC timestamp and issues.
3. **Confirmation gate**: present the dry-run summary to the user and obtain explicit approval before executing the exact same command without `--dry-run`.

### 4. Verify live delivery and hand off the feed URL

1. Run delivery verification:
   ```sh
   podaerie check --delivery --json
   ```
   Confirm the RSS feed, `feed_url`, and HTTP `206` audio range check pass.
2. Share the ready-to-subscribe `feed_url` (`<delivery_base>/<show-id>/feed.xml`) reported by `podaerie check` / `podaerie show info` so the user can test it in a podcast app. See [getting-started](https://github.com/simosako/podaerie/blob/main/docs/getting-started.md) for reference.

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, R2 S3 keys, Cloudflare API tokens, or credentials files.
- Keep private owner contact emails out of public logs or unnecessary summaries.
