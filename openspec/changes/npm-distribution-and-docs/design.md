# Design

## Context

Changes 1 and 2 produce a Node.js-only CLI (`dist/castloop.mjs`) paired with pre-bundled Workers (`dist/workers/`), with `castloop setup` deploying via the user's globally installed `cf` CLI. To turn this into a smooth cross-platform v0.7.0 release, Castloop needs:
1. A clean publishable npm package definition (excluding `cf` from `dependencies`, `optionalDependencies`, and `peerDependencies`).
2. A single source of truth for the CLI version (`0.7.0`).
3. An automated release workflow publishing to npm with provenance instead of building OS-specific Bun binaries.
4. Updated English/Japanese documentation and lifecycle agent skills matching the npm-based workflow.

## Goals / Non-Goals

**Goals:**
- Reduce first-time setup to: install Node.js 22+, `npm install -g cf <package-name>`, `cf auth login`, `castloop setup`.
- Reduce updates across all OSes to: `npm install -g <package-name>@latest` and (when updating Workers) `castloop setup --update --workspace <dir>`.
- Reduce second-machine setup to: install Node.js 22+, `npm install -g <package-name>`, copy `.castloop/config.toml` and `credentials.toml`.
- Keep `cf` strictly outside `dependencies`, `optionalDependencies`, and `peerDependencies` (noting that npm v7+ auto-installs `peerDependencies`, which is why `peerDependencies` is also excluded).
- Preserve all security/confirmation gates in `skills/castloop-setup/SKILL.md`.

**Non-Goals:**
- Publishing Homebrew, Scoop, apt, or winget packages.
- Offering dual distribution (both npm and Bun binaries).
- Changing Castloop's runtime behavior, protocol 4, or SQLite schema 4.

## Decisions

### 1. Publish layout: root package vs. dedicated publishable package
- Because `dist/castloop.mjs` inlines `@castloop/domain` and keeps external runtime npm dependencies (`@aws-sdk/client-s3`, `@aws-sdk/lib-storage`, `commander`, `music-metadata`, `image-size`, `jpeg-js`, `pngjs`, plus any domain runtime deps like `@js-temporal/polyfill`, `fast-xml-parser`, `parse5`, `smol-toml`, `zod` if bundled vs external — verify exact runtime dependency closure!), publishing either:
  - **Option A (preferred if simple)**: Make the root `package.json` non-private? **Risk**: root also holds `devDependencies` (`cf`, `wrangler`, `vitest`) and monorepo workspace config — safe enough for npm pack because `files` allowlist and `devDependencies` are ignored on install, **but** publishing a clean generated/dedicated `packages/cli` manifest (or keeping root `private: true` and packing from `packages/cli` with its `dist/` copied in) avoids accidentally exposing workspace entries (`workspace:*`) in published `package.json`.
  - **Option B (recommended)**: Keep root `private: true` as the monorepo workspace root; bundle `dist/castloop.mjs` and `dist/workers/` into `packages/cli/dist/` (or a `dist/npm/` staging dir) and resolve all `@castloop/domain` imports inline so the published `package.json` has zero `workspace:*` references and zero `cf` / `wrangler` references in any dependency field.
- Verify with an isolated `npm pack` + `npm install -g <tarball>` smoke test in a temp prefix with no repository checkout and no `cf` installed.

### 2. Excluding `cf` cleanly
- Do **not** add `cf` to `dependencies`, `optionalDependencies`, or `peerDependencies`.
- Document `npm install -g cf` as a prerequisite in `README`, `README_ja.md`, `docs/installation*.md`, and `skills/castloop-setup/SKILL.md`, and rely on `castloop setup`'s `checkCfPrerequisite()` to give clear guidance if missing.

### 3. Release workflow (`.github/workflows/release.yml`)
- Trigger on `v*` tag push.
- Single `ubuntu-latest` job using `actions/setup-node@v4` (Node 24, `registry-url: https://registry.npmjs.org/`).
- Steps: `npm ci` → run tests (`test:domain`, `test:cli`, `test:setup`, `test:workers`) & `typecheck` → `build:cli` (includes `build:workers`) → verify tag version matches `package.json` version → `npm pack` + isolated smoke test (`castloop --version`, `castloop setup --help`) → `npm publish --provenance --access public` (using GitHub Actions OIDC Trusted Publishing, `id-token: write`, no long-lived `NPM_TOKEN` secret once configured on npmjs.com) → create/update GitHub Release with `--generate-notes` (no binary uploads or `SHA256SUMS`).

### 4. Version single source of truth
- Read the CLI version from the bundled `package.json` (or inject at build time via `esbuild` `define` from `package.json`'s `version`), updating both to `0.7.0` and updating `packages/cli/test/commands.test.ts`.

### 5. Documentation & skills updates
- Simplify prerequisites in `docs/installation.md` and `docs/installation_ja.md` to Node.js 22+, `cf`, and `<package-name>` (removing `git`, `bun`, `python3`, `curl`, and the obsolete manual Wrangler installation walkthrough; architecture and permission references stay in `docs/deployment.md`).
- Update `README.md`, `README_ja.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/release-notes.md` (add `v0.7.0` section, upgrade instructions from `v0.6.0`), `AGENTS.md` (update release/test commands from `bun run` to `npm run`), and `skills/castloop-setup/SKILL.md` (plus verify no stale `bun run setup` / `SHA256SUMS` references remain in other `skills/`).

## Risks / Trade-offs

- **Unresolved npm package name availability** → Cannot publish until confirmed on npmjs.com (see Open Questions).
- **Bundle external vs. inline dependencies** → Verify with `npm pack` + install into a clean directory with `NODE_PATH` empty so missing transitive deps (`@castloop/domain` deps like `zod`, `smol-toml`, `fast-xml-parser`, `parse5`, `@js-temporal/polyfill`) are caught before release.
- **First-time npm Trusted Publishing setup** → The maintainer must configure the npm package's Trusted Publisher settings on npmjs.com (GitHub repo, workflow filename `release.yml`) before the first tag release publishes automatically.

## Open Questions

- **npm package name**: Prefer unscoped `castloop`; verify availability on npmjs.com in Task 1.1 (fall back to a scoped name such as `@simosako/castloop` only if `castloop` is unavailable).
- **Manual Wrangler install docs**: Decided — Wrangler is not required for users in v0.7.0 (it remains a repo `devDependency` only for `wrangler types`, `verify:bundles`, and `@cloudflare/vitest-plugin` config). Remove the manual Wrangler install walkthrough from `docs/installation*.md` and keep architecture/permission reference details in `docs/deployment.md`.
