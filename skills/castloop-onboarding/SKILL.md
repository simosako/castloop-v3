---
name: castloop-onboarding
description: Guide a user from a configured Castloop workspace through creating a new podcast Show and publishing the first Episode.
---

# Launch a new podcast with Castloop

Use this skill in an already-configured Castloop workspace to create a new Show and publish its first Episode. If Cloudflare hosting or the CLI workspace is not set up yet, start with [castloop-setup](../castloop-setup/SKILL.md). For ongoing edits, schedules, and recovery after launch, use [castloop](../castloop/SKILL.md).

## Prerequisites

1. Verify the workspace is configured by running `castloop show list --json`.
2. Read `<workspace>/.castloop/installation.json` (if present) so you know the `delivery_base` URL for the final feed handoff.

## Confirmation gates

Always obtain explicit user approval before:
- Running `castloop show publish <show-id>` (makes the Show feed publicly accessible).
- Running `castloop episode publish <show-id> <episode-id>` or `castloop episode schedule ...` without `--dry-run` (publishes or schedules audio for listeners).
- Running local media conversion commands that write new files to disk.

## Step-by-step workflow

### 1. Gather Show details and validate media up front

Collect from the user:
- Show title, description, website link (HTTPS), language (BCP 47, e.g. `ja` or `en`), `explicit` (`true`/`false`), author, owner name/email, IANA timezone (e.g. `Asia/Tokyo`).
- Primary category (and optional subcategory): validate exact spelling against [apple-categories.json](../../packages/domain/src/apple-categories.json).
- Cover artwork file and first Episode audio file.

Check media requirements before uploading:
- **Cover artwork**: JPEG or PNG, square 1400–3000 px per side, RGB, **no transparency** (alpha channel), and filename extension matching `artwork` in `show.toml`.
  - If invalid (e.g. transparent PNG or non-square/wrong size), propose a local conversion command and ask before running it:
    ```sh
    magick input.png -background white -alpha remove -alpha off -colorspace sRGB -resize 1400x1400^ -gravity center -extent 1400x1400 cover.jpg
    ```
- **Audio**: MP3, M4A (AAC), or ADTS AAC (delivered without transcoding).
  - If the user has WAV/FLAC/other formats, propose an `ffmpeg` conversion command:
    ```sh
    ffmpeg -i input.wav -c:a aac -b:a 128k -movflags +faststart episode01.m4a
    ```

### 2. Create the Show and upload cover artwork

1. Create a new draft Show:
   ```sh
   castloop show new
   ```
   Capture the generated `<show-id>`.
2. Update `<show-id>/show.toml` with the collected metadata (ensuring `artwork` extension matches the cover file, e.g. `cover.jpg` or `cover.png`).
3. Push metadata:
   ```sh
   castloop push
   ```
   **Important**: Expect **exit code 2** here because the cover image is not uploaded yet. Inspect the reported issues—do not treat missing-cover exit code 2 as a fatal error. Fix any other validation issues before proceeding.
4. Upload cover artwork:
   ```sh
   castloop show upload-cover <show-id> <cover-file>
   ```
5. Check readiness with `castloop show info <show-id> --json`.
6. **Confirmation gate**: summarize the Show metadata and cover details and ask for explicit approval before enabling Show publication:
   ```sh
   castloop show publish <show-id>
   ```

### 3. Create, upload, preview, and publish the first Episode

1. Create the draft Episode:
   ```sh
   castloop episode new <show-id>
   ```
   Capture `<episode-id>`.
2. Edit `<show-id>/<episode-id>/episode.toml` with the Episode title, description, `explicit`, optional Episode-specific `author` (omit to inherit from Show), and optional `publish_at` if scheduling.
3. Push metadata:
   ```sh
   castloop push
   ```
   **Important**: Expect **exit code 2** while audio and publication date are still missing. Confirm no unexpected metadata errors exist.
4. Upload audio:
   ```sh
   castloop episode upload-audio <show-id> <episode-id> <audio-file>
   ```
   (Exit code 2 is also expected if no release date is set yet.)
   If the user wants Episode-specific artwork, upload it with `castloop episode upload-cover <show-id> <episode-id> <image> --if-hash <sha256> --json` using the fresh `data.sha256` from `castloop episode info <show-id> <episode-id> --json`.
5. Preview publication or schedule:
   ```sh
   castloop episode publish <show-id> <episode-id> --dry-run --json
   ```
   (Or `castloop episode schedule <show-id> <episode-id> --at <YYYY-MM-DDTHH:MM:SS> --dry-run --json` for a future release.)
   Inspect the resolved UTC timestamp and issues.
6. **Confirmation gate**: present the dry-run summary to the user and obtain explicit approval before executing the exact same command without `--dry-run`.

### 4. Verify live delivery and hand off the feed URL

1. Run delivery verification:
   ```sh
   castloop check --show <show-id> --delivery --json
   ```
   Confirm the RSS feed and HTTP `206` audio range check pass.
2. Share the public feed URL (`<delivery_base>/<show-id>/feed.xml`) so the user can test it in a podcast app. See [getting-started](../../docs/getting-started.md) for reference.

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, R2 S3 keys, Cloudflare API tokens, or credentials files.
- Keep private owner contact emails out of public logs or unnecessary summaries.
