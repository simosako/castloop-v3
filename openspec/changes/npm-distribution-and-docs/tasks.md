# Tasks

## 1. Rebrand codebase and internal identifiers to PodAerie

- [x] 1.1 Rebrand internal identifiers across `packages/`, `scripts/`, Wrangler configs, Vitest configs, and tests from Castloop to PodAerie: `@castloop/*` -> `@podaerie/*`, `Castloop-Protocol` -> `PodAerie-Protocol`, `.castloop/` -> `.podaerie/`, `~/castloop-workspace` -> `~/podaerie-workspace`, `~/.config/castloop` -> `~/.config/podaerie`, `CASTLOOP_*` -> `PODAERIE_*`, `castloop_cache_*` -> `podaerie_cache_*`, `castloop_<show>` -> `podaerie_<show>`, `<generator>Castloop</generator>` -> `<generator>PodAerie</generator>`, `dist/castloop.mjs` -> `dist/podaerie.mjs`, `producer: "podaerie"`, CLI command/help/error strings, and Wrangler default names. Wire single-source `version: "0.7.0"` from root `package.json` into `podaerie --version`, `build-workers.mjs`, and `stage-npm-package.mjs`. Verify `npm run build:cli && node dist/podaerie.mjs --version` prints `0.7.0`.

## 2. Publishable npm package configuration and smoke test

- [x] 2.1 Replace `"latest"` runtime dependency specs in `packages/cli/package.json` and `packages/domain/package.json` with pinned semver caret ranges (moving `@types/pngjs` to `devDependencies`), add `scripts/stage-npm-package.mjs` (`npm run stage:npm`) producing `dist/npm/` with `name: "podaerie"`, `version: "0.7.0"`, `bin: { "podaerie": "./dist/podaerie.mjs", "podae": "./dist/podaerie.mjs" }`, `files`, `engines.node: ">=22.23.0"`, `license: "MIT"`, `repository` pointing to `simosako/podaerie`, `description`, exact runtime dependency closure with zero `workspace:*` references, and confirm `cf` and `wrangler` are absent from `dependencies`, `optionalDependencies`, and `peerDependencies`. Verify with `npm pack --dry-run ./dist/npm`.
- [x] 2.2 Run an isolated `npm pack ./dist/npm` + clean temp-prefix `npm install -g <tarball>` smoke test outside the repository checkout (with no `cf` on `PATH` and empty `NODE_PATH`) verifying `podaerie --version` and `podae --version` print `0.7.0`, `podaerie setup --help` exits 0, `podaerie setup --prefix test-show --dry-run` fails cleanly with `cf` install guidance (not a module-not-found error), and `dist/workers/` artifacts are present.

## 3. Release workflow replacement

- [x] 3.1 Replace `.github/workflows/release.yml` to run on Node.js 24 (`npm ci`, tests, `typecheck`, `verify:bundles`, `build:cli`, `stage:npm`, tag-to-version check, `npm pack` isolated smoke test for both `podaerie` and `podae`), publish via npm Trusted Publishing (`id-token: write`, `npm publish ./dist/npm --provenance --access public`), and create/update the GitHub Release notes without OS-specific Bun binaries or `SHA256SUMS`. Verify workflow YAML validity and run all non-publish steps locally.

## 4. Documentation, lifecycle agent skills, and GitHub repository rename

- [x] 4.1 Update `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/getting-started.md`, and `docs/getting-started_ja.md` for PodAerie v0.7.0 npm installation (`npm install -g cf podaerie`, `cf auth login`, `podaerie setup` / `podae setup`, `npm install -g podaerie@latest` + `podaerie setup --update`), removing `git clone`, `bun`, `bun run build:cli`, `SHA256SUMS`, `python3`/`curl`, and the obsolete manual Wrangler installation walkthrough (leaving permission/architecture reference in `docs/deployment.md`). Verify all relative Markdown links resolve.
- [x] 4.2 Update `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/migration-and-restore.md`, `docs/release-notes.md` (adding v0.7.0 PodAerie rebrand & npm distribution notes), `docs/backlog.md`, and `AGENTS.md` to reflect PodAerie (`podaerie` / `podae`), `simosako/podaerie`, npm/Node commands, and v0.7.0 identifiers. Leave historical records (archived OpenSpec changes, past verification records, `docs/designs/working-notes/`, `docs/designs/reviews/`, and pre-v0.7.0 release notes) intact.
- [x] 4.3 Rename `skills/castloop*` to `skills/podaerie*` (`skills/podaerie`, `skills/podaerie-setup`, `skills/podaerie-onboarding`, `skills/podaerie-migrate`) and update their YAML frontmatter, commands (`podaerie` / `podae`), internal paths (`.podaerie/`, `~/.config/podaerie/`, `PODAERIE_*`), and cross-links while preserving every confirmation gate and secret-hygiene rule.
- [x] 4.4 Rename the GitHub repository from `simosako/castloop-v3` to `simosako/podaerie` (`gh repo rename podaerie --yes`) and update the local `origin` remote URL (`https://github.com/simosako/podaerie.git`).

## 5. Pre-release verification

- [x] 5.1 Run the full v0.7.0 verification gate (`npm run typecheck`, `npm run test:domain`, `npm run test:cli`, `npm run test:setup`, `npm run test:workers`, `npm run verify:bundles`, `npm run stage:npm`, isolated `npm pack` smoke test) and validate `openspec validate --all`.

## Workflow follow-up

- Configure npm Trusted Publishing for `podaerie` (`simosako/podaerie`, workflow `release.yml`) on npmjs.com before pushing the `v0.7.0` tag.
- Review, optionally verify against a live disposable Cloudflare installation, and archive `npm-distribution-and-docs`.
