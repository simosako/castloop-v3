# Proposal

## Why

With Node.js as the sole runtime (Change 1) and integrated pre-bundled Worker setup (Change 2), OS-specific Bun binaries, `SHA256SUMS` manual downloads, `git clone`, and `bun install` are no longer needed. Furthermore, checking npmjs.com revealed that the unscoped package name `castloop` is already taken by an unrelated package (`castloop@0.1.0`). Rather than shipping under a scoped fallback, the maintainer has chosen to rebrand the product cleanly to **PodAerie** (npm package `podaerie`, CLI command `podaerie` with shorthand alias `podae`, GitHub repository `simosako/podaerie`), including internal identifiers, skills, and active documentation, since there are no existing external users requiring backward compatibility.

Publishing **PodAerie** as an unscoped npm package gives administrators a single cross-platform install and update command (`npm install -g cf podaerie`), replaces the multi-OS binary release pipeline, and aligns all guides and lifecycle agent skills with the new v0.7.0 workflow.

## What Changes

- **BREAKING (Rebrand to PodAerie)**:
  - Rename the product from **Castloop** to **PodAerie**, the npm package to `podaerie`, the CLI commands to `podaerie` and shorthand alias `podae` (`bin: { "podaerie": "./dist/podaerie.mjs", "podae": "./dist/podaerie.mjs" }`), and the GitHub repository from `simosako/castloop-v3` to `simosako/podaerie`.
  - Update internal identifiers consistently to `podaerie` / `PodAerie` / `PODAERIE_*`:
    - HTTP protocol header: `PodAerie-Protocol` (protocol 4).
    - Local workspace metadata directory and defaults: `.podaerie/` (default setup workspace `~/podaerie-workspace`).
    - XDG credentials path: `~/.config/podaerie/credentials.toml` (or `$XDG_CONFIG_HOME/podaerie/credentials.toml`).
    - Environment variables and Worker secrets: `PODAERIE_PROFILE`, `PODAERIE_ADMIN_TOKEN`, `PODAERIE_CLI_R2_ACCESS_KEY_ID`, `PODAERIE_CLI_R2_SECRET_ACCESS_KEY`, `PODAERIE_WORKER_R2_ACCESS_KEY_ID`, `PODAERIE_WORKER_R2_SECRET_ACCESS_KEY`, `PODAERIE_REDIRECT_ZONE_ID`, `PODAERIE_REDIRECT_API_TOKEN`.
    - Cloudflare rule references and Worker/R2 defaults: `podaerie_cache_<prefix>`, `podaerie_<show>`, `podaerie-management`, `podaerie-delivery`, `podaerie-copier`, build manifest `producer: "podaerie"`, RSS `<generator>PodAerie</generator>`, email notifications.
    - Internal monorepo workspace scope: `@podaerie/*` (`@podaerie/domain`, `@podaerie/cli`, `@podaerie/worker`, `@podaerie/delivery`).
  - Preserve historical records as-is (git history, archived OpenSpec changes, past verification records in `docs/verification.md`, `docs/designs/working-notes/`, `docs/designs/reviews/`, and pre-v0.7.0 release notes).
- **BREAKING (Distribution)**: Retire OS-specific standalone binary releases (`castloop-linux-x64`, `castloop-darwin-arm64`, `castloop-windows-x64.exe`, `SHA256SUMS`) and distribute PodAerie exclusively via **npm**.
- Configure the published npm package manifest (`name: "podaerie"`, `version: "0.7.0"`, single version source read by `podaerie --version` / `podae --version`, `bin: { "podaerie": "./dist/podaerie.mjs", "podae": "./dist/podaerie.mjs" }`, `files: ["dist/podaerie.mjs", "dist/workers/**", "README.md", "LICENSE"]`, `engines.node: ">=22.23.0"`, repository/license/description metadata, and pinned semver runtime dependency ranges with zero `workspace:*` references).
- Explicitly exclude `cf` and `wrangler` from runtime `dependencies`, `optionalDependencies`, and `peerDependencies` (so npm never auto-installs or bundles them); users install `cf` globally themselves (`npm install -g cf`).
- Replace `.github/workflows/release.yml` with an npm release workflow: clean build, `npm pack` isolated-directory smoke test (`podaerie --version`, `podae --version`, `podaerie setup --help`, dry-run check without repo checkout), npm publish with **OIDC Trusted Publishing and Provenance**, and GitHub Release creation.
- Rename `skills/castloop*` to `skills/podaerie*` (`podaerie`, `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`) and update user-facing documentation (`README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/getting-started.md`, `docs/getting-started_ja.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/migration-and-restore.md`, `docs/release-notes.md`), `AGENTS.md`, and lifecycle agent skills to describe the PodAerie Node.js + npm workflow and remove obsolete Wrangler/Bun manual installation steps.
- Rename the GitHub repository (`simosako/castloop-v3` -> `simosako/podaerie`) and update the local `origin` remote URL.

## Capabilities

### New Capabilities
- `cli-distribution`: Defines the `podaerie` npm package structure (exposing `podaerie` and `podae`), single-version source (`0.7.0`), PodAerie internal identifier consistency, `cf`/`wrangler` exclusion from runtime/peer/optional dependencies, isolated `npm pack` smoke verification, and npm Trusted Publishing release workflow replacing Bun binaries.

### Modified Capabilities
- `agent-skills`: Renames the lifecycle skills to `skills/podaerie*` (`podaerie`, `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`) and updates `podaerie-setup` (and cross-references across all skills) to instruct agents to install/update via `npm install -g cf podaerie`, run `cf auth login`, and execute `podaerie setup` (or `podae setup`) without `git clone`, `bun`, or `bun run build:cli`.

## Impact

- **Codebase & Identifiers**: `package.json`, `packages/{domain,cli,worker,delivery}/**`, `scripts/**`, `dist/podaerie.mjs`, `dist/workers/**`, `dist/npm/**`.
- **Packaging & Release**: `scripts/stage-npm-package.mjs`, `.github/workflows/release.yml`, GitHub repository `simosako/podaerie`.
- **Docs & Skills**: `README.md`, `README_ja.md`, `docs/installation*.md`, `docs/getting-started*.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains*.md`, `docs/migration-and-restore.md`, `docs/release-notes.md`, `AGENTS.md`, `skills/podaerie*/SKILL.md`.
- **Compatibility**: Because there are no existing external users, v0.7.0 intentionally breaks wire/storage/env/workspace compatibility with pre-v0.7.0 Castloop installations (`Castloop-Protocol` -> `PodAerie-Protocol`, `.castloop/` -> `.podaerie/`, `~/.config/castloop/` -> `~/.config/podaerie/`, `CASTLOOP_*` -> `PODAERIE_*`). Protocol version remains 4, SQLite schema remains 4, and editable TOML `schema_version` remains 1.
