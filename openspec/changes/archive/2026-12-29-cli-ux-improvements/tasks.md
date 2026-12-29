# Tasks

## 1. Per-Profile Credentials, Delivery Base & Ready-to-Subscribe Feed URLs

- [x] 1.1 Extend `packages/cli/src/config.ts` to support optional `delivery_base` (origin validation) and `profile` (`^[a-z0-9][a-z0-9._-]{0,63}$`) in `.castloop/config.toml`, `[profiles.<name>]` storage in `credentials.toml` alongside top-level legacy keys, strict profile isolation in `readSecrets`, profile-aware `setSecret`, non-secret `listSecretProfiles`, and `resolveDeliveryBase` / `feedUrlFor`; add unit tests in `packages/cli/test/config.test.ts`.
- [x] 1.2 Wire profile resolution (`config.profile` / `CASTLOOP_PROFILE`) into all CLI commands that call `readSecrets`, add `--profile <name>` to `castloop auth set`, and add `castloop auth list [--json]` in `packages/cli/src/main.ts`.
- [x] 1.3 Display ready-to-subscribe `feed_url` (`<delivery_base>/<show-id>/feed.xml`) in human and `--json` outputs across `check` (`packages/cli/src/operations.ts`), `delivery migrate`/`rollback` (`packages/cli/src/operations.ts`), `show info`/`show publish` (`packages/cli/src/management.ts`), and `show list` (`packages/cli/src/main.ts`).

## 2. Single-Show Omission & Media Conversion Hints

- [x] 2.1 Implement `resolveWorkspaceShows` and `resolveShowId` in `packages/cli/src/workspace.ts` and update Show, Episode, recovery, redirect, and delivery command registrations in `packages/cli/src/main.ts`, `packages/cli/src/management.ts`, and `packages/cli/src/redirect.ts` so `<show>` can be omitted when the local workspace contains exactly one Show; add unit tests in `packages/cli/test/workspace.test.ts` and `packages/cli/test/commands.test.ts`.
- [x] 2.2 Enrich audio and cover validation errors in `packages/cli/src/media.ts` with shell-quoted, copy-pasteable `ffmpeg` / `magick` conversion hints tailored to each defect, add `displayPath` support, pass `.original` paths from `packages/cli/src/import.ts`, and add unit tests in `packages/cli/test/media.test.ts`.

## 3. Guided `show create` and `episode create` Workflows

- [x] 3.1 Create `packages/cli/src/create.ts` implementing `castloop show create` and `castloop episode create [show]` with both non-interactive flags (`--json`) and interactive TTY prompts, upfront local media + readiness validation, absorption of expected intermediate exit-code-2 readiness states (`show_cover_missing`, `episode_audio_missing`, missing `published_at` on unpublished drafts), receipt-safe metadata/media upload, `publish = false` invariant, and feed URL / next-step reporting; register in `packages/cli/src/main.ts`.
- [x] 3.2 Add unit and command tests in `packages/cli/test/create.test.ts` and `packages/cli/test/commands.test.ts` covering one-shot `show create`, one-shot `episode create` (with and without optional cover, with single-Show omission), fail-fast local validation errors with media hints, interactive prompt flows, and mid-flow error recovery.

## 4. Workspace-Integrated RSS Import & `castloop import verify`

- [x] 4.1 Update `packages/cli/src/import.ts`, `packages/cli/src/import-upload.ts`, and `packages/cli/src/metadata.ts` to support running `castloop import` directly inside an existing configured workspace (non-colliding Show ID allocation, push guard blocking/skipping unuploaded imported Shows) and linking an offline import directory via `--workspace <path>`; add tests in `packages/cli/test/import.test.ts` and `packages/cli/test/commands.test.ts`.
- [x] 4.2 Add `readVerificationFeed` in `packages/domain/src/feed-inspection.ts` (exported from `packages/domain/src/index.ts`) and implement `packages/cli/src/import-verify.ts` + `castloop import verify [show]` in `packages/cli/src/main.ts` / `packages/cli/src/import.ts` comparing counts, GUIDs/isPermaLink, `<pubDate>` instants, enclosure MIME/sizes (including inventory cross-checks), and deterministic HTTP `206` Range probes (`HEAD` + `Range: bytes=0-0`); add domain and CLI tests in `packages/domain/test/import.test.ts` and `packages/cli/test/import.test.ts`.

## 5. Setup Script, Lifecycle Skills & Documentation

- [x] 5.1 Update `scripts/setup/workspace.ts`, `scripts/setup.ts`, and `scripts/setup/setup.test.ts` so `bun run setup` writes `delivery_base` and `profile = "<prefix>"` into `.castloop/config.toml` and stores credentials under `[profiles.<prefix>]` with per-profile overwrite protection.
- [x] 5.2 Update `skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md`, `skills/castloop-migrate/SKILL.md`, `docs/backlog.md`, `docs/getting-started.md`, `docs/operations.md`, and `docs/migration-and-restore.md` to document Phase 2 capabilities and mark Phase 2 complete in the backlog while keeping all confirmation gates and secret-hygiene rules intact.

## 6. Verification & OpenSpec Archiving

- [x] 6.1 Run full test suites and checks (`bun run typecheck`, `bun run test:domain`, `bun run test:setup`, `bun run test:cli`, `bun run test:workers`, `bun run verify:bundles`) and ensure zero failures or regressions.
- [x] 6.2 Validate and archive the OpenSpec change (`openspec validate cli-ux-improvements` and `openspec archive cli-ux-improvements --yes`) once all tasks and verification checks pass.
