# Implementation readiness

[Migration design](../../migration.md) at 06eb4c5, lines 158–215. All three reviewers read 13 sources. Readiness and code reviewers used the implementation readiness standard.

## Implementation readiness

- R1 Blocker, lines 164 and 193–197. Specify the forwarding API, status schema, allowed transitions, retries and verification acknowledgment. Finish must select immutable unpublished TOML under the lock before ordinary edits can resume.
- R2 Major, lines 170–181 and 208. Record installation, operation ID, key and digest before R2 transfer and verify staged files after interruption before receipt creation.
- R3 Major, lines 164, 177 and 194. The current CLI strictly parses capabilities. Define activation order and mixed-version compatibility tests.
- R4 Major, lines 178, 188 and 205. Extend the CLI path allowlist and sample selection for mixed and AAC-only delivery.
- R5 Major, lines 196 and 201. Identify zone ID and token inputs. The CLI configuration rejects unknown fields. Document environment inputs or plan changes to config.ts and its tests.

## Codebase details

- K1 Major, lines 173–182 and 208. Reject edited local Show publication before staging or replay. Worker show.ts:428–434 selects the submitted publication state.
- K2 Major, lines 177–182. Define edited TOML handling after partial acceptance. Worker show.ts:342–346 and 436–438 permit a newer revision and retry guarded changes. Stop import if the Show changes concurrently.
- K3 Major, lines 170, 178–181 and 208. CLI operations.ts:114–118 and 196–199 store receipts after uploads. Address the interruption window described in R2.
- K4 Major, lines 178, 188 and 205–206. Update operations.ts:219–222 and Worker index.ts:298–304. Both selectors require MP3.
- K5 Major, lines 164, 177 and 194. Strict parsing in contracts.ts:85 and api.ts:381–384 requires a compatible capability response or a controlled upgrade.
- K6 Major, lines 193–197. Worker index.ts:55–63 returns missing after withdrawal. Preserve feed forwarding during finish until retirement is verified, and select unpublished TOML before unlocking.
- K7 Nit, lines 206–208 and 213. Include packages/delivery/vitest.config.ts:8 and scripts/deployed-smoke.ts:32–33 if using those fixtures for forwarding and AAC.

## Style

- V1 Nit, lines 177–182. Use “Show snapshot” for the selected references. Name the CLI as responsible for final comparison and local baseline storage.
- V2 Nit, line 208. Say verified files are skipped and only missing files uploaded.
