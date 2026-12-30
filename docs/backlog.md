# PodAerie backlog

These items follow the [release criteria](../AGENTS.md#development-and-release-decisions).

Episode credits, artwork and import diagnostics are implemented in [v0.5.0](release-notes.md#castloop-v050). See the [design](designs/episode-metadata.md) for the accepted requirements.

## Deferred from v0.2.0

The IDs refer to the [CLI management review at 9a5295b](designs/reviews/cli-management/2026-12-13_DRIFT_REPORT.md#cli-managementmd--recheck-at-9a5295b).

| Priority | Finding | Impact and workaround | Revisit when |
| --- | --- | --- | --- |
| P2 | H1 | Interrupted `restore-resume` can leave imported Episodes marked published before delivery is rebuilt. Verify the actual feed and audio, then use [delivery recovery](operations.md) if needed. | Extending restore or investigating an interrupted rebuild. |
| P2 | M1 | Resuming a restored Show can label a ready disabled Episode as draft. Check its metadata and audio before editing. | Updating restore readiness checks. |
| P3 | L2 | Some withdrawal and executor failure logs lack scheduling or operation context. Correlate by Show and event time. | Improving diagnostics or investigating a failure with missing context. |

## Upcoming candidates

Priorities to evaluate next for PodAerie after [v0.7.0](release-notes.md#podaerie-v070):

- **Simplified AI agent skills distribution**: make `skills/podaerie*` self-contained without repository-relative links (such as `../../docs/...` and `../../packages/domain/src/apple-categories.json`), and support frictionless installation across AI coding tools (for example via `npx skills add simosako/podaerie` and/or complementary distribution options).
- **Cross-platform and multi-machine dogfooding**: validate fresh `npm install -g cf podaerie` + `podaerie setup` (both `workers.dev` and `--custom-domain`), second-machine day-2 operation (`npm install -g podaerie` without `cf`), and macOS/Windows CLI execution.
- **Future podcast features (unscheduled)**: consider Podcasting 2.0 extensions (chapters, transcripts, funding, person tags) or additional operational UX improvements based on real-world usage.

## Completed: Node.js migration, npm distribution and PodAerie rebrand (v0.7.0–v0.7.1)

Implemented and archived across three staged OpenSpec changes (`openspec/changes/archive/2026-12-30-node-runtime-migration/`, `openspec/changes/archive/2026-12-30-prebuilt-worker-setup-cli/`, and `openspec/changes/archive/2026-12-30-npm-distribution-and-docs/`; main specs in `openspec/specs/cli-runtime/spec.md`, `openspec/specs/installation-setup/spec.md`, `openspec/specs/cli-distribution/spec.md`, and `openspec/specs/agent-skills/spec.md`):

- **Node.js sole runtime (`>=22.23.0`)**: retired Bun and OS-specific standalone binaries (`SHA256SUMS`); unified CLI, domain, setup, and Worker tests under Node.js.
- **Integrated `podaerie setup` with pre-bundled Workers**: shipped pre-bundled ESM Worker artifacts (`placeholder`, `copier`, `management`, `delivery`) inside the npm package and deployed via `cf deploy --prebuilt --no-provision` from any working directory without `git clone`, `bun`, `wrangler`, `python3`, or `curl`.
- **Rebrand to PodAerie and npm distribution**: renamed the repository (`simosako/castloop-v3` -> `simosako/podaerie`), internal identifiers, and lifecycle skills (`skills/podaerie*`); published unscoped `podaerie` (`podaerie` / `podae` commands, keeping `cf` and `wrangler` outside package dependencies) to npm with provenance via GitHub Actions OIDC Trusted Publishing (validated in `v0.7.1`).

## Onboarding, setup and migration roadmap (Castloop v0.6.0)

Historical phased plan carried out under the former name Castloop to reduce manual user effort for initial deployment, starting a new podcast and migrating an existing feed while keeping the single-administrator, Cloudflare free-tier architecture. (Commands, paths and skill names below reflect the v0.6.0 archives; current PodAerie identifiers apply from v0.7.0 onward.)

### Phase 1: Setup automation and lifecycle agent skills (Completed)

Implemented and archived in OpenSpec (`openspec/changes/archive/2026-12-29-setup-automation-and-skills/`, main specs in `openspec/specs/installation-setup/spec.md` and `openspec/specs/agent-skills/spec.md`).

- **One-command setup & update script (`scripts/setup.ts` / `bun run setup`)**: Promote the `cf` CLI provisioning flow from `scripts/live/cloud.ts` into a user-facing setup tool that auto-detects the Cloudflare Account ID, derives Worker/bucket names from a single prefix with collision checks, creates R2 buckets (verifying `r2.dev` is disabled and configuring the 7-day incomplete-multipart lifecycle rule), automatically issues least-privilege R2 S3 credentials for CLI and Copier via `cf accounts tokens create` (with a manual-input fallback), generates `ADMIN_TOKEN`, deploys the 3 Workers in dependency order (`placeholder` → `copier` → `management` → `delivery`), verifies the `401` auth check, configures the local CLI workspace/credentials, prints the delivery base URL and supports `--update` for redeployments.
- **Lifecycle agent skills**: Add `skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md` and `skills/castloop-migrate/SKILL.md` alongside the existing operational skill (`skills/castloop/SKILL.md`), with explicit user confirmation gates for authentication, billing/free-tier awareness, destructive actions, >101-copy rebuilds and publication.

### Phase 2: CLI UX improvements (Completed, no protocol changes)

Implemented and archived in OpenSpec (`openspec/changes/archive/2026-12-29-cli-ux-improvements/`, main specs in `openspec/specs/cli-workspace-and-profiles/spec.md`, `openspec/specs/cli-guided-creation/spec.md`, `openspec/specs/cli-import-workflow/spec.md`, `openspec/specs/installation-setup/spec.md`, and `openspec/specs/agent-skills/spec.md`).

- Display ready-to-subscribe feed URLs (`delivery_base` in `.castloop/config.toml` / `.castloop/installation.json`, authoritative server `delivery_base` in `check` and `delivery migrate`/`rollback`, and `Feed URL` / `feed_url` output across Show and check commands).
- Support per-installation / per-profile credential storage (`[profiles.<name>]`) in `credentials.toml` selected by `--profile`, `CASTLOOP_PROFILE`, or `.castloop/config.toml` `profile` with strict isolation, non-secret `castloop auth list`, and automatic per-prefix profile wiring in `bun run setup`.
- Omit `<show>` when the workspace contains a single Show across Show, Episode, recovery, redirect, and delivery commands.
- Add interactive / one-shot `castloop show create` and `castloop episode create` workflows that validate inputs upfront, absorb expected intermediate exit-code-2 steps, and keep `publish = false`.
- Allow RSS import directly within an existing configured workspace (with accidental-push protection) or linked via `--workspace <path>`, and add `castloop import verify` to compare old vs. new RSS feeds (counts, GUIDs/isPermaLink, dates, enclosure sizes/types, and HTTP 206 Range probes).
- Include shell-safe, copy-pasteable `ffmpeg` / `magick` conversion hints when media validation fails (pointing to saved `.original` files during imports).

### Phase 3: Custom domain automation (Completed)

Implemented and archived in OpenSpec (`openspec/changes/archive/2026-12-30-custom-domain-automation/`, main specs in `openspec/specs/installation-setup/spec.md` and `openspec/specs/agent-skills/spec.md`).

- Extend `bun run setup` with `--custom-domain <host>` (plus optional `--zone-id <id>`) in both create and `--update` modes (including read-only `--dry-run` preflight): hostname normalization/validation, active Zone resolution, mandatory `DNS:Read` collision preflight, domain-change guard, R2 Custom Domain attachment (`--enabled --min-tls 1.2`) with bounded activation polling, non-destructive single-rule Cache Rule reconciliation (`ref: castloop_cache_<prefix>`, preserving unrelated rules and enforcing Free-plan 10-rule capacity), automatic zone-scoped `Cache Purge` `ZONE_PURGE_TOKEN` provisioning/preservation, dual-Worker deployment, non-secret manifest recording, and guided `castloop delivery migrate` + `castloop check --delivery` handoff.
- Update `skills/castloop-setup/SKILL.md` and administrator documentation with the automated custom-domain workflow and exact required Cloudflare permissions.

### Phase 4: Client-side R2 credential elimination (Not planned)

Removed from the active roadmap in v0.6.0 after evaluating its cost against the completed Phases 1–3:

- **Original problem already mitigated**: `bun run setup` now mints least-privilege CLI and Copier R2 S3 tokens automatically and wires them into per-profile `credentials.toml` (`0600`), so administrators no longer manage R2 keys manually in ordinary setup or day-to-day operations.
- **Unfavorable complexity/security trade-off**: R2 Worker bindings alone cannot sign S3-compatible presigned URLs, so server-side presigning would require introducing S3 signing credentials onto a Worker (where the management Worker currently uses R2 bindings only) and extending the management protocol to coordinate multipart presign, completion, abort and retry flows for uploads up to 1 GiB (16 MiB parts, concurrency 2).
- **Limited remaining benefit**: Keeping `credentials.toml` profiles portable covers moving to another machine or CI, and keeping the direct S3 upload path fits the single-administrator, lightweight design. Revisit only if real-world multi-device or `--manual-r2-keys` workflows create concrete operational friction.
