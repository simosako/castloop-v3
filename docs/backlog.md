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

## v0.8.0 — Everyday operations and troubleshooting

Completed in [v0.8.0](release-notes.md#podaerie-v080). The following three archived OpenSpec changes cover the five original release goals below.

1. `workspace-status` — workspace summary and pending operation list.
2. `environment-diagnostics` — environment checks and consistent troubleshooting guidance.
3. `episode-delivery-diagnostics` — targeted feed and audio verification.

### Core commands

| Priority | Command | Question it should answer |
| --- | --- | --- |
| Release goal | `podaerie status` | What needs attention across my Shows? Summarize Show publication, restore holds and incomplete withdrawals alongside Episode counts, the next scheduled release with time zone, overdue releases and failures. Allow a single Show view. Surface pending local operations and unsent metadata edits separately from accepted remote state. |
| Release goal | `podaerie doctor` | Can I operate from this machine? Check workspace configuration, selected profile and credential presence, management API connectivity and authentication, CLI/Worker compatibility and read-only R2 access. Distinguish local configuration, network and permission failures. Explain which checks require setup tools. A day-to-day machine can work without `cf`. |

Keep [`check` and delivery probes](operations.md#diagnostics) for content validation and live delivery evidence. A recorded publication does not establish current reachability. Show unknown or skipped results explicitly, preserve partial results when one Show or service fails, and avoid downloading all media. A read probe cannot establish write permission.

### Additional release goals

1. **Find interrupted requests.** Let administrators recover a lost operation ID after closing the terminal. Start with a pending section in `status` that works offline. Consider `operation list` if detail warrants it. Show safe identifiers and distinguish an uncertain remote outcome from interrupted local recovery. Link to [recovery instructions](operations.md#when-a-request-is-interrupted). Never replay, abandon or repair automatically.
2. **Explain failures consistently.** Give each finding a stable code, affected target, likely cause and safe next check in text and versioned `--json` output. Document exit codes and examples in both languages. Never print secrets, request bodies or raw credential files. Test with an expired credential, wrong profile, incompatible Worker, unreachable API and overdue Episode.
3. **Verify a specific Episode.** Support `podaerie check --delivery --episode <episode-id>`. Confirm that the expected feed entry exists and its own enclosure answers a Range request. Report feed and audio failures separately. The current single sample can miss the Episode under investigation.

### Release validation

- Exercise a fresh workspace, a healthy installation, a stopped Show with published Episodes, a partially failing multi-Show workspace and a second machine without `cf`. Confirm diagnostics cause no changes or retries. Include clean npm installation and macOS/Windows checks where available.
- Prefer existing CLI and Worker interfaces. Review any proposed protocol change separately. Keep automatic repairs, continuous monitoring and new hosted services outside this release.

## v0.9.0 — Podcast operations with the administrator's own AI agent

Released in [v0.9.0](release-notes.md#podaerie-v090) and completed in the archived OpenSpec changes `2027-01-01-editorial-workspace`, `2027-01-01-episode-production-transcription` and `2027-01-01-scope-cli-package`. Starting with v0.9.0, the CLI is published as `@podaerie/cli` (`podaerie` / `podae` commands unchanged), alongside the optional `@podaerie/transcribe` package (`podaerie-transcribe`). The legacy unscoped `podaerie` package on npm is deprecated with a migration notice and kept only to protect the name. See the [release and npm distribution verification](verification.md#v090-release-and-npm-distribution-verification-on-2027-01-02).

Design principles for AI-assisted operation: support the administrator's existing environment, such as Claude Code or Codex. Keep core operations available through the CLI. Provide reusable instructions, skills and tools without requiring a particular AI provider. Evaluate MCP only where it improves on CLI and JSON workflows.

1. **Editorial guidance (shipped in v0.9.0, OpenSpec `editorial-workspace`).** Workspace `AGENTS.md` stays short and points to the standalone `podaerie-editorial` interview skill and `production/<show-id>/GUIDE.md`. The guide suggests rules from Show metadata and up to the latest ten published Episodes, persists only confirmed knowledge, and never changes existing reservations. See the [archived change](../openspec/changes/archive/2027-01-01-editorial-workspace/).
2. **Transcription (shipped in v0.9.0, OpenSpec `episode-production-transcription`).** Standalone optional `@podaerie/transcribe` package (`podaerie-transcribe` CLI) uses `sherpa-onnx-node` (speaker-count-aware diarization) + `SenseVoice` (`2024-07-17 int8`, CPU-only, no extra accounts or Python setup) paired with the administrator's own AI agent (mid/upper-tier LLM recommended) to draft titles, summaries, show notes and chapter candidates. Full verbatim transcript publication remained out of scope for v0.9.0 and still requires a separate approved change before shipping. Supports bring-your-own (BYO) transcript files created by external tools, and keeps the core CLI (`@podaerie/cli`) publishing independent of transcription. See the [local transcription spec](../openspec/specs/local-transcription-cli/spec.md), [package README](../packages/transcribe/README.md) and the research records ([local study](designs/working-notes/transcription/local-diarization.md), [external APIs](designs/working-notes/transcription/external-apis.md), [CLI subscriptions](designs/working-notes/transcription/cli-subscriptions.md), [benchmark & license results](designs/working-notes/transcription/experiment-results.md)).
3. **Production workspace (shipped in v0.9.0, OpenSpec `episode-production-transcription`).** Per-Episode drafts and transcripts live under `production/<show-id>/episodes/<episode-key>/` and are orchestrated by `skills/podaerie-produce/SKILL.md` (`podaerie-produce`), independent of `production/<show-id>/GUIDE.md`.
4. **Workspace Git portability (shipped in [v0.9.1](release-notes.md#podaerie-v091), OpenSpec `workspace-git-portability`).** `podaerie init` and create-mode `podaerie setup` generate a private-repo `.gitignore` without overwriting existing files or symlinks, `podaerie pull` safely hydrates an absent `.podaerie/state.json` on fresh clones without overwriting corrupt state, and baseline-dependent mutations fail before writing with clear `podaerie pull` guidance. See the [archived change](../openspec/changes/archive/2027-01-02-workspace-git-portability/).

## Other unscheduled candidates

Candidates below are not assigned to a specific version. Prioritize with real usage evidence after v0.9.0.

- **Release and distribution follow-up** — verify GitHub Actions OIDC Trusted Publishing end to end on the next version tag (`v0.9.1` or later). `v0.9.0` was published manually first, so `release.yml` skipped the publish step for already-published versions and has not yet exercised OIDC publishing for `@podaerie/cli` or `@podaerie/transcribe`. Re-run `npm run test:live` if Worker code, protocol or schema changes before the next release.
- **Production assistance** — promotional copy (social posts, episode announcements) and post-release verification. `podaerie check --delivery --episode <episode-id>` already checks feed and Range delivery; draft-based checks could compare published metadata with `draft.md` after publication. Keep publication under administrator control and obtain approval before sending private media or drafts to any external service.
- **Podcasting 2.0 feed support** — chapters, transcripts, funding and person tags in RSS. Chapter candidates are already drafted in `production/<show-id>/episodes/<episode-key>/draft.md`; publishing them requires explicit per-asset review and a separate OpenSpec change. Full verbatim `<podcast:transcript>` publishing stays out of scope until separately approved. Treat publishing these assets separately from producing drafts.
- **Static podcast websites** — planned extension in the [MVP design](designs/castloop-mvp.md) (see also the [working note](designs/working-notes/concepts_brief.md#planned-after-the-mvp-static-podcast-websites)). Generate static Show/Episode HTML and CSS into delivery R2 with browser audio playback and Show-timezone dates. Rebuild after content and display-timezone changes. Whether a custom domain is required remains open; never overwrite the administrator's `website` URL automatically.

## Completed: Standalone AI agent skills

All six lifecycle skills can be installed with `npx skills add simosako/podaerie` and updated with `npx skills update`. Onboarding and migration include the Apple Podcasts category list. See the [installation guide](installation.md#ai-agent-skills).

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
