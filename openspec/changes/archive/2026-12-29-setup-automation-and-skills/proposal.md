# Proposal

## Why

Castloop v0.5.0 is functionally ready for live podcast hosting, but starting from scratch or migrating an existing show still requires too many manual steps: creating two separate R2 S3 API tokens in the Cloudflare dashboard (including split per-bucket permissions that the dashboard UI does not expose cleanly), exporting seven environment variables, running two inline Python scripts, executing five ordered Wrangler deployments, configuring the CLI workspace and credentials across multiple commands, and manually navigating multi-step onboarding or RSS import workflows. Automating initial provisioning and updates with a single setup command—and adding lifecycle agent skills—removes the highest-friction barrier to adopting Castloop on Cloudflare's free tier.

## What Changes

- Add a user-facing setup and update CLI script (`scripts/setup.ts`, exposed via `bun run setup`) built on the existing `cf` CLI provisioning pattern (`scripts/live/cloud.ts`):
  - Auto-detect the authenticated Cloudflare account (with `--account-id` override when multiple accounts exist).
  - Derive the 3 Worker names (`<prefix>-m`, `<prefix>-d`, `<prefix>-c`) and 2 R2 bucket names (`<prefix>-m`, `<prefix>-d`) from a single prefix, validating naming rules and checking for resource collisions before creating anything.
  - Create the management and delivery R2 buckets, verify `r2.dev` public access is disabled on both, and configure the 7-day incomplete-multipart abort lifecycle rule on the management bucket.
  - Automatically provision least-privilege R2 S3 credentials via `cf accounts tokens create` (CLI token: management bucket read/write; Copier token: management bucket read + delivery bucket read/write) with an interactive/env manual-credential fallback when the operator prefers not to grant account token creation permissions.
  - Generate `ADMIN_TOKEN`, deploy the Workers in dependency order (`placeholder` -> `copier` -> `management` -> `delivery`), verify the unauthenticated `401` check, initialize the target CLI workspace (`.castloop/config.toml` and `~/.config/castloop/credentials.toml`), and print the management and delivery base URLs.
  - Support an `--update` mode to redeploy the three Workers for an existing installation without recreating buckets, rotating credentials, or wiping persisted configuration.
  - Support `--dry-run` / plan preview before creating or modifying Cloudflare resources.
- Add three lifecycle agent skills alongside the existing operational skill (`skills/castloop/SKILL.md`):
  - `skills/castloop-setup/SKILL.md`: guides agents through initial Cloudflare setup, updates, and workspace connection.
  - `skills/castloop-onboarding/SKILL.md`: guides agents through creating a new Show and publishing the first Episode.
  - `skills/castloop-migrate/SKILL.md`: guides agents through RSS import, warning triage, resumable media upload, verification, and publication/host transfer.
- Update installation documentation (`docs/installation.md`, `docs/installation_ja.md`) and `AGENTS.md` to reference the one-command setup flow and new skills while keeping the manual Wrangler deployment guide (`docs/deployment.md`) as a fallback reference.

## Capabilities

### New Capabilities
- `installation-setup`: One-command Cloudflare installation provisioning, least-privilege R2 credential setup with manual fallback, ordered Worker deployment, local CLI workspace initialization, and in-place Worker updates.
- `agent-skills`: Lifecycle agent skill definitions covering setup, new-podcast onboarding, and RSS migration with explicit user confirmation gates and safety rules.

### Modified Capabilities
<!-- No existing OpenSpec capabilities exist yet. -->

## Impact

- **New files**:
  - `scripts/setup.ts` and `scripts/setup/` helper modules (reusing or sharing provisioning utilities with `scripts/live/cloud.ts` and `scripts/live/cloudflare.config.ts.template`).
  - Unit tests for setup script planning, validation, token derivation, lifecycle payloads, and update/rollback handling (e.g., `scripts/setup.test.ts` or under `scripts/setup/`).
  - `skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md`, `skills/castloop-migrate/SKILL.md`.
- **Modified files**:
  - `package.json` (add `"setup"` script entry, e.g., `"setup": "bun scripts/setup.ts"`, and include setup unit tests in test scripts).
  - `docs/installation.md`, `docs/installation_ja.md`, `README.md`, `README_ja.md`, `AGENTS.md` (document one-command setup and new lifecycle skills).
- **Non-goals (deferred to later phases in `docs/backlog.md`)**:
  - CLI protocol or UX changes such as `delivery_url` persistence, multi-profile `credentials.toml`, single-Show ID omission, interactive `show create`/`episode create`, or `import verify` (Phase 2).
  - Automated custom-domain setup (`--custom-domain`, R2 Custom Domain, Cache Rules, `ZONE_PURGE_TOKEN`, `delivery migrate`) (Phase 3).
  - Removing CLI R2 S3 credentials via presigned URLs (Phase 4).
  - Merging the 3-Worker architecture (retained for free-tier subrequest limits and public/management isolation).
