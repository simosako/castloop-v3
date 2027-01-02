# Design

## Context

See `proposal.md` for motivation and scope. Two existing implementation constraints shape this design:

1. **Strict capabilities JSON parsing in deployed CLIs**: `packages/domain/src/contracts.ts` validates `GET /v1/capabilities` with `capabilitiesV4Schema = z.strictObject({ protocol_version: z.literal(MANAGEMENT_PROTOCOL) })`. Adding any new JSON property to `/v1/capabilities` would break v0.9.1 and earlier CLIs with `unsupported_worker`.
2. **Existing `setup --update` and `doctor` architecture**:
   - `podaerie setup --update` (`packages/cli/src/setup/index.ts` and `cloudflare.ts`) already implements safe, idempotent, ordered Worker redeployment (`copier -> management -> delivery`) while preserving R2 buckets, Worker secrets, runtime variables, custom domains, and local `credentials.toml`.
   - `podaerie doctor` (`packages/cli/src/doctor.ts`) already models `DiagnosticSeverity = "error" | "warning" | "info"` and computes `exit_code: 0` when all checks pass and no `"error"` issues exist, keeping protocol-compatible warnings non-fatal.

## Goals / Non-Goals

**Goals:**
- Expose the deployed management Worker build version with 100% backward compatibility for existing v0.9.x CLI clients and zero protocol bump (remains protocol 4).
- Surface CLI-to-Worker version drift passively in `podaerie doctor` with zero additional network requests.
- Provide `podaerie upgrade --check` as a single read-only view of CLI, Worker, and optional local tool versions with explicit, ordered upgrade commands.
- Provide `podaerie upgrade` as a safe, confirmation-gated wrapper around the existing `podaerie setup --update` Worker deployment pipeline.

**Non-Goals:**
- Never execute `npm install -g ...` or `npx skills update` automatically (avoids environment/permission/self-overwrite hazards across npm, nvm, pnpm, volta, npx, and Windows).
- No Durable Object SQLite forward-migration framework in this change (schema remains 4; defer to the next change that requires schema 5).
- No Worker rollback command or multi-Worker version endpoints on `delivery`/`copier` (all three Workers are always deployed in lockstep by `podaerie setup`, so the management Worker version represents the installation version).

## Decisions

### 1. Expose Worker version via HTTP response header (`PodAerie-Worker-Version`)
- **Choice**: Inject `__PODAERIE_VERSION__` via esbuild `define` in `scripts/build-workers.mjs` (defaulting to `"dev"` in unbundled test runs) and emit `PodAerie-Worker-Version: <version>` alongside `Cache-Control: no-store` on `GET /v1/capabilities` while keeping the JSON body `{"protocol_version":4}`.
- **Why**: Existing v0.9.x CLIs only validate the JSON body with `z.strictObject`, so adding a response header preserves full backward compatibility without bumping `MANAGEMENT_PROTOCOL` to 5 or adding a second round-trip endpoint.
- **Alternatives considered**:
  - Adding `worker_version` to `/v1/capabilities` JSON body → rejected (breaks v0.9.x CLIs).
  - Adding a new `GET /v1/version` endpoint → rejected (doubles round-trips in `doctor` and `upgrade`, and older Workers return 404).

### 2. Record optional `deployed_version` and `deployed_at` in `.podaerie/installation.json`
- **Choice**: Extend `InstallationManifest` (`packages/cli/src/setup/workspace.ts`) with optional non-secret fields `deployed_version?: string` and `deployed_at?: string` (ISO 8601 UTC), populated during `setup` create and `--update` from the prebuilt Worker manifest version (`dist/workers/manifest.json`, falling back to `PODAERIE_VERSION`).
- **Why**: Gives offline visibility into the last deployed Worker version and serves as a fallback context in `upgrade --check` when the management Worker is temporarily unreachable, while keeping older manifests valid.

### 3. Non-fatal version drift warnings in `podaerie doctor`
- **Choice**: Extend `probeManagementCapabilities` (`packages/cli/src/api.ts`) to extract and sanitize `PodAerie-Worker-Version` (`worker_version: string | null`). When `status === "ok"`:
  - `worker_version === null` → emit `severity: "warning"` (`worker_version_unknown`) advising `podaerie upgrade` (pre-header Worker).
  - `compareSemver(worker_version, PODAERIE_VERSION) < 0` → emit `severity: "warning"` (`worker_version_outdated`) advising `podaerie upgrade`.
  - `compareSemver(worker_version, PODAERIE_VERSION) > 0` → emit `severity: "warning"` (`cli_version_outdated`) advising `npm install -g @podaerie/cli@latest`.
  - `management_api` check remains `status: "pass"` and `exit_code` remains `0` when no error issues exist.
