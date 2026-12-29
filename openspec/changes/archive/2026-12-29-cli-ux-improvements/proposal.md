# Proposal

## Why

Phase 1 automated initial Cloudflare deployment and added lifecycle agent skills, leaving day-to-day CLI friction as the primary obstacle for single-administrator podcast workflows: administrators still assemble feed URLs by hand, overwrite global credentials when managing multiple environments, repeat the same `<show>` ID in single-show workspaces, navigate multi-step `new` -> edit -> `push` (exit 2) -> `upload` creation sequences, juggle separate directories and manual RSS comparisons during migrations, and diagnose media validation errors without actionable conversion commands. Improving the standalone CLI UX—without changing the Worker HTTP protocol or storage schema—makes onboarding, migration, and routine publishing dramatically simpler for both humans and AI agents.

## What Changes

- **Ready-to-subscribe feed URLs & `delivery_base` config**:
  - Add optional `delivery_base` to `.castloop/config.toml` (HTTPS or local HTTP origin), with fallback resolution from `.castloop/installation.json` and authoritative per-Show resolution from server responses (`check`, `delivery migrate`/`rollback`).
  - Display ready-to-subscribe `<delivery_base>/<show-id>/feed.xml` URLs in human and `--json` outputs across `check`, `show info`, `show publish`, `show create`, `show list`, and `delivery migrate`/`rollback`.
- **Per-installation / per-profile credential storage**:
  - Support `[profiles.<name>]` tables in `~/.config/castloop/credentials.toml` alongside backward-compatible top-level legacy keys, selected via `--profile`, `CASTLOOP_PROFILE`, or `.castloop/config.toml` `profile` (with `CASTLOOP_*` environment variables always taking highest precedence and strict isolation when a profile is active).
  - Add `--profile <name>` to `castloop auth set` and add non-secret `castloop auth list` to inspect configured profiles/keys without ever printing secret values.
  - Update `bun run setup` (`scripts/setup/workspace.ts`) to persist `delivery_base` and `profile = "<prefix>"` in `.castloop/config.toml` and store credentials under `[profiles.<prefix>]`, preventing test/staging setups from overwriting production credentials.
- **Single-Show `<show>` omission**:
  - Automatically resolve `<show>` when omitted on Show, Episode, recovery, redirect, and delivery commands if the local workspace contains exactly one Show; fail with an explicit usage error when zero or multiple Shows exist.
- **Interactive and one-shot `show create` and `episode create` workflows**:
  - Add `castloop show create` and `castloop episode create [show]` supporting both interactive TTY prompts and non-interactive flags + `--json`.
  - Inspect cover/audio media and validate metadata locally before mutating local or remote state, absorb expected intermediate exit-code-2 readiness diagnostics (missing cover before `cover.set`, missing audio before `audio.set`, missing `published_at` on unpublished drafts), and leave `publish = false` so publication remains an explicit separate step.
- **Workspace-integrated RSS import and `castloop import verify`**:
  - Allow `castloop import <rss-url>` to run directly inside an existing configured workspace (avoiding Show ID collisions and preventing accidental `castloop push` on an unuploaded import) or link an offline import directory to an existing configured workspace via `--workspace <path>`.
  - Add `castloop import verify [show]` to compare old vs. new RSS feeds—verifying episode counts, exact `<guid>` and `isPermaLink` preservation, `<pubDate>` instants, enclosure MIME types and byte lengths, and HTTP `206` Range probes on sampled audio enclosures—in human and `--json` formats.
- **Copy-pasteable `ffmpeg` / `magick` media conversion hints**:
  - Enrich audio and cover validation `UsageError` messages in `packages/cli/src/media.ts` with shell-safe, copy-pasteable `ffmpeg` / `magick` commands tailored to the specific failure (codec/container, video track, truncation/corruption, >1 GiB, dimensions/aspect, PNG alpha/transparency, JPEG non-RGB colorspace, >20 MiB), referencing saved `.original` paths during RSS imports.
- **Lifecycle skills and documentation updates**:
  - Update `skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md`, `skills/castloop-migrate/SKILL.md`, `docs/backlog.md`, and administrator guides to reflect the Phase 2 CLI improvements while preserving all confirmation gates and secret-hygiene rules.

## Capabilities

### New Capabilities
- `cli-workspace-and-profiles`: Per-profile credential isolation in `credentials.toml`, workspace `delivery_base` resolution with ready-to-subscribe feed URL display, and single-Show `<show>` omission.
- `cli-guided-creation`: One-shot and interactive `show create` and `episode create` workflows with upfront validation, absorption of expected intermediate exit-code-2 steps, and actionable `ffmpeg`/`magick` conversion hints on media validation failures.
- `cli-import-workflow`: Running RSS import inside or linked to an existing configured workspace with accidental-push protection, plus `castloop import verify` for automated old-vs-new RSS feed and HTTP 206 Range parity checks.

### Modified Capabilities
- `installation-setup`: Persist `delivery_base` and `profile` (`<prefix>`) in `.castloop/config.toml` and write installation credentials into `[profiles.<prefix>]` in `credentials.toml` rather than colliding on top-level credentials.
- `agent-skills`: Update onboarding, migration, and setup lifecycle skills to use Phase 2 CLI workflows (`show create`, `episode create`, single-Show omission, workspace-integrated import, `import verify`, and per-profile credentials) without weakening confirmation gates or secret hygiene.

## Impact

- **Protocol & Workers**: Zero changes to protocol 4, storage schema 4, or Cloudflare Workers (`packages/worker`, `packages/delivery`).
- **Domain package**: Add pure RSS verification feed parser helper in `packages/domain/src/feed-inspection.ts` (exported from `@castloop/domain`) to expose enclosure length/type, raw `pubDate` instants, and GUID/permalink details without duplicating XML parsing.
- **CLI package (`packages/cli`)**:
  - `src/config.ts`: `delivery_base`, `profile`, multi-profile `credentials.toml` read/write/list, `resolveDeliveryBase`.
  - `src/workspace.ts`: single-Show workspace resolution (`resolveShowId`).
  - `src/media.ts`: tailored shell-safe `ffmpeg` / `magick` hints and `displayPath` support.
  - `src/create.ts` (new): interactive and one-shot `show create` and `episode create`.
  - `src/import.ts`, `src/import-upload.ts`, `src/metadata.ts`: in-workspace import, `--workspace` linking, push guard for active imports.
  - `src/import-verify.ts` (new): `castloop import verify` feed parity and HTTP 206 Range verification.
  - `src/main.ts`, `src/management.ts`, `src/operations.ts`, `src/redirect.ts`, `src/restore.ts`, `src/cleanup.ts`: wire profile selection, feed URL display, optional `<show>`, `auth list`, `show create`, `episode create`, and `import verify`.
  - Unit and integration tests under `packages/cli/test/` and `packages/domain/test/`.
- **Setup & Docs**:
  - `scripts/setup/workspace.ts`, `scripts/setup.ts`, `scripts/setup/setup.test.ts`.
  - `skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md`, `skills/castloop-migrate/SKILL.md`, `docs/backlog.md`, `docs/getting-started.md`, `docs/operations.md`, `docs/migration-and-restore.md`.
