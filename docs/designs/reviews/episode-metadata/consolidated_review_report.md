# Episode metadata review

[Resolution record](goldfish_review_report.md) — All ten tasks were addressed in the design. Line references below identify the original review snapshot.

## Intent Check

## What this proposes

Episodes inherit Show credits and artwork unless an administrator or imported feed supplies an override. Import preserves explicit credits and treats artwork matching the Show cover as inherited. The CLI will verify private uploads, report individual issues and require explicit publication. The release requires fresh storage and a new import workspace.

## How the existing system works, per this document

The importer can discard distinct credits and covers while warning about repeated values. Upload may stop at the first error or combine several problems into one message. The CLI stages private media in R2, and a Show Durable Object accepts metadata in SQLite. Publication copies media to public storage and writes the feed.

## Severity by file

| Review target | Blocker | Major | Nit |
| --- | ---: | ---: | ---: |
| [docs/designs/episode-metadata.md](../../episode-metadata.md), raw findings | 0 | 11 | 15 |
| Same file, consolidated tasks | 0 | 6 | 4 |

All five stages completed with ten independent reviewer assignments. [Input inventory](inputs.md). These are design risks before implementation. No production changes or live tests were performed. Repeated observations were merged. The existing Phase D cleanup requirement already covers D1. The wording conflict in S1 can be resolved without changing storage.

## 🟡 Major

### A1 — Keep contact details out of public credits

[Credit selection and RSS output](../../episode-metadata.md#credit-selection-and-rss-output), lines 224–238, excludes bare addresses but leaves mixed forms ambiguous. Propose taking only the unambiguous display name from `Guest <guest@example.org>` or `guest@example.org (Guest)`. Skip an ambiguous candidate and continue with the next source. Test all three fields at both scopes. Check generated TOML credits, RSS and issue messages for leaked addresses. Avoid adding a mailbox parser.

### A2 — Isolate an unavailable cover during publication

[Public artwork and publication](../../episode-metadata.md#public-artwork-and-publication), lines 166–177, promises an Episode-level block. [Selection](../../../../packages/domain/src/selection.ts#L22) currently passes only audio. [Verification](../../../../packages/worker/src/publication.ts#L87) rejects the batch on one failed check. Add selection.ts and its tests to Phases B/D. Pass artwork facts into readiness. On confirmed absence, exclude the affected new release before rendering, report its identity and allow other due Episodes to proceed. Distinguish a failed request from confirmed absence. Explicitly document how a previously working public version is treated during replacement. Test two simultaneous releases, one missing cover, and a failed lookup. Reuse existing decisions and recovery.

### A3 — Preserve a working cover on a same-byte rename

[Public artwork and publication](../../episode-metadata.md#public-artwork-and-publication), lines 141–160, keeps the URL stable. [Publication](../../../../packages/worker/src/publication.ts#L259) compares private keys and clears planned destinations before copying. For a verified unchanged destination, skip both removal and copy, then record the accepted selection. Exercise a rename with identical bytes and a failed feed update. Keep explicit repair of a missing public object possible.

### A4 — Bound check pagination by actual media probes

[Phase E](../../episode-metadata.md#phase-e--preserve-diagnostics-across-import-local-checks-and-upload), lines 471–488. [Diagnostics](../../../../packages/worker/src/diagnostics.ts#L46) stops at exactly 50. With one Show image and 24 complete Episodes, 49 probes have run. Checking both roles together for Episode 25 reaches 51 and violates the [response contract](../../../../packages/domain/src/contracts.ts#L245). Give each role a unique ordered cursor entry with at most one probe. Emit common validation once per Episode. Test all pages for missing and duplicate findings, including public paths.

### A5 — Preserve missing-media codes end to end

[Phase E](../../episode-metadata.md#phase-e--preserve-diagnostics-across-import-local-checks-and-upload), lines 471–482. [Acceptance](../../../../packages/worker/src/acceptance.ts#L39), [preview](../../../../packages/worker/src/management.ts#L73) and [check](../../../../packages/worker/src/diagnostics.ts#L52) currently replace codes with `publication_invalid`. Define distinct missing Show cover and missing Episode audio codes, preserve all other codes and exempt only expected code and target pairs during private staging. A missing explicitly selected Episode cover cannot qualify. Test invalid media at the same path and unsuppressed final checks.

### A6 — Make Phase A buildable

[Phase A](../../episode-metadata.md#phase-a--define-the-contracts-and-storage-boundary), lines 352–384. Specify the delivery reference identity for each role and update all readers and writers together. Preserve audio-only queries for migration. Include the [archive fixture](../../../../packages/worker/test/archive.test.ts#L40) when changing positional SQL. Update positive protocol literals in publication-fixture.ts, commands.test.ts, restore.test.ts and live-recovery.ts at cutover. Keep explicit old-version rejection tests. Require typecheck and affected suites before Phase B.

## 🟢 Nit

* N1 — Goals and Phase C. Scope the reuse guarantee to comparisons with Show artwork. Keep distinct Episode ownership. Defer caching other repeated URLs until measurements justify extra retry state.
* N2 — The Problem and Verification plan. Cite evidence for name equality or say “37 author fields”. Document how to supply the private snapshot and count downloads. Verify one HTML attribute notice each for Episodes 20 and 19. Keep real assets outside Git.
* N3 — Public artwork and Phase D. Link the [rebuild instructions](../../../migration-and-restore.md#retry-delivery-or-rebuild-from-current-data). Identify check as read-only. Spell out feed write and purge before retirement. Phase D already requires private cover protection. Include scheduled and pending-withdrawal cases in cleanup tests.
* N4 — Diagnostics and Phase E. Name the three commands and explicitly leave the group display threshold to the CLI or give it a tested value.

## Traceability matrix

| Stage | Raw finding IDs | Consolidated task |
| --- | --- | --- |
| [Initial](zoom_out_report.md) | Z1 | A3 |
| Initial | Z2, I1 | N1 |
| [Comprehension](comprehension_report.md), in order | 1, 2, 3 | A1, N3, N2 respectively |
| [Critique](critic_report.md) | D1, S3 | N3 |
| Critique | D2 | A2 |
| Critique | D3, S1 | N1 |
| Critique | S2, S4 | N2, N4 respectively |
| [Intermediate](intermediate_zoom_out_report.md) | M1, M2, M3 | N1, A2/A3/N3, A1 respectively |
| [Readiness](implementation_readiness_report.md) | R1, K1 | A4 |
| Readiness | R2, K4 | A6 |
| Readiness | K2, K3 | A2, A5 respectively |
| Readiness | R3, T3 | N2 |
| Readiness | T1, T2 | N3, N4 respectively |
