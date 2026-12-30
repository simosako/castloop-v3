# Proposal

## Why

With Node.js as the sole runtime (Change 1) and `castloop setup` shipping pre-bundled Workers (Change 2), Castloop no longer needs OS-specific Bun binaries, `SHA256SUMS` manual downloads, `git clone`, or `bun install`. Publishing Castloop as an npm package gives administrators a single cross-platform install and update command (`npm install -g` / `npm update -g`), replaces the multi-OS binary release pipeline, and aligns all guides and lifecycle agent skills with the new v0.7.0 workflow.

## What Changes

- **BREAKING**: Retire OS-specific standalone binary releases (`castloop-linux-x64`, `castloop-darwin-arm64`, `castloop-windows-x64.exe`, `SHA256SUMS`) and distribute Castloop exclusively via **npm**.
- Configure the published npm package manifest (`version: "0.7.0"`, single version source read by `castloop --version`, `bin: { "castloop": "dist/castloop.mjs" }`, `files: ["dist/castloop.mjs", "dist/workers/**", "README.md", "LICENSE"]`, `engines.node: ">=22.23.0"`, repository/license/description metadata).
- Explicitly exclude `cf` from runtime `dependencies`, `optionalDependencies`, and `peerDependencies` (so npm never auto-installs or bundles `cf`); users install `cf` globally themselves (`npm install -g cf`).
- Replace `.github/workflows/release.yml` with an npm release workflow: clean build, `npm pack` isolated-directory smoke test (`castloop --version`, `castloop setup --help`, dry-run check without repo checkout), npm publish with **OIDC Trusted Publishing and Provenance**, and GitHub Release creation.
- Update user-facing documentation (`README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/release-notes.md`), `AGENTS.md`, and lifecycle agent skills (`skills/castloop-setup/SKILL.md` and related links) to describe the Node.js + npm workflow and separate optional Wrangler manual instructions (`python3`, `curl`) from standard setup prerequisites.
- Keep protocol 4, SQLite schema 4, editable TOML `schema_version = 1`, and existing v0.6.0 Cloudflare installations fully compatible.

## Capabilities

### New Capabilities
- `cli-distribution`: Defines the npm package structure, single-version source (`0.7.0`), `cf` exclusion from runtime/peer/optional dependencies, isolated `npm pack` smoke verification, and npm Trusted Publishing release workflow replacing Bun binaries.

### Modified Capabilities
- `agent-skills`: Updates `castloop-setup` (and cross-references across lifecycle skills) to instruct agents to install/update via `npm install -g cf` and `npm install -g <castloop-pkg>`, run `cf auth login`, and execute `castloop setup` without `git clone`, `bun`, or `bun run build:cli`.

## Impact

- **Packaging & Release**: `package.json` (and published package layout if separate or root), `packages/cli/src/main.ts` (read version from package metadata), `.github/workflows/release.yml`.
- **Docs & Skills**: `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/release-notes.md`, `AGENTS.md`, `skills/castloop-setup/SKILL.md` (and any `bun`/`SHA256SUMS` mentions in `skills/castloop*/SKILL.md`).
- **Compatibility**: Existing v0.6.0 installations upgrade simply by installing the v0.7.0 npm package and optionally running `castloop setup --update --workspace <dir>`. No resource recreation, bucket changes, or credential rotation required.
