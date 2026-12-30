# Design

## Context

In Change 1 (`node-runtime-migration`), Castloop runs solely on Node.js (`>=22.23.0`) with `dist/castloop.mjs` as the CLI entry point. However, `scripts/setup/cloudflare.ts` currently:
1. Resolves `REPO_ROOT` and reads `packages/worker/wrangler*.jsonc`, `packages/delivery/wrangler.jsonc`, and TypeScript source entry points (`packages/worker/src/index`, `packages/worker/src/copier`, `packages/delivery/src/index`).
2. Symlinks `node_modules/wrangler` and `node_modules/cf` into a temp staging directory and writes `cloudflare.config.ts` importing `cf/config`.
3. Runs `cf deploy --no-provision` (which delegates Worker bundling to `wrangler`).

Inspection of `cf@1.1.0` (`node_modules/cf/dist/command-DMSUbsfC.mjs` and `cf deploy --help`) shows `cf deploy` natively supports `--prebuilt` ("Deploy existing Build Output Specification files without building"). By pre-bundling the three Workers at release/build time and emitting Build Output Specification files at setup time, Castloop can run `castloop setup` from anywhere using only the user's globally installed `cf` CLI.

## Goals / Non-Goals

**Goals:**
- Expose `castloop setup` as a first-class subcommand of the CLI.
- Ship pre-bundled Worker artifacts (`dist/workers/`) built alongside `dist/castloop.mjs` so CLI and Workers always share the exact same version.
- Deploy via globally installed `cf deploy --prebuilt --no-provision` with zero requirement for `git`, a repository checkout, `node_modules/wrangler`, or `cf` in runtime `dependencies`.
- Fail fast with clear guidance if `cf` is missing from `PATH` (while keeping all day-2 `castloop` commands independent of `cf`).

**Non-Goals:**
- Configuring npm package publishing, `.github/workflows/release.yml`, or user documentation/skills (handled in Change 3: `npm-distribution-and-docs`).
- Replacing `cf` authentication or calling Cloudflare REST APIs directly from Castloop setup.
- Changing the 3-Worker architecture, protocol 4, SQLite schema 4, or existing `castloop setup` flags/behavior.

## Decisions

### 1. Pre-bundle Workers at build time (`scripts/build-workers.ts` → `dist/workers/`)
- Bundle four minimal self-contained ESM artifacts with `esbuild` (`platform: "browser"` / `"neutral"`, `target: "es2022"`, `format: "esm"`, `external: ["cloudflare:workers"]` plus any `node:*` built-ins marked external as required by Workers `nodejs_compat` if used):
  - `dist/workers/placeholder.mjs` (minimal HTTP `404` Worker)
  - `dist/workers/copier.mjs` (from `packages/worker/src/copier.ts`)
  - `dist/workers/management.mjs` (from `packages/worker/src/index.ts`, preserving exports `default`, `ShowDO`, `Notifier`, `Routing`)
  - `dist/workers/delivery.mjs` (from `packages/delivery/src/index.ts`)
- Also emit `dist/workers/manifest.json` containing the non-secret build metadata extracted from `packages/worker/wrangler.jsonc`, `packages/worker/wrangler.copier.jsonc`, and `packages/delivery/wrangler.jsonc` (`compatibility_date`, `compatibility_flags` if any, Worker role export metadata, version).
- Add a parity test confirming `dist/workers/manifest.json` and the generated Build Output config match all three `wrangler*.jsonc` files (and the previous `cloudflare.config.ts.template`).

### 2. Spike & verify `cf deploy --prebuilt --no-provision` first
- Before refactoring all of `scripts/setup/cloudflare.ts`, verify the exact Build Output Specification schema that `cf@1.1.0` reads via `readBuildOutput()` (`@cloudflare/build-output-utils`).
- Confirm `--prebuilt --no-provision` works with:
  - `management`: Durable Object SQLite export/migration (`ShowDO`), `Notifier` self-service binding, `DELIVERY_SERVICE`, `COPIER`, two R2 bindings, plain-text vars, `ADMIN_TOKEN` / optional `ZONE_PURGE_TOKEN` via `--secrets-file`, optional `EMAIL` `send_email` binding with `destination_address`, `observability: { enabled: true }`, `workersDev: true`, `previewUrls: false`.
  - `copier`: `workersDev: false`, `previewUrls: false`, plain-text vars, copier R2 secrets via `--secrets-file`.
  - `delivery`: `cache: { enabled: true }`, `DELIVERY_BUCKET` R2 binding, `ROUTING` service binding, `workersDev: true`, `previewUrls: false`.
  - `placeholder`: route-free/initial 404 Worker matching final Worker name.
