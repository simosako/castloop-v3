# cli-upgrade-workflow Specification

## Purpose

Provides administrators with a single read-only command to inspect PodAerie CLI, Cloudflare Worker, and optional local tool versions, and a confirmation-gated command to apply matching Worker updates safely without self-modifying global npm packages or agent skills.

## ADDED Requirements

### Requirement: Read-only upgrade inspection via `podaerie upgrade --check`
`podaerie upgrade --check` SHALL inspect the local CLI version, npm latest `@podaerie/cli` version (unless `--skip-npm-check` is set), deployed vs. bundled Cloudflare Worker versions, and optional local `cf` and `podaerie-transcribe` availability without modifying files, requiring `cf`, or exposing secrets. It SHALL support `--workspace <dir>` and version 1 `--json` output, preserve partial results when one check fails or times out, and print exact ordered next commands.

#### Scenario: Outdated CLI and Worker are reported with ordered manual and Worker steps
- **WHEN** the administrator runs `podaerie upgrade --check` (or `--json`) in a configured workspace where local CLI is `0.9.1`, npm latest `@podaerie/cli` is `0.9.2`, and the deployed Worker reports `0.9.1` (or lacks a version header)
- **THEN** the command exits 0 without mutating files or running `npm`/`cf`, reports both versions, and instructs the administrator to update `@podaerie/cli` with `npm install -g @podaerie/cli@latest` first, then run `podaerie upgrade`, plus optional `npx skills update`

#### Scenario: Up-to-date CLI with older Worker directs the administrator to update Workers
- **WHEN** local CLI matches npm latest (`0.9.2`) and the deployed Worker reports `0.9.1` (or no version header)
- **THEN** `podaerie upgrade --check` reports the Worker drift and recommends `podaerie upgrade` (noting `cf` is required on the updating machine if `cf` is not installed locally)

#### Scenario: Offline or unavailable npm registry degrades gracefully
- **WHEN** `podaerie upgrade --check` cannot reach the npm registry within its timeout or `--skip-npm-check` is passed
- **THEN** the npm latest version is marked unknown or skipped while local CLI, deployed Worker, and optional local tool findings remain visible without failing the inspection

#### Scenario: Optional local tools and missing workspace are handled safely
- **WHEN** `podaerie upgrade --check` runs outside a workspace or with `podaerie-transcribe` installed locally
- **THEN** Worker checks are skipped cleanly when no workspace is configured, and when `podaerie-transcribe` is present its version and update command (`npm install -g @podaerie/transcribe@latest`) are shown when outdated without installing anything automatically

### Requirement: Confirmation-gated Worker upgrade execution via `podaerie upgrade`
`podaerie upgrade` (without `--check`) SHALL never run `npm install` or `npx skills update` automatically. Before redeploying Workers via the existing in-place `podaerie setup --update` flow, it SHALL block on pending/interrupted workspace operations and stale local CLI versions (unless `--skip-npm-check` is passed), treat already-matching Workers as a no-op, preview version changes for `--dry-run`, and require explicit confirmation (`--yes` for non-interactive or `--json` execution).

#### Scenario: Stale local CLI blocks Worker redeployment to prevent deploying an old bundle
- **WHEN** the administrator runs `podaerie upgrade` without `--skip-npm-check` and npm publishes a newer `@podaerie/cli` release than the running CLI
- **THEN** the command aborts before deploying Workers, exits 1, and instructs the administrator to run `npm install -g @podaerie/cli@latest` and then re-run `podaerie upgrade` (or pass `--skip-npm-check` to deploy the current local bundle)

#### Scenario: Pending operations or interrupted local recovery block upgrade execution
- **WHEN** `.podaerie/pending/` contains an unresolved receipt or `.podaerie/reidentify.json` exists and the administrator runs `podaerie upgrade`
- **THEN** the command aborts before modifying Cloudflare resources, exits 1, and directs the administrator to resolve pending or interrupted operations with `podaerie status --local` / `podaerie operation` first

#### Scenario: Matching Worker version exits cleanly as a no-op
- **WHEN** the local CLI is current (or `--skip-npm-check` is set) and the deployed Worker version already matches the CLI's bundled Worker version
- **THEN** `podaerie upgrade` reports that Workers are already up to date, performs no deployment, notes `podaerie setup --update` for forced redeployments, and exits 0

#### Scenario: Outdated or pre-header Worker previews and upgrades after confirmation
- **WHEN** the local CLI is current, the workspace has no pending operations, and the deployed Worker version is older than the bundled version or absent
- **THEN** `--dry-run` prints the version transition and planned Worker update without mutating Cloudflare and exits 0; running without `--dry-run` asks for explicit confirmation (exiting 4 if declined or if `--yes` is missing in non-interactive mode) and on approval executes the in-place `setup --update` redeployment of `copier`, `management`, and `delivery`

#### Scenario: Missing `cf` CLI fails before mutations with guidance
- **WHEN** the administrator runs `podaerie upgrade` to update an older Worker on a machine without `cf` installed
- **THEN** the command exits non-zero before making Cloudflare mutations and instructs the administrator to install `cf` (`npm install -g cf`) or run `podaerie upgrade` on their deployment machine
