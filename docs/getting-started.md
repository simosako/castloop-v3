# Publish your first Show and Episode

[日本語](getting-started_ja.md)

This guide starts after you have completed the [installation guide](installation.md), deployed Castloop, and configured the CLI workspace and credentials. It walks through creating a Show, publishing an Episode, and opening the feed in a podcast app. Replace every placeholder such as `<show-id>` and `/path/to/file` with your actual values.

Already publishing elsewhere? Follow [host migration](migration-and-restore.md) to preserve existing Episode GUIDs.

## 1. Create and prepare a Show

From your Castloop workspace, create a Show:

```sh
castloop show new
```

Castloop prints an ID such as `s-abcdefgh` and creates `<show-id>/show.toml`. Open that file in an editor. Keep the generated `schema_version` and `id`, then fill in the publication fields. For example:

```toml
schema_version = 1
id = "s-abcdefgh"
publish = false
title = "My Podcast"
description = "Conversations about independent music."
website = "https://example.com/podcast"
language = "en"
author = "Alex Example"
artwork = "cover.jpg"
categories = [{ name = "Music" }]
explicit = false
timezone = "America/Los_Angeles"
type = "episodic"
```

Use a real HTTPS website that represents the podcast. `timezone` must be an IANA time-zone name such as `Asia/Tokyo` or `America/Los_Angeles`. Keep `publish = false` until the TOML and cover image are ready. Only fields in Castloop's schema are accepted; TOML syntax errors, unknown keys, and values of the wrong type stop the push.

Push the Show TOML:

```sh
castloop push --show <show-id>
```

The Show saves the draft in SQLite. Before editing again, run `castloop pull --show <show-id>`. Pull generates TOML from the stored values. Comments and key order can change. If a hash conflict occurs, pull again and compare any local `.bak` with the downloaded file before reapplying your edits. Media stays in R2.

Since the cover image is not uploaded yet, Castloop may report a publication validation issue; that is expected for this draft. Upload a square RGB JPEG or PNG cover image, 1400–3000 pixels per side, without transparency:

```sh
castloop show upload-cover <show-id> /path/to/cover.jpg
```

The extension in the local filename must match the `artwork` filename in `show.toml` (`.jpg` or `.png`). Now set `publish = true` in `show.toml` and push again:

```sh
castloop push --show <show-id>
```

The Show is ready for public Episodes when its metadata and cover pass validation and delivery succeeds.

## 2. Create an Episode and add its audio

Create an Episode for the Show:

```sh
castloop episode new <show-id>
```

The command prints an Episode ID such as `e-abcdefgh` and creates `<show-id>/<episode-id>/episode.toml`. Edit the file, keeping the generated `schema_version`, `id`, and `show_id`. Fill in the title, description, and publication time. For an immediate first publication, use a TOML local date-time in the past; it is interpreted in the Show's time zone unless you specify an offset:

```toml
schema_version = 1
id = "e-abcdefgh"
show_id = "s-abcdefgh"
publish = false
title = "Episode 1: Getting started"
description = "An introduction to the podcast and what to expect."
published_at = 2025-01-01T12:00:00
episode_type = "full"
```

Push the Episode metadata and upload the audio. The example uses MP3. You can also use AAC in audio-only MP4 (`.m4a`) or ADTS (`.aac`). Castloop checks the contents and serves the original bytes.

```sh
castloop push --show <show-id>
castloop episode upload-audio <show-id> <episode-id> /path/to/episode.mp3
```

The first push can report that audio is missing and exit with code `2`. The valid Episode TOML is still saved as a draft; the Episode is not published. After the upload succeeds, edit `episode.toml`, set `publish = true`, and push again:

```sh
castloop push --show <show-id>
```

Castloop validates the Show, Episode, and audio before publication. An Episode with invalid or incomplete metadata is left out of the feed and its audio is not made public. A future `published_at` time schedules publication automatically; it may go live a minute or two after the specified time.

## 3. Check the feed and listen

Check publication status and probe the public feed and audio:

```sh
castloop check --show <show-id> --delivery
```

Find the delivery Worker URL printed during installation. The feed URL is:

```text
https://<delivery-worker>.<workers-subdomain>.workers.dev/<show-id>/feed.xml
```

Open the URL in a browser to inspect the RSS XML, or paste it into your podcast app's Add by URL / Subscribe by URL flow. Replace all placeholders with the Worker name, `workers.dev` subdomain, and Show ID from your installation. The feed, cover, and published audio are public.

If validation fails, read the reported field or file, correct the TOML or replace the missing asset, and run `castloop push --show <show-id>` again. If delivery remains pending or fails, inspect `castloop check --show <show-id>` and follow the recovery guidance in the [operations guide](operations.md).

## 4. Schedule another Episode

Repeat step 2 through the audio upload. Leave `publish = false` in the draft. Replace the IDs and pick a future time. A time without an offset uses the Episode timezone, defaulting to the Show timezone. Run the preview first and check the UTC time before running the second command.

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
castloop episode list <show-id> --status scheduled --sort oldest --limit 5
castloop episode info <show-id> <episode-id>
```

Run `schedule` again to move the reservation. To cancel it, run `castloop episode unpublish <show-id> <episode-id>`. Your private audio stays in place.

The time is the earliest publication can start. Your computer can be offline. A stopped Show or restore hold prevents release. Processing takes time (`publishing`), and apps refresh independently after `published`. If it looks late, inspect the feed and run `castloop check --show <show-id> --delivery` before changing the reservation.

## Optional Episode credits and cover

An Episode uses the Show author and cover unless you override them. Substitute your IDs below. The update changes both fields together. Use a square RGB PNG or JPEG, 1400–3000 pixels wide, without transparency. Upload again to replace the image.

```sh
castloop episode info s-abcdefgh e-abcdefgh --json
castloop episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
castloop episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

Use `episode update` with `--clear-author` or `--clear-artwork` to inherit the corresponding Show value again. If an edit conflicts, save your local work, pull and compare changes before retrying. See [operations](operations.md#episode-credits-and-images) for guarded updates. During RSS import, use `castloop check --local --json` for individual findings and counts.

## Next steps

- Add another Episode with `castloop episode new <show-id>`.
- Use `castloop pull --show <show-id>` before editing metadata on another computer.
- See the [operations guide](operations.md) for editing, replacing audio, withdrawing Episodes, recovery, and backups.
- See the [custom-domain migration guide](migration-and-restore.md) when you are ready to use your own domain.
