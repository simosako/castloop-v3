# Design

## Context

Castloop deploys three Cloudflare Workers (`management`, `delivery`, `copier`) and two R2 buckets (`management`, `delivery`) in a single Cloudflare account on the free tier. Today, `docs/deployment.md` and `docs/installation*.md` require manual dashboard token creation, manual environment variable exports, two inline Python scripts, five Wrangler commands, and multi-step CLI initialization. Meanwhile, `scripts/live/cloud.ts` and `scripts/live/cloudflare.config.ts.template` already demonstrate automated provisioning via `cf` CLI (`cf deploy --no-provision`) using a single delivery placeholder.

See `proposal.md` for motivation and `specs/` for normative behavior requirements.

## Goals / Non-Goals

**Goals:**
- Provide a single repeatable command (`bun run setup`, implemented in `scripts/setup.ts`) for initial `workers.dev` installation and subsequent `--update` redeployments.
- Automate least-privilege R2 S3 credential creation via `cf accounts tokens create` while supporting a frictionless manual fallback when token-creation permissions are absent or declined.
- Guarantee zero secret leakage to stdout/stderr, persisted manifests, or leftover temporary files.
- Protect existing local credentials (`~/.config/castloop/credentials.toml`) from accidental overwrite.
- Deliver three focused lifecycle agent skills (`castloop-setup`, `castloop-onboarding`, `castloop-migrate`) that integrate cleanly with the existing `castloop` operational skill.

**Non-Goals:**
- Changing the Castloop Worker/CLI HTTP protocol (remains protocol 4 / schema 4) or merging the three Workers.
- Modifying `packages/cli` commands or `credentials.toml` schema (multi-profile credentials, `delivery_url` in `config.toml`, and interactive `show/episode create` belong to Phase 2).
- Automating custom-domain attachment, Cache Rules, or `ZONE_PURGE_TOKEN` provisioning (Phase 3), though `--update` must preserve any already-configured custom-domain bindings/vars on existing Workers.
- Automatic rollback/deletion of partially created Cloudflare resources on mid-setup failure (retrying or cleaning up explicitly is safer than deleting user buckets automatically; we instead report created resources clearly).

## Decisions

### 1. Module Structure and `cf` CLI Reuse
- **Decision**: Implement `scripts/setup.ts` as the CLI entry point backed by focused modules under `scripts/setup/` (`args.ts`, `cloudflare.ts`, `r2-tokens.ts`, `workspace.ts`, `cloudflare.config.ts.template`), reusing the `cf` CLI (`bunx cf` / `cf` from `devDependencies`) and the `cf deploy --no-provision` pattern proven in `scripts/live/cloud.ts`.
- **Rationale**: Keeps `scripts/live/cloud.ts` isolated for disposable live tests while sharing the exact same deployment mechanics and avoiding a new runtime dependency. Splitting pure logic (prefix validation, token policy construction, SHA-256 key derivation, collision planning, manifest/config helpers) from subprocess execution makes unit testing straightforward with mocked runners.
- **Alternatives considered**:
  - *Shell script wrapping `wrangler`*: Harder to parse JSON reliably, harder to unit-test, and misses `cf accounts tokens` / `cf r2 buckets lifecycle` APIs.
  - *Embedding setup inside `packages/cli`*: The standalone `castloop` binary is distributed without the Worker source tree; deploying Workers requires the repository sources, Bun, and `cf`/`wrangler`.

### 2. Single-Prefix Naming Convention
- **Decision**: Require one `--prefix <name>` (or interactive prompt when TTY) matching `^[a-z0-9](?:[a-z0-9-]{0,59}[a-z0-9])?$` (max 61 chars), deriving:
  - Management Worker & R2 bucket: `<prefix>-m`
  - Delivery Worker & R2 bucket: `<prefix>-d`
  - Copier Worker: `<prefix>-c`
- **Rationale**: Eliminates 6 manual name variables while guaranteeing all derived names fit within Cloudflare's 63-character Worker and R2 bucket limits and match `scripts/live/cloud.ts`.
- **Alternatives considered**: Accepting 5 separate resource names. Rejected for the default path because it reintroduces setup friction; `--update` reads exact names from `.castloop/installation.json` so non-standard names can still be represented if needed.

