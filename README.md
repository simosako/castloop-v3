# PodAerie

[日本語](README_ja.md)

**Host your podcast in your own Cloudflare account.** PodAerie creates a public RSS feed that listeners can add to a podcast app. One administrator manages the podcast (a *Show*) and its individual *Episodes* from a terminal. You can publish now or schedule a release and turn off your computer.

Edit titles, descriptions and other details with the CLI (`podaerie`, or shorthand `podae`) or in local text files (TOML). PodAerie saves accepted metadata in SQLite on a Cloudflare Durable Object for each Show. It keeps the original audio and images in private R2 storage and serves published copies separately. Start with a `workers.dev` address. A custom domain is optional. [Compare delivery options](docs/delivery-domains.md) before sharing your feed.

## What PodAerie provides

- A self-hosted setup deployed to your Cloudflare account via `podaerie setup`.
- A cross-platform Node.js CLI (`podaerie` / `podae`) installed from npm.
- Optional Episode credits and cover images that default to the Show settings.
- MP3, AAC in M4A and ADTS AAC delivery without transcoding.
- [Import an existing podcast or forward your feed to another host](docs/migration-and-restore.md).
- Automatic RSS feed generation and scheduled Episode publication.
- Private R2 source storage, separate from public delivery.
- No PodAerie-hosted account or application server.

PodAerie (renamed from Castloop / `castloop-v3` in v0.7.0) is an early-stage project. It has been exercised in a Cloudflare Free-plan test account, including listening to a published feed in a podcast app. Some deployment, permissions, and recovery paths still need broader verification. See [verification notes](docs/verification.md) before relying on it for an existing show.

## Quick install

