# Environment diagnostics EGM drift report

Audited the implementation of `openspec/changes/environment-diagnostics/` against `proposal.md`, `design.md`, `specs/cli-workspace-and-profiles/spec.md`, and the pre-implementation [design review](design-review.md) on 2027-01-01.

## openspec/changes/environment-diagnostics/specs/cli-workspace-and-profiles/spec.md

### Scenario verification summary

| Requirement / Scenario | Implementation evidence | Verification | Drift |
| --- | --- | --- | --- |
| Read-only workspace environment diagnosis | `packages/cli/src/doctor-local.ts`, `packages/cli/src/doctor.ts`, `packages/cli/src/api.ts` (`probeManagementCapabilities`), `packages/cli/src/r2.ts` (`probeR2ManagementBucket`) | `doctor-local.test.ts`, `doctor-probes.test.ts`, `doctor.test.ts`, `smoke-pack.mjs`, `live.ts` (`cl-live-78e2f264cf1f296c`) | None |
| Healthy second machine | `doctor.ts` (`CF_USAGE_NOTE`, `R2_PERMISSION_LIMIT_NOTE`, `upload_verified: false`), zero `cf` invocation | `doctor.test.ts` (isolated PATH without `cf`), `smoke-pack.mjs`, `live.ts` (before Show creation) | None |
| Missing workspace | `doctor-local.ts` (`workspace_not_initialized`), dependent checks marked `skip`, zero remote calls, zero file writes | `doctor-local.test.ts`, `doctor.test.ts`, `smoke-pack.mjs` | None |
| Wrong profile | `doctor-local.ts` (strict profile isolation, no fallback to legacy or sibling profiles), independent management execution | `doctor-local.test.ts`, `doctor.test.ts` | None |
| Independent remote failures | `api.ts` (`probeManagementCapabilities` preserves status before parsing; separates 401, 403, 3xx, 404, 5xx, mismatch, malformed, timeout), `doctor.ts` (`Promise.all`) | `doctor-probes.test.ts`, `doctor.test.ts` | None |
| Restricted bucket | `r2.ts` (`ListObjectsV2` with `MaxKeys: 1`, `AccessDenied`/403 classification, zero key disclosure or write/read calls) | `doctor-probes.test.ts`, `doctor.test.ts` | None |
| Interrupted operation | `main.ts` (`preAction` guard exempts `doctor` alongside `status`), byte-for-byte workspace preservation | `doctor.test.ts` (with `.podaerie/reidentify.json` and `.podaerie/pending/*.json`) | None |
| Machine-readable incomplete diagnosis | `doctor.ts` (`version: 1`, `command: "doctor"`, `data`, `issues`, `next_action`, `exit_code: 1`, passed checks and `skip_reason` retained) | `doctor.test.ts`, `smoke-pack.mjs` | None |
| Invalid invocation | Commander unknown option handling in `main.ts` exits `2` before any remote probe | `doctor.test.ts` | See P3 note below |
| Consistent guidance across inspection commands | `diagnostics.ts` shared across `doctor.ts`, `status.ts`, and `operations.ts` (`checkShows`) without changing existing JSON shapes, codes, or exit semantics | `guidance.test.ts`, `status.test.ts`, `commands.test.ts` | None |
| Publication findings remain distinct | `status.ts` (`overdue_releases` warning retains exit `0` and directs inspecting Show and delivery before action) | `guidance.test.ts`, `status.test.ts` | None |

### Findings

* **[Low / P3] Minor formatting detail on invalid-option JSON command label**
  * Design — `openspec/changes/environment-diagnostics/specs/cli-workspace-and-profiles/spec.md` requires invalid `doctor` options to exit `2` before attempting remote checks.
  * Code — `packages/cli/src/main.ts:498` uses `process.argv.slice(2, 4).join(".")` in the global `CommanderError` JSON handler, which emits `"command": "doctor.--not-a-real-option"` when an unknown flag is combined with `--json`, matching existing top-level commands (`status`). Exit code is `2` and zero remote requests are made.
  * Priority — P3. Non-blocking minor cosmetic difference shared with existing top-level commands.
  * Proposed action — Accept.

## openspec/specs/cli-workspace-and-profiles/spec.md

* **[Low / P3] Historical naming in pre-v0.7.0 main spec**
  * Historical sections of `openspec/specs/cli-workspace-and-profiles/spec.md` retain pre-rename `castloop` / `.castloop/` / `CASTLOOP_PROFILE` wording per repository policy; all new code and documentation use PodAerie identifiers (`podaerie`, `.podaerie/`, `PODAERIE_*`, `PodAerie-Protocol`).
  * Priority — P3. Accept historical record.

## Release gate summary

- **P0 findings**: 0 (sentinel redaction across stdout/stderr verified; profile isolation verified; redirect rejection verified; read-only invariants verified).
- **P1 findings**: 0 (all local, unit, CLI, typecheck, staged npm smoke-pack without `cf`, and live Cloudflare disposable deployment checks passed).
- **Ready for archive**: Yes.
