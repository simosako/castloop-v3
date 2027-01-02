---
name: podaerie-setup
description: Provision, configure, or update a PodAerie Cloudflare installation (workers.dev or --custom-domain) using globally installed `podaerie` and `cf`, and connect a local CLI workspace.
---

# Set up or update PodAerie on Cloudflare

Use this skill to deploy a new PodAerie installation (`workers.dev` or `--custom-domain <host>`) or update Workers and custom-domain infrastructure for an existing installation with `podaerie setup` (or shorthand alias `podae setup`). For day-2 Show/Episode management, use `podaerie`. For first-podcast creation, use `podaerie-onboarding`. For importing an existing RSS feed, use `podaerie-migrate`. For Show editorial guidance (`production/<show-id>/GUIDE.md`), use `podaerie-editorial`. For Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`), use `podaerie-produce`.

## Prerequisites

1. Verify Node.js `>=22.23.0` (`node --version`), globally installed `cf` (`cf --version`), and globally installed `podaerie` (`podaerie --version`).
   - No `git clone`, repository checkout, `bun`, or `wrangler` is required.
   - For an upgrade from the legacy global package, obtain approval to run `npm uninstall -g podaerie` before installing `@podaerie/cli`. Keep the workspace and credentials intact.
   - If `cf` or `podaerie` is missing or outdated, ask the user for approval before installing/updating globally via `npm install -g cf @podaerie/cli` (or `npm install -g @podaerie/cli@latest`).
2. Check Cloudflare authentication with `cf auth whoami --json` (read-only).
   - If unauthenticated, stop and ask the user to authenticate in their own terminal (`cf auth login` or exporting `CLOUDFLARE_API_TOKEN`). **Never ask the user to paste tokens or keys into chat.**
3. Confirm whether the user wants a **new installation** or an **in-place Worker update (`--update`)**, whether they want `workers.dev` only or `--custom-domain <host>` (plus optional `--zone-id <id>`), and confirm the prefix (lowercase letters, digits, internal hyphens, max 61 chars) and workspace directory (default `~/podaerie-workspace`).

## Required Cloudflare permissions for `--custom-domain`

When configuring `--custom-domain <host>`, required permissions are mandatory (there are no bypass flags). Before running setup, confirm the user's Cloudflare credential provides:

- **Recommended (easiest):** interactive `cf auth login` with an account administrator login, or a Cloudflare API token with:
  - **Account scope:** `Workers Scripts: Edit`, `Workers R2 Storage: Edit`, `Account API Tokens: Edit` (used for automatic R2 and `ZONE_PURGE_TOKEN` provisioning).
  - **Delivery Zone scope:** `Zone: Read`, `DNS: Read` (and `DNS: Edit` if required by Cloudflare for R2 Custom Domain attachment), `Cache Settings: Edit`.
- Also confirm the delivery zone is active in the target Cloudflare account, has at least one free Cache Rule slot (Free plan allows 10 rules), and has no existing DNS record at `<host>` for a new attachment.

## Confirmation gates

Always pause for explicit user approval before:
- **Cloudflare login / billing**: remind the user that R2 must be enabled and usage beyond Cloudflare free-tier allowances may incur charges.
- **Creating or updating Cloudflare resources**: run `--dry-run` first and show the planned Account ID, Worker names (`<prefix>-m`, `<prefix>-d`, `<prefix>-c`), R2 bucket names (`<prefix>-m`, `<prefix>-d`), credential mode, workspace path, and—when `--custom-domain` is set—the resolved Zone ID, DNS preflight result, R2 Custom Domain action, single-rule Cache Rule action (`podaerie_cache_<prefix>`), and `ZONE_PURGE_TOKEN` action before executing mutations.
- **Public bucket exposure on custom domain**: before attaching `--custom-domain <host>`, remind the user that attaching an R2 Custom Domain makes public objects in `<prefix>-d` reachable at `https://<host>` (private originals stay in `<prefix>-m`, and `r2.dev` stays disabled), and note that switching an already-configured custom domain to a different hostname or detaching it is blocked by automated setup.
- **Overwriting same-profile local credentials**: each installation stores credentials under `[profiles.<prefix>]` in `~/.config/podaerie/credentials.toml` (referenced by `profile = "<prefix>"` in `.podaerie/config.toml`), so distinct prefixes do not collide. Never pass `--force` to overwrite an existing profile's credentials without explicit user approval.
- **Switching a Show to the custom domain**: never run `podaerie delivery migrate` automatically as part of setup; confirm at least one published Episode exists and obtain explicit user approval before running `podaerie delivery migrate --to https://<host>` and `podaerie check --delivery`.

