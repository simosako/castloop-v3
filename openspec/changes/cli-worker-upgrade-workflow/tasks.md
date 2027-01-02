# Tasks

## 1. Worker version header and installation manifest metadata

- [x] 1.1 Inject `__PODAERIE_VERSION__` in `scripts/build-workers.mjs` and emit `PodAerie-Worker-Version` on `GET /v1/capabilities` in `packages/worker/src/index.ts` without changing the `{"protocol_version":4}` JSON body; add Worker unit tests verifying the header and strict v4 JSON compatibility, and run `npm run build:workers && npm run test:workers`.
- [x] 1.2 Extend `InstallationManifest` (`packages/cli/src/setup/workspace.ts`) and `runSetup` (`packages/cli/src/setup/index.ts`) to record optional non-secret `deployed_version` and ISO 8601 UTC `deployed_at` during create and `--update` while remaining backward-compatible with older manifests; add unit tests in `scripts/setup/setup.test.ts` and run `npm run test:setup`.

## 2. Semver comparison and `podaerie doctor` Worker drift warnings

- [x] 2.1 Add a zero-dependency semver parser/comparator (`packages/cli/src/semver.ts`) with unit tests (`packages/cli/test/semver.test.ts`) covering release, prerelease, and non-semver inputs, and run `vitest run --config vitest.config.ts packages/cli/test/semver.test.ts`.
- [x] 2.2 Parse and sanitize `PodAerie-Worker-Version` in `probeManagementCapabilities` (`packages/cli/src/api.ts`), add non-fatal warning templates (`worker_version_outdated`, `cli_version_outdated`, `worker_version_unknown`) in `packages/cli/src/diagnostics.ts`, and report CLI-vs-Worker version drift in `packages/cli/src/doctor.ts` while preserving `management_api: pass` and `exit_code: 0`; update/add tests in `packages/cli/test/doctor.test.ts` and run `npm run test:cli`.

## 3. `podaerie upgrade` command (`--check` and confirmation-gated Worker updates)

- [x] 3.1 Implement `packages/cli/src/upgrade.ts` supporting read-only `--check` (`--workspace`, `--skip-npm-check`, `--json`) with bounded npm registry lookups for `@podaerie/cli` (and `@podaerie/transcribe` when installed), deployed-vs-bundled Worker comparison, optional local `cf`/`podaerie-transcribe` detection, partial-failure resilience, and ordered manual command guidance; add unit tests in `packages/cli/test/upgrade.test.ts` covering outdated CLI, outdated/pre-header Worker, offline/timeout fallback, missing workspace, and secret redaction.
- [x] 3.2 Implement execution mode in `packages/cli/src/upgrade.ts` and wire `podaerie upgrade` into `packages/cli/src/main.ts` (exempting `upgrade` from `preAction` auto-abort so `--check` remains read-only while execution mode explicitly blocks on pending receipts and interrupted reidentification): enforce stale-CLI block, downgrade block, matching-version no-op, `--dry-run` preview, confirmation prompt / `--yes` (exit 4 on decline), missing-`cf` guidance, and delegation to `runSetup(["--update", ...])`; extend `packages/cli/test/upgrade.test.ts` and run `npm run test:cli`.

## 4. Skills and administrator documentation

- [x] 4.1 Update `skills/podaerie-setup/SKILL.md` and `skills/podaerie/SKILL.md` to use `podaerie upgrade --check --json`, note `podaerie doctor` Worker version warnings, present manual `npm install -g` / `npx skills update` commands for approval, and gate `podaerie upgrade --dry-run` / `podaerie upgrade` on explicit user confirmation; verify with `vitest run --config vitest.config.ts packages/cli/test/skills.test.ts`.
- [x] 4.2 Update `docs/installation.md`, `docs/installation_ja.md`, and `docs/operations.md` to document `podaerie upgrade --check`, `podaerie upgrade`, `PodAerie-Worker-Version` drift warnings in `podaerie doctor`, and optional `deployed_version` in `.podaerie/installation.json`; verify all relative Markdown links and anchors resolve cleanly.

## 5. End-to-end verification

- [x] 5.1 Run full repository validation (`npm run check:repo`, `npm run test:domain`, `npm run test:cli`, `npm run test:transcribe`, `npm run test:setup`, `npm run test:workers`, `npm run typecheck`, `npm run verify:bundles`, `npm run stage:npm`, `node scripts/smoke-pack.mjs`) and confirm all suites pass with zero regressions and clean secret hygiene.

## Workflow follow-up

- Run an optional lightweight diff review after implementation, then open a PR and verify CI passes on Node 22 and Node 24.
- Archive `cli-worker-upgrade-workflow` with `openspec-archive-change` after verification.
