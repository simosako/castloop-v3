# Design

## Context

Castloop v0.6.0 uses Bun for CLI execution, `scripts/setup.ts`, `bun:test`, lockfile management (`bun.lock`), and compiling 137–159 MB standalone executables (`bun build --compile`). Meanwhile, Cloudflare's `cf` CLI (`cf@1.1.0`) is a Node.js program (`engines.node: "^22.23.0 || ^24.22.0 || ^26.12.0"`), so Node.js is already mandatory for setup and updates.

Source audit shows the Bun footprint is small:
- `packages/domain/src/`: **0** `Bun.*` references.
- `packages/cli/src/`: **16** `Bun.*` calls (`Bun.file(...).exists()`, `Bun.stdin.text()`, `Bun.file(...).slice(...)`, `Bun.sleep(...)`).
- `scripts/setup/`: `Bun.spawn`, `Bun.sleep`, `import.meta.dir`, `import.meta.main`.
- `scripts/live/cloud.ts`, `scripts/deployed-smoke.ts`, `packages/cli/integration/`: `Bun.*` helpers and one `bun:test` integration test.
- 27 test files import `bun:test` (while `packages/worker` and `packages/delivery` already use `vitest`).

## Goals / Non-Goals

**Goals:**
- Run the entire CLI, setup script, integration scripts, test suites, typechecks, and CI on Node.js + npm only.
- Produce a small, portable Node.js ESM CLI bundle (`dist/castloop.mjs`) with zero dependency on Bun single-file compilation.
- Keep `cf` strictly out of runtime `dependencies`, `optionalDependencies`, and `peerDependencies`.
- Preserve 100% compatibility with existing protocol 4, SQLite schema 4, TOML `schema_version = 1`, and workspace/credentials formats.

**Non-Goals:**
- Embedding pre-bundled Workers or adding `castloop setup` as a CLI subcommand (handled in Change 2: `prebuilt-worker-setup-cli`).
- Publishing to npm, changing `.github/workflows/release.yml`, or updating user-facing install guides/skills (handled in Change 3: `npm-distribution-and-docs`).
- Changing Worker runtime code, bindings, or Cloudflare API behavior.

## Decisions

### 1. Node.js API replacements
- `Bun.file(path).exists()` → shared helper `fileExists(path)` using `access(path)` from `node:fs/promises` (returning `false` only on `ENOENT` / `ENOTDIR`, rethrowing unexpected I/O errors so permission failures are not masked).
- `Bun.stdin.text()` → `text(process.stdin)` from `node:stream/consumers`.
- `Bun.sleep(ms)` → `setTimeout(ms)` from `node:timers/promises`.
- `Bun.file(path).slice(0, before.size, "application/octet-stream")` in `packages/cli/src/media.ts` → `parseFile(path, { duration: true, skipCovers: true })` (or `openAsBlob(path, { type: "application/octet-stream" })` from `node:fs` to preserve byte-only probing without trusting filename suffixes! **Crucial**: preserve the existing comment/invariant in `media.ts:143` — omitting the filename so `music-metadata` probes magic bytes even for misleading suffixes). Verify `openAsBlob` behavior on Node 22+ and large files; if `parseStream(createReadStream(path), { mimeType: undefined, size: before.size }, ...)` avoids loading large files into memory, prefer `parseStream` (closing stream cleanly on error/finish).
- `Bun.spawn(...)` in `scripts/setup/cloudflare.ts` and `scripts/live/` → `spawn` from `node:child_process` with explicit `timeout` / abort handling, matching `{ code, stdout, stderr }` and preserving secret redaction.
- `import.meta.dir` → `dirname(fileURLToPath(import.meta.url))` (compatible with both Node 22 and Node 24 without relying on newer flags).
- `import.meta.main` → `process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)` (works on Node 22.x and 24.x without version-gated `import.meta.main`).