## New installation workflow (`workers.dev` or `--custom-domain`)

1. Preview the plan without mutating anything:
   ```sh
   podaerie setup --prefix <prefix> --workspace <dir> --dry-run
   # Or with automated custom-domain provisioning:
   podaerie setup --prefix <prefix> --workspace <dir> --custom-domain <host> --dry-run
   ```
   Pass `--account-id <32-hex-id>` if multiple accounts are accessible, and `--zone-id <32-hex-id>` only if the user wants to pin a specific zone.
2. Summarize the dry-run plan (including custom-domain Zone, DNS check, Cache Rule, and `ZONE_PURGE_TOKEN` actions when applicable) and ask for explicit approval to proceed.
3. Run setup:
   ```sh
   podaerie setup --prefix <prefix> --workspace <dir> [--custom-domain <host>]
   ```
   - `setup` creates `<prefix>-m` and `<prefix>-d` R2 buckets, verifies `r2.dev` is disabled, configures the 7-day incomplete-multipart lifecycle rule on `<prefix>-m`, creates least-privilege R2 S3 tokens automatically (or uses `--manual-r2-keys`), generates `ADMIN_TOKEN`, deploys prebuilt `placeholder -> copier -> management -> delivery` Workers via `cf deploy --prebuilt --no-provision`, verifies HTTP `401`/`200`, initializes `.podaerie/config.toml` (keeping `delivery_base` on `workers.dev` and `profile = "<prefix>"`) + `.podaerie/state.json` + `.podaerie/installation.json`, and saves `[profiles.<prefix>]` in `credentials.toml` (`0600`).
   - When `--custom-domain <host>` is passed, `setup` also attaches `<host>` to `<prefix>-d` (`--enabled --min-tls 1.2`), creates/updates only PodAerie's single Cache Rule (`ref: podaerie_cache_<prefix>`, preserving unrelated rules), provisions a zone-scoped `Cache Purge` Account Owned API Token injected only into the management Worker (`ZONE_PURGE_TOKEN`), sets `CUSTOM_DELIVERY_BASE` on both public Workers and `CUSTOM_ZONE_ID` on `management`, and records non-secret `custom_delivery_base` and `custom_zone_id` in `.podaerie/installation.json`.
   - For manual R2 keys (`--manual-r2-keys`), direct the user to create CLI and Copier R2 tokens in the Cloudflare dashboard and supply them via environment variables (`PODAERIE_CLI_R2_*`, `PODAERIE_WORKER_R2_*`) or the no-echo terminal prompt—never in chat.
4. Verify connectivity and profile configuration from the configured workspace:
   ```sh
   cd <dir> && podaerie auth list --json && podaerie show list --json
   ```
   *(Note: brand-new `workers.dev` routes can briefly return HTTP `404` for up to ~30–60 seconds while Cloudflare replaces the initial placeholder route across edge PoPs. If an immediate `show list` or `check --delivery` returns `404`, wait briefly and retry.)*
5. Report the non-secret summary: Management URL, `workers.dev` Delivery base URL, Custom delivery base URL (if configured), feed URL format, configured profile (`<prefix>`), and workspace path. Point to `podaerie-onboarding` (new podcast) or `podaerie-migrate` (existing RSS import).

## Update an existing installation (or add `--custom-domain`)

1. Inspect CLI, Worker, and local tool version status read-only (does not require `cf` and does not modify files or install packages):
   ```sh
   podaerie upgrade --check --json
   ```
   Also watch for non-fatal `podaerie doctor` warnings (`worker_version_outdated`, `worker_version_unknown`, or `cli_version_outdated`).
