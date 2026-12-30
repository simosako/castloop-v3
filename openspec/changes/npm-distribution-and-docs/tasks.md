# Tasks

## 1. Publishable npm package configuration

- [ ] 1.1 Verify whether unscoped `castloop` is available on npmjs.com (prefer unscoped `castloop`; consult the maintainer for a scoped fallback such as `@simosako/castloop` only if taken), set the confirmed `name` and `version: "0.7.0"` in the package manifest used for publishing, and wire `castloop --version` to read from the same version source (updating `packages/cli/test/commands.test.ts`). Verify `npm run build:cli && node dist/castloop.mjs --version` prints `0.7.0`.
- [ ] 1.2 Configure the published `package.json` (`bin`, `files`, `engines.node: ">=22.23.0"`, `license: "MIT"`, `repository`, `description`, exact runtime dependency closure with zero `workspace:*` references) and confirm `cf` and `wrangler` are absent from `dependencies`, `optionalDependencies`, and `peerDependencies`. Verify with an automated check / `npm pack --dry-run`.
- [ ] 1.3 Run an isolated `npm pack` + clean temp-prefix `npm install -g <tarball>` smoke test outside the repository checkout (with no `cf` on `PATH` and empty `NODE_PATH`) verifying `castloop --version` prints `0.7.0`, `castloop setup --help` exits 0, `castloop setup --prefix test-show --dry-run` fails cleanly with `cf` install guidance (not a module-not-found error), and `dist/workers/` artifacts are present.

## 2. Release workflow replacement

- [ ] 2.1 Replace `.github/workflows/release.yml` to run on Node.js 24 (`npm ci`, tests, `typecheck`, `build:cli`, tag-to-version check, `npm pack` isolated smoke test), publish via npm Trusted Publishing (`id-token: write`, `npm publish --provenance --access public`), and create/update the GitHub Release notes without OS-specific Bun binaries or `SHA256SUMS`. Verify workflow YAML validity and run all non-publish steps locally.

## 3. Documentation and lifecycle agent skills

- [ ] 3.1 Update `README.md`, `README_ja.md`, `docs/installation.md`, and `docs/installation_ja.md` for v0.7.0 npm installation (`npm install -g cf <pkg>`, `cf auth login`, `castloop setup`, `npm install -g <pkg>@latest` + `castloop setup --update`), removing `git clone`, `bun`, `bun run build:cli`, `SHA256SUMS`, `python3`/`curl`, and the obsolete manual Wrangler installation walkthrough (leaving permission/architecture reference in `docs/deployment.md`). Verify all relative Markdown links resolve.
- [ ] 3.2 Update `docs/deployment.md`, `docs/operations.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/release-notes.md` (adding v0.7.0 release & v0.6.0→v0.7.0 upgrade notes), and `AGENTS.md` to reflect npm/Node commands and v0.7.0 distribution. Verify no stale references to `bun run setup` or Bun standalone binaries remain in active instructions.
- [ ] 3.3 Update `skills/castloop-setup/SKILL.md` (and check `skills/castloop*/SKILL.md` for stale `bun`/`SHA256SUMS` mentions) to follow the npm-installed `castloop` + globally installed `cf` workflow while preserving every confirmation gate and secret-hygiene rule. Verify YAML frontmatter and cross-links.

## 4. Pre-release verification

- [ ] 4.1 Run the full v0.7.0 verification gate (`npm run typecheck`, `npm run test:domain`, `npm run test:cli`, `npm run test:setup`, `npm run test:workers`, `npm run verify:bundles`, `npm pack` isolated smoke test) and validate `openspec validate --all` before tagging.

## Workflow follow-up

- Configure npm Trusted Publishing for `release.yml` on npmjs.com before pushing the `v0.7.0` tag.
- Review, verify against a live disposable Cloudflare installation, and archive `npm-distribution-and-docs`.