### 3. Automatic Least-Privilege R2 S3 Token Provisioning + Manual Fallback
- **Decision**: By default, query `cf accounts tokens permission-groups list` to resolve the account's permission group IDs for `Workers R2 Storage Bucket Item Read` and `Workers R2 Storage Bucket Item Write`, then call `cf accounts tokens create` twice:
  1. **CLI token (`<prefix>-cli-r2`)**: Allow `Read` + `Write` on `"com.cloudflare.edge.r2.bucket.<accountId>_default_<prefix>-m": "*"`.
  2. **Copier token (`<prefix>-copier-r2`)**:
     - Policy 1: Allow `Read` on `"com.cloudflare.edge.r2.bucket.<accountId>_default_<prefix>-m": "*"`.
     - Policy 2: Allow `Read` + `Write` on `"com.cloudflare.edge.r2.bucket.<accountId>_default_<prefix>-d": "*"`.
  Derive S3 credentials in memory as `accessKeyId = token.id` and `secretAccessKey = sha256Hex(token.value)`.
  When `--manual-r2-keys` is passed—or when permission-group lookup / token creation fails with an authorization error—fall back to reading `CASTLOOP_CLI_R2_*` and `CASTLOOP_WORKER_R2_*` from environment variables or interactive no-echo TTY prompts (displaying the required per-bucket permissions and Cloudflare dashboard link).
- **Rationale**: Eliminates the single most error-prone manual step (including the split-permission Copier key that the dashboard UI cannot easily express) without hardcoding brittle permission-group UUIDs, while still supporting least-privilege Cloudflare deploy tokens that lack `Account API Tokens: Edit`.
- **Alternatives considered**:
  - *Always requiring manual R2 keys*: Retains the biggest user pain point.
  - *Single shared R2 key for CLI and Copier*: Violates least-privilege isolation between the management CLI and delivery copier.

### 4. Bucket Safety Checks and 7-Day Lifecycle Rule
- **Decision**: After `cf r2 buckets create` for `<prefix>-m` and `<prefix>-d`, verify `cf r2 buckets domains managed get <bucket>` reports `enabled: false` on both buckets, then apply the 7-day incomplete multipart abort rule on `<prefix>-m` via `cf r2 buckets lifecycle replace <prefix>-m --force --rules '[...]'`.
- **Rationale**: Matches `docs/deployment.md` security and free-tier storage hygiene requirements automatically without interactive prompts.

### 5. Ordered 4-Step Deployment and Secret Handling
- **Decision**: Stage a temporary directory (cleaned up in `finally`) containing `entry.ts`, `run.json`, `cloudflare.config.ts`, `package.json`, and a symlink to `node_modules/wrangler`. Deploy in order:
  1. `placeholder` (`<prefix>-d`) -> parse `DELIVERY_BASE` from `cf deploy` output.
  2. `copier` (`<prefix>-c`, `workersDev: false`, `previewUrls: false`) with temporary `0600` `secrets.json` containing Copier R2 keys.
  3. `management` (`<prefix>-m`, `ShowDO` SQLite Durable Object export) with `DELIVERY_BASE`, R2 bindings, service bindings (`DELIVERY_SERVICE`, `COPIER`, `NOTIFIER`), and temporary `0600` `secrets.json` containing generated 32-byte hex `ADMIN_TOKEN`.
  4. `delivery` (`<prefix>-d`, `cache: { enabled: true }`) with `DELIVERY_BUCKET` and `ROUTING` service binding.
  Ensure `cloudflare.config.ts.template` stays aligned with `packages/worker/wrangler.jsonc`, `packages/worker/wrangler.copier.jsonc`, and `packages/delivery/wrangler.jsonc` (compatibility dates, observability, optional vars). Retry Cloudflare `[10007]` transient lookup errors once after 4 seconds. Remove `secrets.json` in `finally` immediately after each deploy, then verify `GET <managementUrl>/v1/shows` returns `401` unauthenticated and `200` with `Bearer <ADMIN_TOKEN>` and `Castloop-Protocol`.
- **Rationale**: Proven reliable in `scripts/live/cloud.ts`, avoids the double-placeholder deployment in `docs/deployment.md`, and ensures secret material never sits in `.local-test/` or repo files.

### 6. Local Workspace Initialization, Manifest, and Credential Overwrite Protection
- **Decision**:
  - Write `.castloop/config.toml` (`management_url`, `account_id`, `management_bucket`, `delivery_bucket`) using the exact format validated by `packages/cli/src/config.ts`.
  - Write a non-secret `.castloop/installation.json` (`schema_version`, `account_id`, `prefix`, `workers`, `buckets`, `management_url`, `delivery_base`) inside the workspace.
  - Before writing `~/.config/castloop/credentials.toml` (respecting `XDG_CONFIG_HOME`, mode `0600`), check if the file already exists with non-empty values for a different key set. If so, require interactive confirmation or `--force` (and in non-interactive mode without `--force`, keep the file untouched and exit with clear instructions to re-run with `--force` or export env vars).