2. Check whether `pending_operations` or `interrupted_reidentification` is reported; resolve any unresolved items in `<dir>` with `podaerie status --local` / `podaerie operation` first.
3. If `@podaerie/cli` (or optional `@podaerie/transcribe`) is outdated, or you want to update skills, ask for explicit user approval before telling the user to run the manual commands (`npm install -g @podaerie/cli@latest`, `npm install -g @podaerie/transcribe@latest`, `npx skills update`). Never run `npm install -g` or `npx skills update` automatically.
4. Once the CLI is current, preview the Worker version transition and update plan without mutating Cloudflare:
   ```sh
   podaerie upgrade --workspace <dir> --dry-run
   # Or, to add/reconcile a custom delivery domain or force redeployment:
   podaerie setup --update --workspace <dir> [--custom-domain <host>] --dry-run
   ```
   Verify the version transition, preserved variables (`DELIVERY_BASE`, `CUSTOM_DELIVERY_BASE`, etc.), and any custom-domain actions, then ask for explicit approval.
5. Execute the update after approval:
   ```sh
   podaerie upgrade --workspace <dir>            # add --yes --json for non-interactive/JSON mode after approval
   # Or for custom-domain reconciliation / forced redeployment:
   podaerie setup --update --workspace <dir> [--custom-domain <host>]
   ```
   Updates redeploy prebuilt `copier -> management -> delivery` Workers while preserving R2 buckets, existing Worker secrets (including `ZONE_PURGE_TOKEN` on same-zone re-runs), and local `credentials.toml`, and record non-secret `deployed_version` / `deployed_at` in `.podaerie/installation.json`.
6. Verify with `podaerie doctor --json`, `podaerie show list --json`, and, for published Shows, `podaerie check --delivery --json` (or `--show <show-id>` when multiple Shows exist).

## Show-level custom-domain migration handoff

`podaerie setup [--update] --custom-domain <host>` prepares Cloudflare infrastructure without moving any Show off `workers.dev`. To switch a Show's advertised feed and enclosure URLs to `https://<host>`:

1. Confirm the target Show already has at least one published Episode (`podaerie show list --json` / `podaerie episode list --json`). If not, guide the user through `podaerie-onboarding` or `podaerie-migrate` first, because `delivery migrate` probes live published audio (HTTP `206` Range + cache status).
2. If R2 Custom Domain TLS activation warned that propagation was still pending, wait briefly until `https://<host>` serves TLS cleanly.
3. Ask for explicit user approval to switch the Show's feed URLs to `https://<host>`, then run:
   ```sh
   cd <dir>
   podaerie delivery migrate --to https://<host>        # pass <show-id> when multiple Shows exist; add --yes --json for non-interactive/JSON mode after approval
   podaerie check --delivery                             # pass --show <show-id> when multiple Shows exist
   ```
4. Report the verified custom feed URL (`https://<host>/<show-id>/feed.xml`). See [delivery-domains](https://github.com/simosako/podaerie/blob/main/docs/delivery-domains.md) and [migration-and-restore](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md#custom-domain-migration) for rollback or multi-Show details.

## Secret hygiene

- Never print, quote, log, or commit `ADMIN_TOKEN`, `PODAERIE_CLI_R2_*`, `PODAERIE_WORKER_R2_*`, `CLOUDFLARE_API_TOKEN`, or `ZONE_PURGE_TOKEN`.
- Never write secrets (including `ZONE_PURGE_TOKEN`) into `.podaerie/installation.json`, `.podaerie/config.toml`, `~/.config/podaerie/credentials.toml`, chat messages, or repository files.
- Use `podaerie auth list` (non-secret) to verify which profiles and credential keys exist.
- If setup fails partway through, report the exact failure (redacting any secrets) and created resource names instead of deleting buckets automatically; re-running `podaerie setup --update --workspace <dir> --custom-domain <host>` is idempotent for the same hostname. See [deployment](https://github.com/simosako/podaerie/blob/main/docs/deployment.md) for permission and manual fallback details.