- **Why**: Protocol 4 remains compatible across minor/patch releases; turning version drift into exit 1 would break existing health-check scripts unnecessarily while warning + exit 0 keeps drift visible and actionable.

### 4. Minimal zero-dependency semver helper (`packages/cli/src/semver.ts`)
- **Choice**: Implement a small pure parser/comparator (`parseSemver`, `compareSemver`) supporting `major.minor.patch` and optional prerelease identifiers. Non-semver strings (such as `"dev"`) return `null` so comparisons degrade safely without throwing.
- **Why**: Avoids adding a runtime dependency to `@podaerie/cli` for a ~40-line standard comparison.

### 5. `podaerie upgrade` delegates Worker deployment to `runSetup`
- **Choice**: Implement `packages/cli/src/upgrade.ts` with dependency-injected probes (npm registry `fetch` with 5s timeout against `https://registry.npmjs.org/<pkg>/latest` using `Accept: application/vnd.npm.install-v1+json`, local `cf --version` / `podaerie-transcribe --version`, management capabilities probe, pending/reidentify check) and delegate actual Worker updates directly to `runSetup(["--update", "--workspace", workspace, ...])`.
- **Execution safety guards** (in order):
  1. Block if `.podaerie/reidentify.json` or any `.podaerie/pending/` receipt exists (exit 1).
  2. Unless `--skip-npm-check` is set, query npm for `@podaerie/cli` latest:
     - If npm latest > local CLI → abort (exit 1) with `npm install -g @podaerie/cli@latest` followed by `podaerie upgrade` (prevents accidentally redeploying an old Worker bundle).
     - If npm lookup fails → abort (exit 1) in execution mode and suggest `--skip-npm-check` if the administrator explicitly intends to deploy the current local bundle offline.
  3. Compare deployed Worker version with bundled Worker version (`dist/workers/manifest.json` version):
     - Equal → no-op, exit 0 (mention `podaerie setup --update` for forced redeployment).
     - Deployed > bundled → block downgrade (exit 1), advise updating `@podaerie/cli`.
     - Deployed < bundled or `null` (pre-header) → proceed.
  4. Preview via `runSetup(["--update", "--workspace", workspace, "--dry-run"])` alongside the version transition line (e.g., `Worker version: 0.9.1 -> 0.9.2` or `unknown (pre-version header) -> 0.9.2`). If `--dry-run`, exit 0.
  5. Require explicit confirmation (`y/N` prompt on TTY, or `--yes` in non-interactive / `--json` mode; exit 4 when declined or missing `--yes`).
  6. Execute `runSetup(["--update", "--workspace", workspace])` and report post-update summary (including optional `npx skills update` reminder).
- **Why**: Single source of truth for Worker deployment, zero drift between `setup --update` and `upgrade`, and full testability via injected fakes without real network or Cloudflare calls.

## Risks / Trade-offs

- **Pre-header Workers (`v0.9.1` and earlier)** → Management Workers deployed before this change do not emit `PodAerie-Worker-Version`. Mitigation: treat missing header as `worker_version: null` (`unknown`), emit a helpful warning in `doctor`, and allow `podaerie upgrade` to upgrade them cleanly to a versioned Worker.
- **Transient npm registry slowness or offline environments** → Could delay or fail `upgrade`. Mitigation: enforce a short finite timeout (5 seconds), degrade gracefully to `unknown` in `--check`, and provide `--skip-npm-check` for intentional offline/local-bundle upgrades.
- **Custom domain flags on `upgrade`** → `podaerie upgrade` focuses on routine version upgrades; initial setup and `--custom-domain` configuration remain on `podaerie setup [--update] --custom-domain <host>`, while `runSetup(["--update"])` automatically preserves any already-configured custom domain and `ZONE_PURGE_TOKEN`.
- **Single-version reporting across three Workers** → Reporting version from the management Worker assumes `copier` and `delivery` were deployed together via `setup --update`. Mitigation: `setup --update` always deploys all three roles in lockstep from the same `dist/workers/manifest.json`.
