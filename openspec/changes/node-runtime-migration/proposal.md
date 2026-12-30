# Proposal

## Why

Castloop currently requires both Bun (for running the CLI/setup scripts, tests, and compiling standalone binaries) and Node.js 22+ (required by Cloudflare's `cf` CLI). Because `cf` is mandatory for Cloudflare authentication and deployment and must not be reimplemented inside Castloop, consolidating onto Node.js eliminates the duplicate runtime, removes five-target Bun binary cross-compilation overhead, and prepares the repository for unified npm distribution in v0.7.0.

## What Changes

- **BREAKING**: Drop Bun as a required runtime/toolchain and stop building Bun standalone single-file executables (`bun build --compile` / `packages/cli/scripts/build.ts` / `dist/castloop-*`).
- Standardize the repository on **Node.js** (`>=22.23.0` / verified on `24.24.0`, matching `cf`'s supported Node majors) and **npm** (`package-lock.json` replacing `bun.lock` and npm workspaces replacing Bun workspaces).
- Replace the small set of Bun-specific runtime calls in `packages/cli/src/`, `scripts/setup/`, `scripts/live/`, `scripts/deployed-smoke.ts`, and `packages/cli/integration/` with standard Node.js APIs (`node:fs/promises`, `node:stream/consumers`, `node:child_process`, `node:timers/promises`, `node:url`/`import.meta.dirname`). `packages/domain/src/` already has zero Bun API calls.
- Migrate all test suites from `bun:test` (27 test files across `packages/domain/test`, `packages/cli/test`, `scripts/setup`, and `packages/cli/integration`) to **Vitest**, matching `packages/worker` and `packages/delivery`.
- Build the CLI into a self-contained Node.js ESM bundle (`dist/castloop.mjs` with `#!/usr/bin/env node`) that inlines `@castloop/domain` so it runs cleanly under Node.js without workspace symlinks.
- Keep `cf` strictly out of runtime `dependencies` (it remains a `devDependency` for repository tests/scripts only).
- Update `tsconfig.json`, package tsconfigs, `package.json` scripts, and `.github/workflows/ci.yml` to run entirely on Node.js + npm.
- Keep protocol 4, SQLite schema 4, editable TOML `schema_version = 1`, and the 3-Worker architecture unchanged.

## Capabilities

### New Capabilities
- `cli-runtime`: Defines the Node.js runtime contract, self-contained Node ESM CLI build, npm workspace toolchain, and single test-runner baseline after retiring Bun runtime APIs and Bun standalone executables.

### Modified Capabilities
<!-- No existing spec requirements change in this foundational runtime migration. Setup integration (`installation-setup`) and npm packaging/docs (`cli-distribution`, `agent-skills`) are covered in the subsequent v0.7.0 changes. -->

## Impact

- **Code**: `packages/cli/src/` (16 `Bun.*` call sites across `create.ts`, `import-upload.ts`, `import-verify.ts`, `import.ts`, `main.ts`, `management.ts`, `media.ts`, `redirect.ts`), `scripts/setup/cloudflare.ts`, `scripts/setup/custom-domain.ts`, `scripts/setup.ts`, `scripts/live/cloud.ts`, `scripts/deployed-smoke.ts`, `packages/cli/integration/`.
- **Tests**: 27 files currently importing `bun:test` migrated to `vitest`; `packages/cli/test/build.test.ts` updated or retired alongside `packages/cli/scripts/build.ts`.
- **Tooling & CI**: `package.json`, `package-lock.json` (replacing `bun.lock`), `tsconfig.json`, `packages/cli/tsconfig.json`, `.github/workflows/ci.yml`.
- **Dependencies**: Remove Bun-only types (`@types/bun`), add `@types/node` and an ESM bundler (`esbuild`) as `devDependencies` (reusing `vitest` already installed). `cf` stays in `devDependencies` only—never in runtime `dependencies`.
- **Compatibility**: Existing v0.6.0 Cloudflare installations, protocol 4, SQLite schema 4, TOML `schema_version = 1`, and credentials/workspace formats remain completely compatible.
