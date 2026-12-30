# Tasks

## 1. Package manager, TypeScript, and build baseline

- [ ] 1.1 Switch root `package.json` from Bun scripts/types to Node.js/npm (`engines.node: ">=22.23.0"`, remove `@types/bun`, add `@types/node`, `esbuild`, and `tsx` to `devDependencies`, keep `cf` strictly in `devDependencies` only), generate `package-lock.json` via `npm install`, remove `bun.lock`, and verify `npm ci` succeeds with zero `cf` entries in runtime `dependencies`/`optionalDependencies`/`peerDependencies`.
- [ ] 1.2 Update `tsconfig.json` and `packages/cli/tsconfig.json` from `"types": ["bun"]` to `"types": ["node"]` and update `package.json` scripts (`typecheck`, `types:worker`, `types:packages`, `verify:bundles`, `build:cli`, `test:*`, `setup`, `test:live`, `verify:deployed`) to invoke npm/Node tools cleanly. Verify `npm run types:worker` completes.
- [ ] 1.3 Add the Node.js ESM CLI build (`dist/castloop.mjs` with `#!/usr/bin/env node`, bundling `@castloop/domain` and keeping external npm packages external), remove `packages/cli/scripts/build.ts` and `packages/cli/test/build.test.ts`, and verify `npm run build:cli && node dist/castloop.mjs --version` prints `0.6.0` (version bump to `0.7.0` happens in Change 3).

## 2. Replace Bun runtime APIs in CLI and scripts

- [ ] 2.1 Replace all `Bun.*` calls in `packages/cli/src/` (`create.ts`, `import-upload.ts`, `import-verify.ts`, `import.ts`, `main.ts`, `management.ts`, `media.ts`, `redirect.ts`) with standard Node.js APIs (shared `fileExists` helper using `node:fs/promises`, `text(process.stdin)` from `node:stream/consumers`, `setTimeout` from `node:timers/promises`, and byte-only stream/blob audio probing in `media.ts` preserving misleading-extension rejection). Verify `git grep -n "Bun\." packages/cli/src/ packages/domain/src/` returns zero matches.
- [ ] 2.2 Replace `Bun.spawn`, `Bun.sleep`, `import.meta.dir`, and `import.meta.main` in `scripts/setup.ts`, `scripts/setup/cloudflare.ts`, `scripts/setup/custom-domain.ts`, `scripts/live/cloud.ts`, `scripts/deployed-smoke.ts`, `packages/cli/integration/live.ts`, and `packages/cli/integration/live-recovery.ts` with standard Node.js equivalents preserving timeout, signal, and secret-redaction behavior. Verify `git grep -n "Bun\." scripts/ packages/cli/integration/` returns zero matches (excluding any historical notes outside code).

## 3. Migrate test suites to Vitest

- [ ] 3.1 Add Vitest config(s) for `domain`, `cli`, `setup`, and `local-integration` tests (keeping `packages/worker/vitest.config.ts` and `packages/delivery/vitest.config.ts` intact) and migrate all 27 `bun:test` files to `vitest`. Verify `git grep -l "bun:test" packages/ scripts/` returns zero matches.
- [ ] 3.2 Update CLI test harness (`packages/cli/test/`) to invoke `node dist/castloop.mjs` and verify `npm run test:domain && npm run test:cli && npm run test:setup && npm run test:workers` all pass under Node.js (including misleading-extension and corrupt-frame audio tests in `packages/cli/test/media.test.ts` and subprocess/timeout tests in `scripts/setup/setup.test.ts`).

## 4. CI and verification

- [ ] 4.1 Update `.github/workflows/ci.yml` to use `actions/setup-node@v4` (Node 24, plus optional Node 22 matrix check if fast), `npm ci`, and npm test/typecheck/build/bundle commands without `oven-sh/setup-bun`. Verify the YAML syntax and commands locally.
- [ ] 4.2 Run the full local verification gate on Node.js (`npm run typecheck`, `npm run build:cli`, `npm run test:domain`, `npm run test:cli`, `npm run test:setup`, `npm run test:workers`, `npm run verify:bundles`, and `node dist/castloop.mjs --version` invoked from `/tmp`) and confirm zero remaining Bun runtime dependencies.

## Workflow follow-up

- Review and archive `node-runtime-migration` after CI passes before starting `prebuilt-worker-setup-cli`.
