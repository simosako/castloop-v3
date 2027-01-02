# Publish your first Show and Episode

[日本語](getting-started_ja.md)

Use this guide for a **new podcast**. A Show is the podcast and an Episode is one installment. If you already have a feed, [import it](migration-and-restore.md#prepare-a-podcast-from-another-host) to preserve the IDs podcast apps use to recognize Episodes.

Finish [installation](installation.md) first. Open your workspace (the folder containing `.podaerie`). Have a cover image, an audio file and your podcast website URL ready. Use files you have permission to publish. You can use either `podaerie` or the shorter alias `podae` for any CLI command below.

Replace `<show-id>` and `<episode-id>` with the IDs PodAerie prints, **including** the `s-` and `e-` prefixes. Remove the angle brackets. When your workspace contains a single Show, you can omit `<show-id>` on Show and Episode commands. Replace example paths with your own and quote paths containing spaces. Run one command at a time.

## 1. Create and prepare a Show

From your PodAerie workspace, create a Show and upload its cover in one unpublished step (interactive when run in a terminal, or one-shot with flags):

```sh
podaerie show create \
  --title "My Podcast" \
  --description "Conversations about independent music." \
  --website "https://example.com/podcast" \
  --language "en" \
  --author "Alex Example" \
  --category "Music" \
  --explicit false \
  --timezone "America/Los_Angeles" \
  --cover /path/to/cover.png
```

`show create` validates metadata and cover artwork locally before writing anything, absorbs expected intermediate missing-cover steps, leaves `publish = false`, and prints copy-pasteable `magick` hints if cover validation fails. You can also use the manual draft flow (`podaerie show new` -> edit `<show-id>/show.toml` -> `podaerie push` -> `podaerie show upload-cover`).

Once the Show is ready, enable it:

```sh
podaerie show publish
```

This makes the Show public. Keep the Episode in draft until you are ready for listeners to hear it.

### Manual draft alternative

If you prefer editing `show.toml` directly:

```sh
podaerie show new
```

PodAerie prints an ID such as `s-abcdefgh` and creates `<show-id>/show.toml`. Open that file in an editor. Keep the generated `schema_version` and `id`, then fill in the publication fields. For example:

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
podaerie push --show <show-id>
```

**Check the result before continuing.** A saved draft can report missing artwork and exit with code `2`. Continue if the draft was accepted and the missing cover is the only issue. Correct any other errors first.

Upload a square RGB JPEG or PNG, 1400–3000 pixels per side, without transparency.

```sh
podaerie show upload-cover <show-id> /path/to/cover.png
```

Match the image format to the `artwork` extension. The local filename can differ. Once the upload succeeds, enable the Show.

```sh
podaerie show publish <show-id>
```

This makes the Show public. Keep the Episode in draft until you are ready for listeners to hear it.

## 2. Create an Episode and add its audio

Create an Episode and upload its audio (and optional `--cover`) in one unpublished step (run without flags in a terminal for interactive prompts, or pass flags directly):

```sh
podaerie episode create \
  --title "Episode 1: Getting started" \
  --description "An introduction to the podcast and what to expect." \
  --audio /path/to/episode.mp3
```

`episode create` validates metadata and audio locally first (printing copy-pasteable `ffmpeg` conversion hints if needed), absorbs expected intermediate exit-code-2 states, and leaves the Episode unpublished (`publish = false`). For manual TOML editing, `podaerie episode new` -> edit -> `podaerie push` -> `podaerie episode upload-audio` remains available.

To schedule this Episode, skip to [step 4](#4-schedule-another-episode). To publish now, preview the change (you can omit `<show-id>` when the workspace contains a single Show):

```sh
podaerie episode publish <episode-id> --dry-run
```

Check the IDs and the preview. The actual publication time is set when you run the command again. **The next command makes the Episode public.**

```sh
podaerie episode publish <episode-id>
```

## 3. Check the feed and listen

Look for `published` in the Episode details. The delivery check tests the public feed and one audio range, and prints the ready-to-subscribe `Feed URL` directly. On a Show with several Episodes, play the specific one you just published as well.

```sh
podaerie episode info <episode-id>
podaerie check --delivery
```

`podaerie check`, `podaerie show info`, and `podaerie show publish` print the ready-to-subscribe `Feed URL` (`<delivery_base>/<show-id>/feed.xml`). If you configured a workspace manually without `podaerie setup`, you can save the delivery origin once with `podaerie config set delivery_base <https-origin>`.

Open the URL in a browser to inspect the RSS XML, or paste it into your podcast app's Add by URL / Subscribe by URL flow. The feed, cover, and published audio are public.

Adding the feed by URL lets you listen in that app. To appear in a public directory, submit the feed to that directory separately.

If publication fails, run `podaerie check --show <show-id>`. Fix the reported field or missing file. If PodAerie saved the change but delivery failed, follow [release recovery](operations.md#recover-a-failed-release) before trying again.

## 4. Schedule another Episode

For a new Episode, repeat step 2 through the audio upload. Leave `publish = false` in the draft. Replace the IDs and pick a future time. A time without an offset uses the Episode timezone, defaulting to the Show timezone. Run the preview first and check the UTC time before running the second command.

```sh
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

After checking the preview, save and verify the reservation.

```sh
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
podaerie episode list <show-id> --status scheduled --sort oldest --limit 5
podaerie episode info <show-id> <episode-id>
```

Run `schedule` again to move the reservation. To cancel it, run `podaerie episode unpublish <show-id> <episode-id>`. Your private audio stays in place.

The time is the earliest publication can start. Your computer can be offline. A stopped Show or restore hold prevents release. Processing takes time (`publishing`), and apps refresh independently after `published`. If it looks late, inspect the feed and run `podaerie check --show <show-id> --delivery` before changing the reservation.

## Optional Episode credits and cover

An Episode uses the Show author and cover unless you override them. Substitute your IDs below. These commands change the title and author together, then upload a cover. Changes to a published Episode can reach listeners immediately. Use a square RGB PNG or JPEG, 1400–3000 pixels wide, without transparency. Upload again to replace the image.

```sh
podaerie episode info s-abcdefgh e-abcdefgh --json
podaerie episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
podaerie episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

Use `episode update` with `--clear-author` or `--clear-artwork` to inherit the corresponding Show value again. If an edit conflicts, save your local work, pull and compare changes before retrying. See [operations](operations.md#episode-credits-and-images) for guarded updates.

## Customize AGENTS.md

`podaerie init` and new deployments with `podaerie setup` create `AGENTS.md` beside `.podaerie/` if absent. Existing `AGENTS.md` files are never rewritten automatically. For an existing workspace, copy the example below into `AGENTS.md` or merge the `production/<show-id>/GUIDE.md` and `podaerie-editorial` pointers into your instructions without reinitializing. You can also keep per-Show editorial preferences in `production/<show-id>/GUIDE.md` (with optional linked files such as `glossary.md` when needed). If your agent ignores `AGENTS.md`, name the relevant skill in your request. Installing skills is optional.

```markdown
# PodAerie administrator workspace

Install the CLI with `npm install -g @podaerie/cli`. When upgrading from the legacy package, first run `npm uninstall -g podaerie`.
Run `podaerie --help` here. In a configured workspace, use `podaerie show list` to inspect Shows without changing them.
Use the CLI for changes. Do not edit `.podaerie/` internals.

- Check `production/<show-id>/GUIDE.md` before editorial work when present; use `podaerie-editorial` to create or update it.
- Keep per-Episode drafts and optional transcripts under `production/<show-id>/episodes/<episode-key>/`; use `podaerie-produce` for BYO or consented local transcription and Episode drafting.
- Preview changes with `--dry-run` where supported.
- Obtain explicit administrator approval before publishing, scheduling or deleting content.
- Keep credentials out of chat, logs and version control.

## Optional skills

The administrator can install skills separately with `npx skills add simosako/podaerie`.

- `podaerie-setup` for Cloudflare deployment and Worker updates
- `podaerie-onboarding` for the first Show and Episode
- `podaerie-migrate` for RSS import and host transfer
- `podaerie` for routine operations, schedules and recovery
- `podaerie-editorial` for Show editorial guidance (`production/<show-id>/GUIDE.md`)
- `podaerie-produce` for Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`)
```

## Workspace .gitignore (private Git backup)

`podaerie init` and new deployments with `podaerie setup` also create `.gitignore` beside `.podaerie/` and `AGENTS.md` if absent. Existing `.gitignore` files are never rewritten automatically. Use a **private** Git repository when tracking your workspace: `.podaerie/config.toml` and `.podaerie/installation.json` contain non-secret Cloudflare account/URL identifiers, and `production/` may hold unpublished drafts or transcripts.

On a second computer, clone your private repository, configure credentials (`podaerie auth set`, `~/.config/podaerie/credentials.toml`, or `PODAERIE_*` env vars), verify with `podaerie doctor`, and run `podaerie pull` to initialize the machine-local `.podaerie/state.json` baseline. See [Git backup and second-machine setup](operations.md#git-backup-and-second-machine-setup) for details.

For an existing workspace, copy the template below into `.gitignore`:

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

## Next steps

- Add another Episode with `podaerie episode create` (or `podaerie episode new <show-id>`).
- Record confirmed Show tone, naming, title, show-notes, and cadence conventions in `production/<show-id>/GUIDE.md` with the [editorial skill](../skills/podaerie-editorial/SKILL.md).
- Keep per-Episode BYO or optional local transcripts (`@podaerie/transcribe`) and editorial drafts under `production/<show-id>/episodes/<episode-key>/` using the [production skill](../skills/podaerie-produce/SKILL.md). The generated `.gitignore` excludes large local media files and machine-local `.podaerie/` state while keeping `GUIDE.md`, `draft.md`, and transcripts trackable in a private repository (add `production/**/transcript.*` or `production/` to `.gitignore` if you prefer to exclude them).
- On another computer, `git clone` your private repository, set up credentials, run `podaerie doctor`, and run `podaerie pull` before editing metadata.
- See the [operations guide](operations.md) for editing, replacing audio, withdrawing Episodes, recovery, and backups.
- [Compare delivery domains](delivery-domains.md) before submitting your feed to directories.