Requires [Node.js](https://nodejs.org/) `>=22.23.0` (Node 22 LTS or Node 24 LTS) and a Cloudflare account with Workers and R2 enabled:

**Upgrading from v0.8.0?** Run `npm uninstall -g podaerie` once, then `npm install -g @podaerie/cli`. Your workspace and credentials carry over. No Worker update is required.

```sh
npm install -g cf @podaerie/cli
cf auth login
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace --dry-run
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace
```

Both `podaerie` and the shorter alias `podae` invoke the same CLI. To update later:

```sh
npm install -g @podaerie/cli@latest
podaerie --version
```

## Get started

| What do you want to do? | Start here |
| --- | --- |
| Set up hosting | Install `cf` and `@podaerie/cli` via npm and run `podaerie setup` following the [installation guide](docs/installation.md) (or use the [setup skill](skills/podaerie-setup/SKILL.md)). Usage beyond Cloudflare free allowances may incur charges. |
| Start a new podcast | [Publish your first Show and Episode](docs/getting-started.md) (or use the [onboarding skill](skills/podaerie-onboarding/SKILL.md)), then listen in your app. |
| Bring an existing podcast | [Import the RSS feed](docs/migration-and-restore.md#prepare-a-podcast-from-another-host) (or use the [migration skill](skills/podaerie-migrate/SKILL.md)) to preserve Episode IDs. Keep the old host active until you verify the new feed. |
| Manage an existing installation | [Check publication, edit or withdraw an Episode](docs/operations.md) (or use the [operations skill](skills/podaerie/SKILL.md)). |
| Record editorial preferences | Store confirmed Show conventions in `production/<show-id>/GUIDE.md` using the [editorial skill](skills/podaerie-editorial/SKILL.md). |
| Draft Episodes and optional transcripts | Reuse BYO transcripts or optionally run local `@podaerie/transcribe` under `production/<show-id>/episodes/<episode-key>/` using the [production skill](skills/podaerie-produce/SKILL.md). |

[日本語のインストール手順](docs/installation_ja.md) · [最初の番組とエピソードを公開する](docs/getting-started_ja.md)

## Manage a release

From your workspace, [upload audio](docs/getting-started.md) for a draft. Replace each placeholder with your ID and remove the angle brackets. Choose a future time in the Episode’s time zone.

```sh
podaerie doctor
podaerie status
podaerie status --local
podaerie show list
podaerie episode list <show-id> --status scheduled --sort oldest
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

Choose the inspection command that matches your question:

- `podaerie doctor [--json]` — Verify local configuration, active profile credentials, management API compatibility, and read-only management bucket listing (`ListObjectsV2`) without requiring any Show or `cf`.
- `podaerie status [--show <show-id>] [--local] [--json]` — Summarize recorded Episode counts, Show restrictions, local TOML changes, pending operation IDs, and the earliest upcoming release in ISO 8601 UTC (for example `2030-01-03T10:00:00.000Z (UTC)`).
- `podaerie check --show <show-id> --delivery [--json]` — Validate metadata and probe the live public feed and one sampled audio range (recorded publication status does not verify live delivery).
- `podaerie check --delivery --episode <episode-id> [--show <show-id>] [--json]` — Verify one specific Episode’s live RSS item (by authoritative GUID and advertised enclosure URL), audio `HEAD`, and `bytes=0-0` range response (`--show` may be omitted in a single-Show workspace; the range probe does not establish full audio playback).

Check the UTC time in the preview. Remove `--dry-run` to save.

## AI agent skills

`podaerie init` and new deployments with `podaerie setup` create `AGENTS.md` in the workspace root and preserve existing instructions. See [how to customize the guide](docs/getting-started.md#customize-agentsmd). Skills are optional and installed separately.

From your project directory, install skills for Claude Code, Codex, Gemini CLI, Cursor, or another compatible agent without cloning PodAerie.

```sh
npx skills add simosako/podaerie
```

Append `-g` to install across projects or `--skill podaerie-setup` to install only the setup skill.

- [`podaerie-setup`](skills/podaerie-setup/SKILL.md) — Deploy or update Workers
- [`podaerie-onboarding`](skills/podaerie-onboarding/SKILL.md) — Create a Show and publish its first Episode
- [`podaerie-migrate`](skills/podaerie-migrate/SKILL.md) — Import an RSS feed and transfer hosting
- [`podaerie`](skills/podaerie/SKILL.md) — Manage Episodes, schedules, and recovery
- [`podaerie-editorial`](skills/podaerie-editorial/SKILL.md) — Create, consult, and revise Show editorial guidance (`production/<show-id>/GUIDE.md`)
- [`podaerie-produce`](skills/podaerie-produce/SKILL.md) — Manage Episode production drafts, BYO transcript reuse, and optional consented local transcription (`production/<show-id>/episodes/<episode-key>/`)

## Optional local transcription (`@podaerie/transcribe`)

PodAerie core (`@podaerie/cli`) includes no native transcription binaries or model weights. If you want CPU-only local transcription and speaker diarization to draft Episode titles, summaries, show notes, and chapters (full verbatim transcript publishing is out of scope for v0.9.0), install or invoke the separate optional package with `ffmpeg`, `tar` and `bzip2` available on your system:

```sh
npx @podaerie/transcribe --help
npm install -g @podaerie/transcribe
podaerie-transcribe episode.mp3 --out-dir production/<show-id>/episodes/<episode-key> --speakers 2 --language ja
```

First-time model downloads require explicit confirmation (interactive prompt or `--accept-download`) and cache verified archives outside your workspace (`~/.cache/podaerie/transcribe/models/` or `PODAERIE_TRANSCRIBE_CACHE_DIR`). See [`@podaerie/transcribe`](packages/transcribe/README.md) and [third-party model notices](packages/transcribe/THIRD_PARTY_NOTICES.md). If you already have an external transcript, place it directly in `production/<show-id>/episodes/<episode-key>/` and use `podaerie-produce` without installing `@podaerie/transcribe`.

Update skills with `npx skills update` and the CLI with `npm install -g @podaerie/cli@latest`.

## Documentation

- [Installation](docs/installation.md) — npm installation, Cloudflare setup, custom domains, and multi-machine usage.
- [Getting started](docs/getting-started.md) — create and publish your first Show and Episode.
- [Deployment and permissions](docs/deployment.md) — architecture, credentials, permissions, and optional services.
- [Operations](docs/operations.md) — updates, withdrawals, troubleshooting, recovery, and backups.
- [Migration and restore](docs/migration-and-restore.md) — switch hosts, change the delivery domain or recover a Show.
- [Verification notes](docs/verification.md) — what has been tested and known limitations.
- [Designs](docs/designs/castloop-mvp.md) — original architecture and links to later specifications.

## Releases

[Release notes](docs/release-notes.md)

PodAerie is distributed via npm (`@podaerie/cli`) and documented on [GitHub Releases](https://github.com/simosako/podaerie/releases). The project is under active development; review the documentation and verification notes before deploying.

## License

PodAerie is licensed under the [MIT License](LICENSE).

## Development

Install Node.js `>=22.23.0` (tested on Node 22 and Node 24), then run the local checks:

```sh
npm ci
npm run build:cli
node --test scripts/publish-packages.test.mjs
npm run test:domain
npm run test:cli
npm run test:transcribe
npm run test:setup
npm run test:workers
npm run typecheck
npm run verify:bundles
```

Pushing a `v*` tag runs verification and an isolated `npm pack` smoke test, publishes `@podaerie/cli` and `@podaerie/transcribe` to npm with provenance, and creates a GitHub Release.