- **Fallback plan if a specific `--prebuilt` edge case is unsupported in `cf@1.1.0`**: document the exact gap immediately and pause to decide with the user (e.g., upgrading `cf` requirement or keeping a minimal `cf/config` runner with clear guidance) before proceeding — do not silently add `cf` or `wrangler` to `dependencies`.

### 3. `cf` resolution & preflight guard
- Update `resolveCfExecutable()` to resolve `cf` from `PATH` first (when invoked via `castloop setup` outside the repo) and fall back to repository `node_modules/.bin/cf` only when running inside a development checkout (or via an explicit test override).
- Add `checkCfPrerequisite()` at the start of `castloop setup` (skipped on `--help`): execute `cf --version`, report a clear error with `npm install -g cf` if missing (`ENOENT`) or broken, and never run `npm install` automatically.
- Ensure day-2 CLI commands never call `checkCfPrerequisite()` or import `cloudflare.ts` eagerly.

### 4. Subcommand integration & Commander wiring
- Register `castloop setup` in `packages/cli/src/main.ts` passing raw setup args (or mirroring every flag in Commander with `.allowUnknownOption(false)`) to the shared setup module (`packages/cli/src/setup/`).
- Keep `npm run setup` in the root `package.json` calling `node dist/castloop.mjs setup` (or `tsx packages/cli/src/main.ts setup`) so repo developers have one implementation path.
- Ensure `dist/castloop.mjs` locates `dist/workers/` via `join(dirname(fileURLToPath(import.meta.url)), "workers")`, which works identically from the repo and from an installed npm package.

### 5. `npm` safety
- Keep `dist/castloop.mjs` and `dist/workers/` free of any runtime dependency on `cf` or `wrangler`.

## Risks / Trade-offs

- **Build Output Specification format churn across `cf` versions** → Pin and verify against `cf@1.1.0` with a parity test and a live disposable Cloudflare run (`--dry-run`, create, custom domain, `--update`, cleanup). Print the detected `cf` version on deployment errors.
- **Worker bundle drift (missing `ShowDO` / `Notifier` / `Routing` exports or `compatibility_flags`)** → Check bundle exports statically in unit tests right after `build:workers`, and run existing Worker/integration tests against the deployment contract.
- **Secrets in staging directory** → Preserve `0600` mode, `flag: "wx"`, `finally` unlink, and `rm(stagingDir, { recursive: true, force: true })` exactly as in `scripts/setup/cloudflare.ts`.

## Open Questions

- Resolved in Task 1.1: Verified `cf@1.1.0 deploy --prebuilt --no-provision --dry-run` against `.cloudflare/output/v1/`:
  - Root `config.json`: `{ producer: { name: "castloop", version }, settings: { accountId }, buildContext: { isPreview: false } }`
  - Worker dir: `.cloudflare/output/v1/workers/default/{worker.config.json,bundle/<role>.mjs}`
  - `manifest`: `{ type: "complete", mainModule: "<role>.mjs", modules: { "<role>.mjs": { type: "esm" } } }`
  - Bindings verified: `text` (`{ type: "text", value }`), `secret` (`{ type: "secret" }`), `r2` (`{ type: "r2", name }`), `worker` (`{ type: "worker", worker, exportName? }`), `durable-object` (`{ type: "durable-object", worker, exportName }`), `send-email` (`{ type: "send-email", destinationAddress }`), `exports.ShowDO` (`{ type: "durable-object", storage: "sqlite" }`), `cache: { enabled: true }`, `observability: { enabled: true }`, `workersDev`, `previewUrls: false`.
  - esbuild settings verified for self-contained Worker ESM bundles: `bundle: true, format: "esm", platform: "neutral", target: "es2022", mainFields: ["browser", "module", "main"], conditions: ["workerd", "worker", "browser"], external: ["cloudflare:workers", "node:*"]`.
