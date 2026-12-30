# Proposal

## Why

Even after migrating off Bun to Node.js, v0.6.0 setup still expects the administrator to `git clone` the repository, install dependencies, and run `bun run setup` from source—and `scripts/setup/cloudflare.ts` relies on local `node_modules/wrangler` and `node_modules/cf` symlinks to build Worker TypeScript sources during deployment. Integrating setup into `castloop setup` and shipping pre-bundled Worker artifacts eliminates `git`, repository checkouts, and local `wrangler` dependencies from user setup while keeping Cloudflare operations strictly delegated to the user's globally installed `cf` CLI.

## What Changes

- Integrate the setup and update workflow from `scripts/setup/` into the main CLI as **`castloop setup`** (preserving all existing flags: `--prefix`, `--account-id`, `--custom-domain`, `--zone-id`, `--workspace`, `--manual-r2-keys`, `--dry-run`, `--update`, `--force`).
- Pre-bundle the three Castloop Workers (`management`, `delivery`, `copier`) and the minimal HTTP `404` `placeholder` Worker at repository build time into self-contained ESM artifacts shipped alongside `dist/castloop.mjs` (preserving protocol 4, SQLite schema 4, `ShowDO` SQLite migration, `Notifier`/`Routing` exports, `compatibility_date`, and all bindings).
- Replace the source-directory `node_modules/wrangler` / `node_modules/cf` symlink deployment flow with **`cf deploy --prebuilt --no-provision`** using runtime-generated Build Output Specification files populated with the installation's names, account ID, runtime vars, and temporary `0600` `--secrets-file`.
- Add a startup prerequisite check in `castloop setup` verifying `node` (`>=22.23.0`) and globally installed `cf` availability on `PATH`, emitting copy-pasteable installation guidance (`npm install -g cf`) on failure without auto-installing `cf` or reimplementing Cloudflare auth.
- Keep `cf` strictly out of runtime `dependencies`, `optionalDependencies`, and `peerDependencies`.
- Keep all existing setup guarantees intact: collision detection, `r2.dev` disabled check, 7-day incomplete-multipart lifecycle rule, automatic least-privilege R2 S3 tokens with `--manual-r2-keys` fallback, `--custom-domain` preflight/attachment/Cache Rule/`ZONE_PURGE_TOKEN`, `401`/`200` verification with transient route-propagation retries, secret redaction, and per-profile `credentials.toml` (`0600`).

## Capabilities

### New Capabilities
<!-- Extends the existing installation-setup capability; no new capability directory is needed. -->

### Modified Capabilities
- `installation-setup`: Adds requirements for invoking setup as `castloop setup` without a repository checkout, deploying pre-bundled Workers via globally installed `cf` (`--prebuilt --no-provision`) without local `wrangler`, and verifying `cf` / Node.js prerequisites before mutating Cloudflare or local files.

## Impact

- **Code**: `packages/cli/src/main.ts` (register `castloop setup` subcommand), `scripts/setup/*` (shared or moved into `packages/cli/src/setup/*`, keeping `npm run setup` as a thin alias if desired for repo developers), `scripts/setup/cloudflare.ts` (replace `withStagingDirectory` wrangler/cf symlinks with prebuilt Build Output writer + `cf` executable resolution from `PATH` with local dev fallback), new build script generating pre-bundled Worker artifacts under `dist/workers/`.
- **Dependencies**: Zero new runtime dependencies. `cf` and `wrangler` stay strictly in `devDependencies` only (never runtime `dependencies`, `optionalDependencies`, or `peerDependencies`).
- **Tests**: Unit tests covering prebuilt Build Output manifest parity with `packages/worker/wrangler*.jsonc` and `packages/delivery/wrangler.jsonc`, `cf` / Node preflight errors, and `castloop setup` CLI option wiring; live Cloudflare rehearsal verifying `cf deploy --prebuilt --no-provision` end-to-end (create, custom domain, idempotent `--update`, cleanup).
- **Compatibility**: Existing v0.6.0 Cloudflare installations, protocol 4, SQLite schema 4, `.castloop/installation.json`, `.castloop/config.toml`, and `credentials.toml` profiles remain fully compatible.
