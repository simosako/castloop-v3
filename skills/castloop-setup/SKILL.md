---
name: castloop-setup
description: Provision, configure, or update a Castloop Cloudflare installation and connect a local CLI workspace.
---

# Set up or update Castloop on Cloudflare

Use this skill to deploy a new Castloop installation (`workers.dev`) or redeploy Workers for an existing installation with `bun run setup`. For day-2 Show/Episode management, use [castloop](../castloop/SKILL.md). For first-podcast creation, use [castloop-onboarding](../castloop-onboarding/SKILL.md).

## Prerequisites

1. Confirm the repository checkout has dependencies installed (`bun install --frozen-lockfile`) and the CLI binary is available (`bun run build:cli` or installed `castloop` matching the repository version).
2. Check Cloudflare authentication with `bunx cf auth whoami --json` (read-only).
   - If unauthenticated, stop and ask the user to authenticate in their own terminal (`bunx cf auth login` or exporting `CLOUDFLARE_API_TOKEN`). **Never ask the user to paste tokens or keys into chat.**
3. Confirm whether the user wants a **new installation** or an **in-place Worker update (`--update`)**, and confirm the desired prefix (lowercase letters, digits, internal hyphens, max 61 chars) and workspace directory (default `~/castloop-workspace`).

## Confirmation gates

Always pause for explicit user approval before:
- **Cloudflare login / billing**: remind the user that R2 must be enabled and usage beyond Cloudflare free-tier allowances may incur charges.
- **Creating or updating Cloudflare resources**: run `--dry-run` first and show the planned Account ID, Worker names (`<prefix>-m`, `<prefix>-d`, `<prefix>-c`), R2 bucket names (`<prefix>-m`, `<prefix>-d`), credential mode, and workspace path before executing mutations.
- **Overwriting same-profile local credentials**: each installation stores credentials under `[profiles.<prefix>]` in `~/.config/castloop/credentials.toml` (referenced by `profile = "<prefix>"` in `.castloop/config.toml`), so distinct prefixes do not collide. Never pass `--force` to overwrite an existing profile's credentials without explicit user approval.
- **Custom domains**: custom-domain attachment, DNS, Cache Rules, and `ZONE_PURGE_TOKEN` are separate administrative steps; confirm zone details and follow [delivery-domains](../../docs/delivery-domains.md) and [deployment](../../docs/deployment.md#optional-services).

## New installation workflow

1. Preview the plan without mutating anything:
   ```sh
   bun run setup --prefix <prefix> --workspace <dir> --dry-run
   ```
   If multiple Cloudflare accounts are accessible, pass `--account-id <32-hex-id>` after asking the user which account to target.
2. Summarize the dry-run plan and ask for explicit approval to proceed.
3. Run setup:
   ```sh
   bun run setup --prefix <prefix> --workspace <dir>
   ```
   - By default, `setup` creates `<prefix>-m` and `<prefix>-d` R2 buckets, verifies `r2.dev` is disabled, configures the 7-day incomplete-multipart lifecycle rule on `<prefix>-m`, creates least-privilege R2 S3 tokens automatically, generates `ADMIN_TOKEN`, deploys `placeholder -> copier -> management -> delivery`, verifies HTTP `401` (unauthenticated) and HTTP `200` (authenticated), initializes `.castloop/config.toml` (including `delivery_base` and `profile = "<prefix>"`) + `.castloop/state.json` + `.castloop/installation.json`, and saves `[profiles.<prefix>]` in `credentials.toml` with mode `0600`.
   - If automatic R2 token creation is declined due to missing Account API Tokens permission (or if the user prefers pre-created keys), use `--manual-r2-keys`. Direct the user to create the CLI and Copier R2 tokens in the Cloudflare dashboard and supply them via environment variables or the no-echo terminal prompt—never in chat.
4. Verify connectivity and profile configuration from the configured workspace:
   ```sh
   cd <dir> && castloop auth list --json && castloop show list --json
   ```
5. Report the non-secret summary: Management URL, Delivery base URL, feed URL format (`<delivery-base>/<show-id>/feed.xml`), configured profile (`<prefix>`), and workspace path. Point to [castloop-onboarding](../castloop-onboarding/SKILL.md) (new podcast) or [castloop-migrate](../castloop-migrate/SKILL.md) (existing RSS import).

## Update an existing installation

1. Ensure no unresolved pending operations exist in the workspace (`ls <dir>/.castloop/pending`).
2. Preview the update:
   ```sh
   bun run setup --update --workspace <dir> --dry-run
   ```
   Verify preserved variables (`DELIVERY_BASE`, `CUSTOM_DELIVERY_BASE`, etc.) and ask for explicit approval.
3. Execute the update:
   ```sh
   bun run setup --update --workspace <dir>
   ```
   Updates redeploy `copier -> management -> delivery` while preserving R2 buckets, existing Worker secrets, and local `credentials.toml`.
4. Verify with `castloop show list --json` and, for published Shows, `castloop check --delivery --json` (or `--show <show-id>` when multiple Shows exist).

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, `CASTLOOP_CLI_R2_*`, `CASTLOOP_WORKER_R2_*`, `CLOUDFLARE_API_TOKEN`, or `ZONE_PURGE_TOKEN`.
- Never write secrets into `.castloop/installation.json`, `.castloop/config.toml`, or repository files.
- Use `castloop auth list` (non-secret) to verify which profiles and credential keys exist.
- If setup fails partway through, report the exact failure (redacting any secrets) and created resource names instead of deleting buckets automatically. See [deployment](../../docs/deployment.md) for manual fallback details.
