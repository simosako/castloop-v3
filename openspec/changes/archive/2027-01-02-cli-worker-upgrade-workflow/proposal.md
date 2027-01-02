# Proposal

## Why

Updating `@podaerie/cli` via npm is straightforward, but administrators currently have no way to tell whether their deployed Cloudflare Workers are running an older release whenever `PodAerie-Protocol` stays at version 4. Checking npm versions, detecting CLI-to-Worker version drift, and safely running in-place Worker updates across CLI, Workers, optional `@podaerie/transcribe`, `cf`, and agent skills requires manual cross-referencing across multiple commands and docs.

## What Changes

- Embed the build version (`__PODAERIE_VERSION__`) into prebuilt Worker bundles and expose it from the management Worker's `GET /v1/capabilities` response via the `PodAerie-Worker-Version` HTTP header while keeping the JSON body (`{ "protocol_version": 4 }`) strictly backward-compatible with existing v0.9.x clients.
- Record non-secret `deployed_version` and `deployed_at` metadata in `.podaerie/installation.json` during `podaerie setup` (create and `--update`).
- Extend `podaerie doctor` to inspect `PodAerie-Worker-Version` during its existing `/v1/capabilities` probe (zero extra network requests) and emit a non-fatal `warning` diagnostic when the deployed Worker version differs from the running CLI or is absent (pre-header deployment), guiding the administrator to the right next command while keeping `exit_code: 0` for protocol-compatible environments.
- Add `podaerie upgrade` with:
  - Read-only `--check` mode (no `cf` required, `--json` supported) that inspects local vs. latest npm `@podaerie/cli`, deployed vs. bundled Worker version, and optional local `cf` / `podaerie-transcribe` status, printing exact ordered upgrade commands (`npm install -g ...`, `podaerie upgrade`, `npx skills update`) without self-modifying global packages.
  - Confirmation-gated execution mode (`--workspace`, `--dry-run`, `--yes`, `--skip-npm-check`, `--json`) that guards against pending/interrupted operations and stale local CLI versions before delegating in-place Worker redeployment to the existing `podaerie setup --update` implementation.
- Update `podaerie-setup` and `podaerie` skills and English/Japanese installation and operations guides to document the upgrade check and Worker update workflow.

## Capabilities

### New Capabilities
- `cli-upgrade-workflow`: Read-only upgrade diagnostics (`podaerie upgrade --check`) and confirmation-gated Worker upgrade execution (`podaerie upgrade`) that never self-modifies global npm packages or agent skills.

### Modified Capabilities
- `installation-setup`: Expose the deployed Worker version via the backward-compatible `PodAerie-Worker-Version` header on `GET /v1/capabilities` and record non-secret `deployed_version` / `deployed_at` in `.podaerie/installation.json`.
- `cli-workspace-and-profiles`: Extend `podaerie doctor` to report CLI-vs-Worker version drift (older Worker, newer Worker, or unknown pre-header Worker) as non-fatal `warning` diagnostics with actionable upgrade commands.
- `agent-skills`: Update `podaerie-setup` (and `podaerie` guidance) to check upgrade status via `podaerie upgrade --check` and gate CLI/skills manual updates and Worker redeployments on explicit user approval.

## Impact

- **Worker build & management API**: `scripts/build-workers.mjs`, `packages/worker/src/index.ts` (plus Worker tests and `packages/worker/worker-configuration.d.ts` / types as needed).
- **CLI diagnostics, setup manifest & new command**: `packages/cli/src/api.ts`, `packages/cli/src/diagnostics.ts`, `packages/cli/src/doctor.ts`, `packages/cli/src/setup/workspace.ts`, `packages/cli/src/setup/index.ts`, `packages/cli/src/upgrade.ts` (new), `packages/cli/src/main.ts`, and corresponding unit tests.
- **Skills & docs**: `skills/podaerie-setup/SKILL.md`, `skills/podaerie/SKILL.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/operations.md`, and `packages/cli/test/skills.test.ts`.
- **Compatibility**: Zero breaking changes to `PodAerie-Protocol` (remains 4), SQLite storage schema (remains 4), existing v0.9.x CLI strict JSON parsing, or `podaerie setup --update`. Durable Object SQLite forward migrations remain out of scope for this change.
