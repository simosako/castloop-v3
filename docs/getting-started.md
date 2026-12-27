# Publish your first Show and Episode

[日本語](getting-started_ja.md)

Use this guide for a **new podcast**. A Show is the podcast and an Episode is one installment. If you already have a feed, [import it](migration-and-restore.md#prepare-a-podcast-from-another-host) to preserve the IDs podcast apps use to recognize Episodes.

Finish [installation](installation.md) first. Open your workspace (the folder containing `.castloop`). Have a cover image, an audio file and your podcast website URL ready. Use files you have permission to publish.

Replace `<show-id>` and `<episode-id>` with the IDs Castloop prints, **including** the `s-` and `e-` prefixes. Remove the angle brackets. Replace example paths with your own and quote paths containing spaces. Run one command at a time.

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
artwork = "cover.png"
categories = [{ name = "Music" }]
explicit = false
timezone = "America/Los_Angeles"
type = "episodic"
```

Use a real HTTPS website that represents the podcast. `timezone` must be an IANA time-zone name such as `Asia/Tokyo` or `America/Los_Angeles`. Keep `publish = false` until the TOML and cover image are ready.

Choose a name from the [category list](../packages/domain/src/apple-categories.json). For JPEG, change `artwork` to `"cover.jpg"` now. Keep `schema_version = 1` for editable files, even on storage schema 4. Fix any TOML syntax errors, unknown keys or incorrect value types before continuing.

Push the Show TOML:

```sh
castloop push --show <show-id>
```

**Check the result before continuing.** A saved draft can report missing artwork and exit with code `2`. Continue if the draft was accepted and the missing cover is the only issue. Correct any other errors first.

Upload a square RGB JPEG or PNG, 1400–3000 pixels per side, without transparency.

```sh
castloop show upload-cover <show-id> /path/to/cover.png
```

Match the image format to the `artwork` extension. The local filename can differ. Once the upload succeeds, enable the Show.

```sh
castloop show publish <show-id>
```

This makes the Show public. Keep the Episode in draft until you are ready for listeners to hear it.

## 2. Create an Episode and add its audio

Create an Episode for the Show:

```sh
castloop episode new <show-id>
```

The command prints an Episode ID such as `e-abcdefgh` and creates `<show-id>/<episode-id>/episode.toml`. Edit the file, keeping the generated `schema_version`, `id`, and `show_id`. Fill in the title and description. For immediate publication, leave the generated `published_at` line commented out. Castloop can set the date when you publish.

```toml
schema_version = 1
id = "e-abcdefgh"
show_id = "s-abcdefgh"
publish = false
title = "Episode 1: Getting started"
description = "An introduction to the podcast and what to expect."
episode_type = "full"
```

Save the draft first.

```sh
castloop push --show <show-id>
```

Look for `Saved` and a revision number. Missing audio and a missing publication time are expected here (exit code `2`). Castloop may add the Show timezone and save a backup ending in `.bak`. Check for other issues before uploading. Use MP3, AAC in audio-only MP4 (`.m4a`) or ADTS AAC (`.aac`). Castloop serves the original bytes.

```sh
castloop episode upload-audio <show-id> <episode-id> /path/to/episode.mp3
```

If you see `Audio accepted` and the only remaining issue is `published_at`, continue even with exit code `2`. The audio is private. The next step supplies the missing time.

To schedule this Episode, skip to [step 4](#4-schedule-another-episode). To publish now, preview the change.

```sh
castloop episode publish <show-id> <episode-id> --dry-run
```

Check the IDs and the preview. The actual publication time is set when you run the command again. **The next command makes the Episode public.**

```sh
castloop episode publish <show-id> <episode-id>
```

## 3. Check the feed and listen

Look for `published` in the Episode details. The delivery check tests the public feed and one audio range. On a Show with several Episodes, play the specific one you just published as well.

```sh
castloop episode info <show-id> <episode-id>
castloop check --show <show-id> --delivery
```

Find the delivery Worker URL printed during installation. The feed URL is:

```text
https://<delivery-worker>.<workers-subdomain>.workers.dev/<show-id>/feed.xml
```

Open the URL in a browser to inspect the RSS XML, or paste it into your podcast app's Add by URL / Subscribe by URL flow. Replace all placeholders with the Worker name, `workers.dev` subdomain, and Show ID from your installation. The feed, cover, and published audio are public.

Adding the feed by URL lets you listen in that app. To appear in a public directory, submit the feed to that directory separately.

If publication fails, run `castloop check --show <show-id>`. Fix the reported field or missing file. If Castloop saved the change but delivery failed, follow [release recovery](operations.md#recover-a-failed-release) before trying again.

## 4. Schedule another Episode

For a new Episode, repeat step 2 through the audio upload. Leave `publish = false` in the draft. Replace the IDs and pick a future time. A time without an offset uses the Episode timezone, defaulting to the Show timezone. Run the preview first and check the UTC time before running the second command.

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

After checking the preview, save and verify the reservation.

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
castloop episode list <show-id> --status scheduled --sort oldest --limit 5
castloop episode info <show-id> <episode-id>
```

Run `schedule` again to move the reservation. To cancel it, run `castloop episode unpublish <show-id> <episode-id>`. Your private audio stays in place.

The time is the earliest publication can start. Your computer can be offline. A stopped Show or restore hold prevents release. Processing takes time (`publishing`), and apps refresh independently after `published`. If it looks late, inspect the feed and run `castloop check --show <show-id> --delivery` before changing the reservation.

## Optional Episode credits and cover

An Episode uses the Show author and cover unless you override them. Substitute your IDs below. These commands change the title and author together, then upload a cover. Changes to a published Episode can reach listeners immediately. Use a square RGB PNG or JPEG, 1400–3000 pixels wide, without transparency. Upload again to replace the image.

```sh
castloop episode info s-abcdefgh e-abcdefgh --json
castloop episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
castloop episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

Use `episode update` with `--clear-author` or `--clear-artwork` to inherit the corresponding Show value again. If an edit conflicts, save your local work, pull and compare changes before retrying. See [operations](operations.md#episode-credits-and-images) for guarded updates.

## Next steps

- Add another Episode with `castloop episode new <show-id>`.
- Use `castloop pull --show <show-id>` before editing metadata on another computer.
- See the [operations guide](operations.md) for editing, replacing audio, withdrawing Episodes, recovery, and backups.
- [Compare delivery domains](delivery-domains.md) before submitting your feed to directories.
