# PodAerie v0.9.2

Patch release for PodAerie `v0.9.x`. Protocol 4, SQLite schema 4, and editable TOML `schema_version = 1` remain unchanged. Update the CLI with `npm install -g @podaerie/cli@latest` and verify that `podaerie --version` prints `0.9.2` (and optionally `npm install -g @podaerie/transcribe@latest`). Existing v0.9.1 deployments remain fully compatible; run `podaerie upgrade` (with `cf` installed) when you want to deploy versioned Workers that expose `PodAerie-Worker-Version`.

## What's new

- **Backward-compatible Worker version visibility.** Prebuilt Worker bundles now embed the release version and emit `PodAerie-Worker-Version` on `GET /v1/capabilities` without modifying the `{"protocol_version":4}` JSON body, keeping strict v0.9.x clients compatible. `podaerie setup` (create and `--update`) also records non-secret `deployed_version` and `deployed_at` metadata in `.podaerie/installation.json`.
- **CLI-to-Worker drift warnings in `podaerie doctor`.** `podaerie doctor` now inspects `PodAerie-Worker-Version` during its existing capabilities check (zero extra requests, no npm lookups) and reports non-fatal `warning` findings (`worker_version_outdated`, `worker_version_unknown`, `cli_version_outdated`) with actionable next steps while preserving `exit_code: 0` for protocol-compatible environments.
- **Upgrade inspection and confirmation-gated Worker updates (`podaerie upgrade`).** Adds read-only `podaerie upgrade --check` (no `cf` required, `--json` and `--skip-npm-check` supported) to compare local CLI, npm latest, deployed vs. bundled Workers, and optional local `cf` / `podaerie-transcribe` tools and print ordered manual commands (`npm install -g ...`, `podaerie upgrade`, `npx skills update`). Running `podaerie upgrade` guards against pending receipts, interrupted local recovery, stale local CLI releases, downgrades, and missing `cf`, previews changes with `--dry-run`, asks for explicit confirmation (`--yes` required in JSON mode), and delegates in-place Worker redeployment to `podaerie setup --update` without ever self-modifying global npm packages or skills.
- **Updated lifecycle skills and maintenance tooling.** Updates `podaerie-setup`, `podaerie`, and English/Japanese guides (`docs/installation.md`, `docs/installation_ja.md`, `docs/operations.md`) for the upgrade workflow, and adds Dependabot, weekly CI/audit maintenance, repository hygiene checks (`npm run check:repo`), and lockstep version bumping (`npm run version:bump`).

# PodAerie v0.9.1

Patch release for PodAerie `v0.9.x`. Update with `npm install -g @podaerie/cli@latest` and verify that `podaerie --version` prints `0.9.1` (and optionally `npm install -g @podaerie/transcribe@latest`). Existing v0.9.0 deployments need no Worker update or data migration.

## What's new