- **Rationale**: Until Phase 2 adds per-profile credentials to `credentials.toml`, guarding against silent overwrite prevents a test setup from breaking an existing production installation. Storing `delivery_base` in `.castloop/installation.json` lets `--update` and agents recover the feed URL without changing `packages/cli` config validation in Phase 1.

### 7. In-Place Worker Updates (`--update`)
- **Decision**: In `--update` mode:
  1. Resolve installation metadata from `<workspace>/.castloop/installation.json` (or explicit `--prefix` + `.castloop/config.toml`).
  2. Verify all 3 Workers and 2 buckets exist in the target account; abort if any are missing.
  3. Inspect the currently deployed `management` and `delivery` Worker versions via `cf workers versions list` / `cf workers versions get` to extract existing plain-text vars (`DELIVERY_BASE`, `CUSTOM_DELIVERY_BASE`, `CUSTOM_ZONE_ID`, `EMAIL_FROM`, `EMAIL_TO`) and detect existing secret bindings (e.g., `ZONE_PURGE_TOKEN`).
  4. Redeploy `copier` -> `management` -> `delivery` with those preserved plain-text vars and without passing `--secrets-file` (keeping existing Cloudflare Worker secrets intact; verify `cf deploy` secret-retention behavior during implementation and adjust binding declarations if needed so existing secrets are never cleared).
  5. Verify `GET <managementUrl>/v1/shows` returns `401` (and `200` with `Castloop-Protocol` if local `admin_token` is present).
- **Rationale**: Lets administrators upgrade Castloop Workers safely after `git pull`, even on installations that later enabled custom domains or email notifications.

### 8. Lifecycle Agent Skills Architecture
- **Decision**: Keep `skills/castloop/SKILL.md` untouched in scope (day-2 operations & recovery) and add three focused sibling skills:
  - `skills/castloop-setup/SKILL.md`: prerequisites -> `--dry-run` plan review -> confirmation gate -> `bun run setup` (or `--update`) -> health check -> feed URL handoff.
  - `skills/castloop-onboarding/SKILL.md`: configured workspace check -> Show metadata & Apple category lookup (`packages/domain/src/apple-categories.json`) -> media checks + conversion hints (`ffmpeg`/`magick`) -> staged creation explaining expected exit-code-2 states -> `--dry-run --json` preview -> explicit publish confirmation gates -> `check --delivery --json`.
  - `skills/castloop-migrate/SKILL.md`: fresh-dir `castloop import` with explicit IANA timezone -> `check --local --json` issue triage (without quoting `author_email_removed` PII) -> confirmed TOML fixes -> resumable `import upload --json` -> old-vs-new feed parity checks -> explicit gates for >101-copy rebuild (`--yes`/`recover --rebuild`), `show publish`, and outgoing redirect transitions.
- **Rationale**: Separating lifecycle phases keeps each skill short, triggers accurately on user intent, and enforces consistent safety gates without bloating `skills/castloop/SKILL.md`.

## Risks / Trade-offs

- **Cloudflare API token lacks `Account API Tokens: Edit` permission** -> Detect permission failure cleanly and switch to the guided manual R2 credential fallback without losing progress on already-created buckets (or allow re-running safely after bucket check / `--manual-r2-keys`).
- **Partial failure mid-create (e.g., buckets created, Worker deploy fails)** -> Avoid destructive auto-deletion of R2 buckets; print exact created resources and recovery instructions (retry with `--manual-r2-keys` or clean up unused resources).
- **Overwriting global `~/.config/castloop/credentials.toml` in multi-environment setups** -> Mitigated in Phase 1 by overwrite detection + confirmation / `--force` guard; permanently resolved in Phase 2 with per-profile credentials.
- **`cf deploy` behavior with `b.secret()` when `--secrets-file` is omitted during `--update`** -> Must be explicitly verified against `cf` 1.1.0 during implementation (unit + `--dry-run` / live check) so `--update` neither fails validation nor clears existing secrets on Cloudflare.
- **Drift between `wrangler*.jsonc` and `scripts/setup/cloudflare.config.ts.template`** -> Read `compatibility_date` dynamically from the `wrangler*.jsonc` files (as `scripts/live/cloud.ts` already does) and add a unit test asserting binding/var parity between the template and all three `wrangler*.jsonc` files.

## Migration Plan

- No breaking changes to existing installations or CLI protocols.
- Existing installations created via `docs/deployment.md` can adopt `bun run setup --update --workspace <dir> --prefix <prefix>` (or create `.castloop/installation.json`) without recreating buckets or rotating secrets.
- `docs/deployment.md` remains intact as the manual Wrangler reference; `docs/installation.md` and `docs/installation_ja.md` lead with `bun run setup` and link to `docs/deployment.md` for manual setups.
