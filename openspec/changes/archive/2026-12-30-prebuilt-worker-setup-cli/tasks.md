# Tasks

## 1. Verify `cf deploy --prebuilt` compatibility (spike gate)

- [x] 1.1 Inspect `@cloudflare/build-output-utils` / `cf@1.1.0` Build Output Specification expectations and test `cf deploy --prebuilt --no-provision --dry-run` on minimal generated outputs for `placeholder`, `copier`, `management` (including `ShowDO` SQLite migration, `Notifier`, `DELIVERY_SERVICE`, `COPIER`, R2 bindings, optional `EMAIL` `destination_address`, and `--secrets-file`), and `delivery` (`cache.enabled`, `ROUTING`, R2 binding). Record the exact verified schema in `design.md` (or stop and consult the user if any required binding is unsupported).

## 2. Pre-bundled Worker build pipeline

- [x] 2.1 Implement the Worker build script (`npm run build:workers`) emitting self-contained `dist/workers/{placeholder,copier,management,delivery}.mjs` and `dist/workers/manifest.json` (reading `compatibility_date` and metadata from the three `wrangler*.jsonc` files). Verify all four bundles build cleanly and statically export the expected symbols (`default`, plus `ShowDO`, `Notifier`, `Routing` for `management`).
- [x] 2.2 Add a parity test verifying `dist/workers/manifest.json` and the runtime Build Output generator stay aligned with `packages/worker/wrangler.jsonc`, `packages/worker/wrangler.copier.jsonc`, and `packages/delivery/wrangler.jsonc` (replacing the `cloudflare.config.ts.template` parity check). Verify `npm run test:setup` passes.

## 3. Refactor deployment & integrate `castloop setup`

- [x] 3.1 Move/share `scripts/setup/` into `packages/cli/src/setup/`, update `cloudflare.ts` to write prebuilt Build Output Specification files from `dist/workers/` (removing `node_modules/wrangler` / `node_modules/cf` symlinks and `cloudflare.config.ts.template`), resolve `cf` from `PATH` with repo-local fallback only inside a dev checkout, and keep temporary `0600` secret file cleanup and secret redaction intact. Verify unit tests cover prebuilt staging, secret cleanup on error, and custom-domain / `--update` flows.
- [x] 3.2 Add `checkCfPrerequisite()` to `castloop setup` (verifying `cf` is executable on `PATH` and Node.js satisfies `>=22.23.0`, skipping `--help`, never auto-installing `cf` or affecting day-2 commands). Verify unit tests cover missing `cf` and day-2 independence.
- [x] 3.3 Register `castloop setup` in `packages/cli/src/main.ts`, update `npm run build:cli` to also run `build:workers` (and point `npm run setup` at the unified CLI), rebuild `dist/`, and run `node dist/castloop.mjs setup --help` and `--dry-run` from `/tmp` (outside the repository checkout).

## 4. End-to-end verification

- [x] 4.1 Run all local checks (`npm run typecheck`, `npm run build:cli`, `npm run test:domain`, `npm run test:cli`, `npm run test:setup`, `npm run test:workers`, `npm run verify:bundles`) and verify `dist/castloop.mjs setup` succeeds in `--dry-run` mode from an isolated temp directory with no repo checkout and no local `node_modules`.
- [x] 4.2 Run a disposable Cloudflare end-to-end rehearsal using `node /path/to/dist/castloop.mjs setup` from outside the repo (using globally installed `cf`, verifying create, `--custom-domain`, `castloop check --delivery`, idempotent `--update`, and full resource cleanup) and record results in `docs/verification.md`.

## Workflow follow-up

- Review and archive `prebuilt-worker-setup-cli` before starting `npm-distribution-and-docs`.
