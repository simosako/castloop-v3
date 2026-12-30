# Design

## Context

Changes 1 and 2 produced a Node.js-only CLI bundle paired with pre-bundled Workers (`dist/workers/`), with the integrated `setup` subcommand deploying via the user's globally installed `cf` CLI. Because unscoped `castloop` is already taken on npmjs.com, v0.7.0 also rebrands the project cleanly to **PodAerie** (`podaerie` on npm, `podaerie` + `podae` CLI commands, `simosako/podaerie` on GitHub, and `podaerie`/`PodAerie`/`PODAERIE_*` internal identifiers).

To turn this into a smooth cross-platform v0.7.0 release, PodAerie needs:
1. Consistent PodAerie naming across CLI commands, wire headers, workspace paths, credentials, env vars, Worker secrets, Cloudflare rules, RSS `<generator>`, monorepo packages, skills, and active documentation (while leaving historical records untouched).
2. A clean publishable npm package staged for `npm pack` / `npm publish` (excluding `cf` and `wrangler` from `dependencies`, `optionalDependencies`, and `peerDependencies`, and pinning semver ranges for all runtime dependencies).
3. A single source of truth for the CLI & package version (`0.7.0`).
4. An automated release workflow publishing to npm with OIDC Trusted Publishing and provenance instead of building OS-specific Bun binaries.
5. Updated English/Japanese documentation, renamed `skills/podaerie*` lifecycle agent skills, and the GitHub repository rename to `simosako/podaerie`.

## Goals / Non-Goals

**Goals:**
- Reduce first-time setup to: install Node.js 22.23.0+, `npm install -g cf podaerie`, `cf auth login`, `podaerie setup` (or `podae setup`).
- Reduce updates across all OSes to: `npm install -g podaerie@latest` and (when updating Workers) `podaerie setup --update --workspace <dir>`.
- Reduce second-machine setup to: install Node.js 22.23.0+, `npm install -g podaerie`, copy `.podaerie/config.toml` and `~/.config/podaerie/credentials.toml`.
- Expose both `podaerie` (canonical) and `podae` (short daily-use alias) pointing to `./dist/podaerie.mjs`.
- Keep `cf` and `wrangler` strictly outside `dependencies`, `optionalDependencies`, and `peerDependencies` (noting that npm v7+ auto-installs `peerDependencies`, which is why `peerDependencies` is also excluded).
- Preserve all security/confirmation gates in `skills/podaerie-setup/SKILL.md` and sibling skills.

**Non-Goals:**
- Backward compatibility or automatic migration from pre-v0.7.0 Castloop installations (confirmed unnecessary by maintainer as there are no external users yet).
- Rewriting historical git commits, archived OpenSpec changes, past verification records (`docs/verification.md`), `docs/designs/working-notes/`, `docs/designs/reviews/`, or pre-v0.7.0 release notes.
- Publishing Homebrew, Scoop, apt, or winget packages, or offering dual npm + Bun binary distribution.
- Changing protocol semantics (still protocol 4), SQLite schema 4, or TOML `schema_version = 1`.

## Decisions

### 1. Rebrand identifier map (Castloop -> PodAerie)
- **Product / Brand**: `Castloop` -> `PodAerie`
- **GitHub repo**: `simosako/castloop-v3` -> `simosako/podaerie`
- **npm package**: `podaerie` (unscoped, verified available on npmjs.com)
- **CLI `bin` commands**: `podaerie` and `podae` -> `./dist/podaerie.mjs`
- **Built CLI output & manifest producer**: `dist/podaerie.mjs`, `dist/workers/manifest.json` with `producer: "podaerie"`
- **HTTP protocol header**: `Castloop-Protocol` -> `PodAerie-Protocol`
- **Local workspace directory & defaults**: `.castloop/` -> `.podaerie/`, default setup workspace `~/castloop-workspace` -> `~/podaerie-workspace`
- **XDG credentials directory**: `~/.config/castloop/credentials.toml` -> `~/.config/podaerie/credentials.toml`
- **Environment variables & Worker secrets**: `CASTLOOP_*` -> `PODAERIE_*` (`PODAERIE_PROFILE`, `PODAERIE_ADMIN_TOKEN`, `PODAERIE_CLI_R2_ACCESS_KEY_ID`, `PODAERIE_CLI_R2_SECRET_ACCESS_KEY`, `PODAERIE_WORKER_R2_ACCESS_KEY_ID`, `PODAERIE_WORKER_R2_SECRET_ACCESS_KEY`, `PODAERIE_REDIRECT_ZONE_ID`, `PODAERIE_REDIRECT_API_TOKEN`)
- **Cloudflare rule refs & defaults**: `castloop_cache_<prefix>` -> `podaerie_cache_<prefix>`, `castloop_<show>` -> `podaerie_<show>`, Wrangler default names `podaerie-management`, `podaerie-delivery`, `podaerie-copier`
- **RSS `<generator>` & notifications**: `<generator>PodAerie</generator>`, email subject `PodAerie publication failed: ...`
- **Monorepo workspace packages**: `@castloop/{domain,cli,worker,delivery}` -> `@podaerie/{domain,cli,worker,delivery}`
- **Skills directories**: `skills/castloop{,-setup,-onboarding,-migrate}` -> `skills/podaerie{,-setup,-onboarding,-migrate}`