- **Workspace `.gitignore` generation.** `podaerie init` and new deployments with `podaerie setup` create `.gitignore` alongside `.podaerie/` and `AGENTS.md` if absent, preserving existing files and symbolic links. The default template targets private Git repository backup: it excludes machine-local `.podaerie/` state (`state.json`, `pending/`, `abandoned/`, `reidentify.json`, `import/`), accidentally placed credentials, `.bak`/`.tmp` files, transcription temporary directories, large media binaries, and ONNX caches while keeping portable configuration, Show/Episode TOML files, `GUIDE.md`, `draft.md`, and transcripts trackable.
- **Fresh-clone baseline hydration and safety.** On a second computer cloned from Git (with `.podaerie/config.toml` present and `.podaerie/state.json` absent), `podaerie pull` now initializes `.podaerie/state.json` atomically (including empty installations with zero remote Shows), keeps matching local TOML files without `.bak` noise, backs up divergent local TOML files to `.bak` first, and continues failing on corrupt `state.json`. Baseline-dependent write commands (`push`, `show new`, `episode new`, and direct Show/Episode mutations) fail before mutating with guidance to run `podaerie pull` first, while `podaerie status` stays read-only with clearer guidance.
- **Second-machine Git workflow guidance.** Documents the private Git backup and multi-machine setup workflow (`git clone` -> credentials -> `podaerie doctor` -> `podaerie pull`) and synchronized `.gitignore` template in [operations.md](operations.md#git-backup-and-second-machine-setup), [getting-started.md](getting-started.md#workspace-gitignore-private-git-backup), [getting-started_ja.md](getting-started_ja.md), and `podaerie-produce`.

# PodAerie v0.9.0

**The CLI is now `@podaerie/cli`.** If you installed the old package globally, run `npm uninstall -g podaerie` first. Install with `npm install -g @podaerie/cli` and check that `podaerie --version` prints `0.9.0`. Existing v0.8.0 deployments need no Worker update or data migration. Publishing still works without an AI agent or transcription tools.

## What's new

- **Show editorial guidance.** Use `podaerie-editorial` to turn confirmed preferences about tone, format and scheduling into a reusable `production/<show-id>/GUIDE.md`. Editing the guide leaves scheduled Episodes unchanged.
- **Episode drafts.** Put an existing transcript in `production/<show-id>/episodes/<episode-key>/` and ask `podaerie-produce` to draft titles, a summary, show notes and chapter suggestions in `draft.md`. You can start before an Episode has an ID. Drafting does not publish the Episode or the transcript.
- **Optional local transcription.** Install `ffmpeg`, `tar` and `bzip2`, then run `npx @podaerie/transcribe --help`. The [standalone CLI](../packages/transcribe/README.md) runs SenseVoice on the CPU and supports speaker diarization. Model downloads require confirmation. The main CLI installs no speech models or native transcription runtime.

## Using the new skills

Run `npx skills add simosako/podaerie` and select [the two new skills](installation.md#ai-agent-skills). New workspaces include both in `AGENTS.md`. Existing instructions are preserved, so you can add the guide and draft paths to your own instructions when ready.

# PodAerie v0.8.0

Update with `npm install -g podaerie@latest` and verify that `podaerie --version` prints `0.8.0`. Existing v0.7.2 deployments need no Worker update or data migration.

## What's new

- **Workspace status.** Run `podaerie status` to see Episode counts, upcoming and overdue releases, Show restrictions and unsent local edits. Use `--show <show-id>` to focus on one Show.
- **Interrupted operations.** Run `podaerie status --local` offline to find pending operation IDs. [Recover an interrupted request](operations.md#when-a-request-is-interrupted) without guessing whether it succeeded.
- **Environment diagnostics.** Run `podaerie doctor` to check the active profile, management API access, Worker compatibility and R2 listing access without a Show or `cf`. The read-only check cannot confirm write access.
- **Troubleshooting guidance.** [Diagnostics](operations.md#diagnostics) include finding codes, affected targets and suggested next steps in text and `--json` output.
- **Episode delivery checks.** Run `podaerie check --delivery --episode <episode-id> --show <show-id>` to match the public RSS item and enclosure, then check audio headers and a one-byte range request. This checks reachability, not full playback.
- **Workspace instructions.** `podaerie init` and new deployments with `podaerie setup` create a [customizable AGENTS.md](getting-started.md#customize-agentsmd) and preserve existing instructions.

# PodAerie v0.7.2

Patch release for PodAerie `v0.7.x`. Protocol 4, SQLite schema 4, and editable TOML `schema_version = 1` are unchanged; update the CLI with `npm install -g podaerie@latest`.

## What's new

- **Broader runtime dependency compatibility.** Relaxes runtime dependency semver lower bounds (`@aws-sdk/client-s3`, `@aws-sdk/lib-storage`, `commander`, `music-metadata`, `image-size`, `fast-xml-parser`, `parse5`, `smol-toml`, `zod`) to mature compatible releases so `npm install -g podaerie` succeeds in environments using release-age cooldowns (`min-release-age`) or lagging registry mirrors.
- **Self-contained agent skills and `npx skills` distribution.** Removes repository-relative links from `skills/podaerie*`, bundles `references/apple-categories.json` inside `podaerie-onboarding` and `podaerie-migrate`, adds automated skill-packaging tests, and documents one-command cross-agent installation via `npx skills add simosako/podaerie`.

# PodAerie v0.7.0

Follow the [installation guide](installation.md) (`npm install -g cf podaerie`, `cf auth login`, `podaerie setup`) to set up hosting in your Cloudflare account. PodAerie v0.7.0 keeps protocol 4, SQLite schema 4, and editable TOML `schema_version = 1`.

## What's new

- **Rebranded from Castloop to PodAerie.** The project, GitHub repository (`simosako/castloop-v3` -> `simosako/podaerie`), npm package (`podaerie`), CLI commands (`podaerie` and shorthand alias `podae`), internal identifiers (`PodAerie-Protocol`, `.podaerie/`, `~/.config/podaerie/credentials.toml`, `PODAERIE_*` environment variables and copier secrets, `podaerie_cache_*` / `podaerie_*` Cloudflare rules, RSS `<generator>PodAerie</generator>`), and lifecycle agent skills (`skills/podaerie*`) have been unified under **PodAerie**.
- **Node.js sole runtime and npm distribution.** Retires Bun and OS-specific standalone binaries (`SHA256SUMS`). Install and update across all platforms with Node.js `>=22.23.0` and `npm install -g cf podaerie` (day-to-day CLI operations on another computer require only `npm install -g podaerie`, with `cf` excluded from package dependencies).
- **Integrated `podaerie setup` with pre-bundled Workers.** Ships pre-bundled ESM artifacts for `placeholder`, `copier`, `management`, and `delivery` Workers inside the npm package and deploys them via `cf deploy --prebuilt --no-provision` from any working directory—no `git clone`, `bun`, `wrangler`, `python3`, or `curl` required.
- **Provenance-backed npm releases.** Replaces the multi-OS Bun release workflow with Node.js verification, isolated `npm pack` smoke testing, and npm Trusted Publishing with provenance.

## Breaking changes from Castloop v0.6.0

- **Internal identifiers renamed to PodAerie:** `Castloop-Protocol` -> `PodAerie-Protocol`, `.castloop/` -> `.podaerie/`, `~/.config/castloop/credentials.toml` -> `~/.config/podaerie/credentials.toml`, `CASTLOOP_*` -> `PODAERIE_*`, `castloop_cache_<prefix>` -> `podaerie_cache_<prefix>`, `castloop_<show>` -> `podaerie_<show>`. Because PodAerie v0.7.0 targets fresh installations, no automated v0.6.0 Castloop -> v0.7.0 PodAerie migration path is provided.
- **Distribution format:** OS-specific standalone Bun binaries and `SHA256SUMS` are retired in favor of `npm install -g podaerie`.

---

**Historical releases (published under the former name Castloop).** The instructions below apply only to the versions named. Use the [v0.7.0 instructions](#podaerie-v070) for current installations.

# Castloop v0.6.0

Follow the [installation guide](installation.md) (or run `bun run setup`) to set up hosting in your Cloudflare account. Castloop v0.6.0 keeps protocol 4, SQLite schema 4, and editable TOML `schema_version = 1`, so existing `v0.5.0` installations remain compatible without recreating resources.

Use the v0.6.0 source tag for the management, delivery and copier Workers. Verify the standalone CLI against `SHA256SUMS` and check that `castloop --version` prints `0.6.0`.

See the [2026-12-30 verification notes](verification.md#setup-automation-cli-ux-and-custom-domain-verification-on-2026-12-30) and [v0.5.0 operational assessment](verification.md#v050-operational-verification-on-2026-12-27) for tested workflows, cache delays and remaining limits.

## What's new

- **One-command Cloudflare setup and updates (`bun run setup`).** Automatically detects your Cloudflare account, validates resource prefixes and collisions, provisions private R2 buckets (`r2.dev` verified disabled + 7-day incomplete-multipart lifecycle rule), mints least-privilege R2 S3 tokens (with `--manual-r2-keys` fallback), deploys `placeholder -> copier -> management -> delivery`, verifies `401`/`200` management authentication, initializes `.castloop/` and per-profile `credentials.toml` (`0600`), and supports `--dry-run` and in-place `--update`.
- **Automated custom delivery domain provisioning (`--custom-domain <host>`).** Extends `bun run setup` (create, `--update`, and `--dry-run`) with hostname normalization and active Zone resolution, `DNS:Read` collision preflight, R2 Custom Domain attachment (`--min-tls 1.2`), non-destructive single-rule Cache Rule management (`castloop_cache_<prefix>`, preserving unrelated rules), automatic zone-scoped `Cache Purge` `ZONE_PURGE_TOKEN` provisioning/preservation, domain-change guard, and guided `castloop delivery migrate` handoff.
- **CLI UX improvements.** Adds guided `castloop show create` and `castloop episode create` commands, per-installation `[profiles.<name>]` credential isolation with `castloop auth list`, single-Show `<show>` omission across Show/Episode/delivery/recovery commands, ready-to-subscribe `Feed URL` / `feed_url` output, direct in-workspace or `--workspace` RSS imports, `castloop import verify` (feed parity and HTTP `206` Range probes), and copy-pasteable `ffmpeg` / `magick` media conversion hints.
- **Lifecycle AI agent skills.** Adds standalone skills for setup, new-podcast onboarding, and RSS migration alongside day-2 operations (renamed under `skills/podaerie*` in v0.7.0).

## Upgrade from v0.5.0

Protocol 4 and SQLite schema 4 are unchanged. Existing `v0.5.0` installations do not require a fresh install:

1. Switch to the `v0.6.0` CLI (verify `SHA256SUMS` and check `castloop --version` prints `0.6.0`).
2. Optionally pull the `v0.6.0` source tag and run `bun run setup --update --workspace <dir> --dry-run` followed by `bun run setup --update --workspace <dir>` (or add `--custom-domain <host>` to automate custom-domain provisioning).

# Castloop v0.5.0

Follow the [installation guide](installation.md) to set up hosting in your Cloudflare account. The editable TOML format uses `schema_version = 1`.

Use the v0.5.0 source tag for the management, delivery and copier Workers. Verify the standalone CLI against `SHA256SUMS` and check that `castloop --version` prints `0.5.0`.

See the [operational verification and release assessment](verification.md#v050-operational-verification-on-2026-12-27) for tested workflows, cache delays and remaining limits.

## What's new

- **Episode credits and artwork.** Set an Episode author with `episode update --author` or upload a cover with `episode upload-cover`. Each omitted value inherits its Show default. RSS includes explicit credits as `dc:creator` and custom images as `itunes:image`. See [examples](operations.md#episode-credits-and-images).
- **RSS import.** Castloop preserves individual credits and distinct covers. Episodes that share the Show image need no extra copy. Start older imports again in a new directory because inventory version 2 tracks Episode covers. See the [migration guide](migration-and-restore.md).
- **Import diagnostics.** Review individual errors and grouped warnings and notices before uploading. Use `--verbose` for individual messages or `--json` for structured issues and counts.

# Castloop v0.4.0

Castloop can now [move a podcast between hosts](migration-and-restore.md) and serve AAC audio alongside existing MP3 episodes.

## What's new

- **Import from RSS.** Run `castloop import <rss-url> --timezone <zone>` in a fresh directory. Review the generated TOML and media with `castloop check --local`. Existing Episode GUIDs are preserved. If the source changes during import, start again in a fresh directory.
- **Publish after verification.** Configure the workspace and run `castloop import upload` to register the archive privately. Retry in the same directory after an interruption. Use `castloop show publish <show-id>` only after verification succeeds. For more than 101 media copies including artwork, confirm a full rebuild and keep the CLI connected.
- **Serve original audio.** MP3, AAC in M4A and ADTS AAC are delivered without transcoding.
- **Move to another host.** Use `castloop show redirect` to forward the feed with HTTP 301 while keeping existing media available. The Show becomes read-only. Forwarding continues until you cancel it or retire the old URLs. Custom domains require [zone permissions](deployment.md#optional-outgoing-feed-redirects).

## Upgrade from v0.3.0

**Protocol 3 requires matching CLI and Worker versions.** Each Show upgrades from database schema 2 to schema 3 on first access. Do not roll an older Worker back onto upgraded data. Keep schema 1 installations separate.

1. Pause edits and resolve pending operations. Keep the existing Show namespace, R2 buckets and workspace.
2. Use the v0.4.0 source tag to [deploy](deployment.md) the private copier, delivery Worker and management Worker in that order.
3. Switch to the v0.4.0 CLI and verify that `castloop --version` prints `0.4.0`. For a prebuilt CLI, verify the download against the release's `SHA256SUMS`.
4. Run `castloop show list` and `castloop check --show <show-id> --delivery` for each Show before resuming edits.

Existing MP3 URLs, Episode GUIDs and editable TOML schema version 1 stay unchanged. For a new installation, follow the [installation guide](installation.md). See [migration verification](verification.md#podcast-migration) for tested workloads and limitations.

# Castloop v0.3.0

**Breaking change — v0.3.0 requires a fresh installation.** Install the matching protocol 2 CLI and Workers on new Cloudflare resources with a fresh workspace. Keep v0.2.0 deployments on their original CLI and Workers. There is no in-place upgrade or import from old JSON backups. The TOML field `schema_version = 1` still describes the editable file format.

## What's new

- Each Show keeps metadata and version history in SQLite. Pull regenerates TOML, so keep separately any comments you want to preserve. Audio and artwork stay in private R2.
- Ordinary publication rebuilds RSS from SQLite. If more than 101 media copies are needed, including the cover, check the accepted changes and run `castloop recover <show-id> --rebuild`. Plan for temporary downtime.
- Use `castloop restore` and `castloop restore-resume` for per-Show point-in-time recovery. A rewind can bring back withdrawn Episodes. Archive private media separately. Castloop cannot import a downloaded SQLite file.

On Cloudflare Free, a test Show grew from 999 to 1,000 Episodes. The feed contained all 1,000 distinct GUIDs, and the new MP3 matched its source. A separate rewind and rebuild restored all 1,000 entries after a withdrawal. The test used short synthetic audio files.

## Installation

Download the standalone CLI for Linux x86-64, Windows x86-64 or macOS arm64 and verify it against `SHA256SUMS`. Use the v0.3.0 source tag for the Workers.

Read the [installation guide](installation.md), [operations guide](operations.md) and [recovery procedure](migration-and-restore.md) before switching. See [verification](verification.md) for tested workloads.
