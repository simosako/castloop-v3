# Implementation readiness

Three independent reviewers completed. [Design](../../episode-metadata.md) lines 343–530 were active, with lines 1–342 read only. See [inputs](inputs.md). Code paths are repository relative.

## Implementation readiness

* R1 Major — Phases D/E, 447–449 and 471–474. In packages/worker/src/diagnostics.ts lines 9–16 and 45–88 each row assumes one probe. A Show cover plus 25 dual-role Episodes would take 51 probes if both are added to one row. Keep unique role-aware cursor keys across boundaries and test complete coverage under the 50-probe contract.
* R2 Major — Phase A, 352–384 and 510–514. Define how delivery_refs distinguishes roles and update all writers and fixtures at cutover. Positional writes in packages/worker/src/publication.ts line 152 and packages/worker/test/archive.test.ts line 40 would break if a column is added. Check protocol literals in live-recovery.ts too. Typecheck and test Phase A.
* R3 Nit — Verification plan, 518–521. Identify the private snapshot, how to supply it and how to count image downloads without publishing real media.

## Codebase details

* K1 Major — Phase E, 471–488. The 49 to 51 jump escapes the equality check in diagnostics.ts line 46. The response schema in packages/domain/src/contracts.ts lines 193 and 245 caps probes at 50. Exercise cursor boundaries with no repeated or missing issues.
* K2 Major — Phases B/D, 396–398 and 440–443. Include packages/domain/src/selection.ts lines 5–9 and 22–32. Pass validated artwork facts into selectEpisode via candidate.ts and code the publication time issue.
* K3 Major — Phase E, 471–482. Preserve readiness codes in packages/worker/src/acceptance.ts line 39 and management.ts line 73. Replace the generic publication_invalid check in packages/cli/src/import-upload.ts line 94. Test invalid and temporarily absent media at the same path.
* K4 Major — Phase A, 345–350 and 377–384. Move protocol literals in publication-fixture.ts, commands.test.ts, restore.test.ts and live-recovery.ts to the same buildable checkpoint as the protocol switch.

## Style

* T1 Nit — Phase D, 440–443. Define feed success as both write and cache purge success.
* T2 Nit — Phase E, 469–479. Name the three import commands instead of “every command”.
* T3 Nit — Verification plan, 518–521. Assert the two HTML link attribute notices by cause and Episode, not only total count.