### 2. Publish layout: dedicated staging directory (`dist/npm/`)
- Keep root `package.json` as `"private": true` (`"name": "podaerie-monorepo"`, `"version": "0.7.0"` as the single version source of truth) so workspace config and `devDependencies` (`cf`, `wrangler`, `vitest`, etc.) stay cleanly separated from the published tarball.
- Add `scripts/stage-npm-package.mjs` (`npm run stage:npm`) which runs after `build:cli` and writes `dist/npm/` containing:
  - `dist/podaerie.mjs` (mode `0755`)
  - `dist/workers/{placeholder.mjs,copier.mjs,management.mjs,delivery.mjs,manifest.json}`
  - `README.md` and `LICENSE`
  - A clean generated `package.json` with `name: "podaerie"`, `version` from root `package.json`, `bin: { "podaerie": "./dist/podaerie.mjs", "podae": "./dist/podaerie.mjs" }`, `files`, `engines.node: ">=22.23.0"`, `license: "MIT"`, `repository` / `homepage` / `bugs` pointing to `simosako/podaerie`, and the exact union of runtime `dependencies` from `packages/cli/package.json` and `packages/domain/package.json` (excluding `@podaerie/domain`, `@types/*`, `cf`, and `wrangler`), using proper semver caret ranges (`^x.y.z`) instead of `"latest"`.
- Replace `"latest"` in `packages/cli/package.json` and `packages/domain/package.json` runtime dependencies with pinned semver caret ranges matching the lockfile, and move `@types/pngjs` to `devDependencies`.
- Verify with an isolated `npm pack ./dist/npm` + `npm install -g <tarball>` smoke test in a temp prefix outside the repo checkout with empty `NODE_PATH` and no `cf` on `PATH`.

### 3. Excluding `cf` and `wrangler` cleanly
- Neither `cf` nor `wrangler` appears in `dependencies`, `optionalDependencies`, or `peerDependencies` of the published package (or any workspace package).
- Document `npm install -g cf podaerie` in `README.md`, `README_ja.md`, `docs/installation*.md`, and `skills/podaerie-setup/SKILL.md`, and rely on `podaerie setup`'s `checkCfPrerequisite()` to give clear guidance when `cf` is absent.

### 4. Release workflow (`.github/workflows/release.yml`)
- Trigger on `v*` tag push.
- Single `ubuntu-latest` job using `actions/setup-node@v4` (Node 24, `registry-url: https://registry.npmjs.org/`).
- Steps: `npm ci` -> tests (`test:domain`, `test:cli`, `test:setup`, `test:workers`) & `typecheck` & `verify:bundles` -> `build:cli` -> `stage:npm` -> verify tag version matches root and staged `package.json` version -> isolated `npm pack ./dist/npm` + clean-prefix global install smoke test (`podaerie --version`, `podae --version`, `podaerie setup --help`, `podaerie setup --prefix test-show --dry-run` failing with `cf` guidance) -> `npm publish ./dist/npm --provenance --access public` (OIDC Trusted Publishing, `id-token: write`) -> create/update GitHub Release with `--generate-notes` (no binary uploads or `SHA256SUMS`).

### 5. Version single source of truth
- Store `"version": "0.7.0"` in root `package.json` (and align `packages/domain/package.json`).
- Inject `PODAERIE_VERSION` at build time in `scripts/build-cli.mjs` via esbuild `define` (with a safe fallback when running via Vitest/tsx directly from source, reading root `package.json` or fallback constant), and read root `package.json` in `scripts/build-workers.mjs` and `scripts/stage-npm-package.mjs`.

### 6. Documentation, skills, and GitHub repository rename
- Update `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/getting-started.md`, `docs/getting-started_ja.md`, `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/migration-and-restore.md`, `docs/release-notes.md`, `docs/backlog.md`, and `AGENTS.md` to use PodAerie (`podaerie` / `podae`), `simosako/podaerie`, Node.js 22.23.0+, and npm installation (removing `git clone`, `bun`, `SHA256SUMS`, `python3`/`curl`, and the obsolete manual Wrangler installation walkthrough; keeping architecture/permission reference in `docs/deployment.md`).
- Rename `skills/castloop*` -> `skills/podaerie*` and update frontmatter, instructions, and links across all 4 skills.
- Rename GitHub repository `simosako/castloop-v3` -> `simosako/podaerie` via `gh repo rename podaerie --yes` and update the local `origin` remote URL.

## Risks / Trade-offs

- **Incomplete identifier replacement** -> Mitigated by case-insensitive grep audits across `packages/`, `scripts/`, `.github/`, `skills/`, and active docs, plus running all unit/worker/setup/bundle/typecheck tests.
- **Missing transitive runtime dependency in staged npm package** -> Mitigated by the isolated `npm pack ./dist/npm` + clean-prefix `npm install -g` smoke test run outside the repo with `NODE_PATH=""` and no `cf` on `PATH`.
- **First-time npm Trusted Publishing setup** -> The maintainer must configure Trusted Publishing on npmjs.com for package `podaerie` (GitHub repo `simosako/podaerie`, workflow `release.yml`) before pushing the `v0.7.0` tag.
- **Local workspace directory name** -> Renaming the GitHub repo changes the remote URL (`simosako/podaerie`), while the user's local checkout directory path (`/home/sim/project/castloop-v3`) stays untouched; git continues working seamlessly after updating `origin`.