### 2. CLI bundling strategy (`esbuild` → `dist/castloop.mjs`)
- Bundle `packages/cli/src/main.ts` with `esbuild` targeting `node22`, `format: "esm"`, `platform: "node"`, `outfile: "dist/castloop.mjs"`, banner `#!/usr/bin/env node`.
- Inline `@castloop/domain` (workspace package) and keep runtime npm dependencies external (`packages: "external"` or explicit externals for `@aws-sdk/*`, `commander`, `music-metadata`, `image-size`, `jpeg-js`, `pngjs` — **decision**: inline `@castloop/domain`, keep external npm runtime packages so native/CJS-interop packages behave cleanly under Node ESM, and ensure `dist/castloop.mjs` runs anywhere those dependencies are installed in Change 3).
- Check whether `music-metadata` / `jpeg-js` / `pngjs` / `@aws-sdk/*` bundle cleanly or work better external; `packages: "external"` + explicit bundling of `@castloop/domain` is the safest default because `esbuild` doesn't trip over dynamic requires in dependencies.

### 3. Test runner consolidation onto Vitest
- Reuse the already-installed `vitest` devDependency with a root/node `vitest.config.ts` (or dedicated `vitest.domain.config.ts`, `vitest.cli.config.ts`, `vitest.setup.config.ts`, keeping `packages/worker/vitest.config.ts` and `packages/delivery/vitest.config.ts` untouched).
- Mechanical migration from `import { ... } from "bun:test"` to `import { ... } from "vitest"`, checking any Bun-only assertions/mocks (`mock.module`, `spyOn`, `expect.toThrowError`, etc.).
- Keep CLI command tests invoking `node dist/castloop.mjs` (instead of `./dist/castloop`).

### 4. Package manager & TypeScript config
- Generate `package-lock.json` using npm workspaces and remove `bun.lock`.
- Replace `@types/bun` with `@types/node` in root `tsconfig.json` and `packages/cli/tsconfig.json`.
- Update `engines` in root `package.json` to `{ "node": "^22.23.0 || ^24.22.0 || >=26.12.0" }` (Wait: check whether `>=22.23.0` is cleaner and matches Node 22/24/26; `>=22.23.0` aligns cleanly with `cf` while avoiding blocking patch/minor bumps).
- Remove `bun run build:release` (`packages/cli/scripts/build.ts`) and its test (`packages/cli/test/build.test.ts`), replacing with `npm run build:cli` (and adding `scripts/build-cli.ts` or simple `esbuild` command executed via Node / `tsx`).
- Keep `cf` in `devDependencies` only — never in `dependencies`, `optionalDependencies`, or `peerDependencies`.

### 5. Running TypeScript scripts (`scripts/setup.ts`, `scripts/deployed-smoke.ts`, `packages/cli/integration/live.ts`)
- On Node 24.24.0 native type stripping works for erasable syntax, and `tsx` (or `esbuild` build step) supports all TS including parameter properties / enums if any exist. Use `tsx` (small devDependency) or compile scripts to JS via `esbuild` so Node 22 and Node 24 both run them identically without experimental flags.

## Risks / Trade-offs

- **Audio byte probing on Node.js (`media.ts`)** → Test MP3, M4A, ADTS AAC, corrupt-frame MP3, and misleading-extension files (e.g., `.mp3` containing PNG or MP4) to guarantee `parseStream` / `openAsBlob` behaves identically to `Bun.file().slice()`.
- **Subprocess timeout / exit handling (`cloudflare.ts`)** → Preserve `timeoutMs`, `stdin: "ignore"`, `stdout`/`stderr` capture, and secret redaction across macOS/Linux/Windows. Test explicitly in `scripts/setup/setup.test.ts`.
- **Breaking CI/release temporarily between Change 1 and Change 3** → Update `.github/workflows/ci.yml` in Change 1 so CI stays green on every commit. `.github/workflows/release.yml` is updated in Change 3 before tagging `v0.7.0`.

## Open Questions

- None blocking Change 1. (Package name for npm publishing — `castloop` vs scoped `@simosako/castloop` — is tracked in Change 3.)
