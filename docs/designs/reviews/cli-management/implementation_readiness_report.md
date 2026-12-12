# CLI management — Implementation readiness, round 1

The [detailed plan](../../cli-management.md#detailed-implementation-plan) covers lines 142–170. Reviewers used the [MVP](../../castloop-mvp.md) and [concepts brief](../../working-notes/cli-management/concepts_brief.md). The first two reviewers used the EGM implementation readiness standard. Style used its own rubric.

| Reviewer | Status | Blocker | Major | Nit |
| --- | --- | ---: | ---: | ---: |
| egm-implementation-readiness | Completed | 2 | 4 | 0 |
| egm-codebase-details | Completed | 2 | 5 | 0 |
| egm-style | Completed | 0 | 1 | 2 |

The 16 findings map to 10 issues below. Each entry preserves the source IDs and affected lines. The plan still requires design decisions before implementation. No proposed change has been applied.

## Blockers

### R1 — The CLI can reject a valid acceptance

egm-implementation-readiness-1-1 and egm-codebase-details-1-1 · Lines 146, 158, 162, 166.

Both `packages/cli/src/api.ts:329` and `packages/cli/src/metadata.ts:345` require the accepted revision to equal the expected revision plus one. After a read at 7, an unrelated edit at 8 and acceptance at 9, the CLI would report uncertainty. Replaying the same receipt would fail the same check. Define guarded response validation, local revision and per-file baseline updates, and replay handling in both places. Preserve strict checks for other operations. Test the full CLI sequence with a lost response and an unrelated stale baseline.

### R2 — Retrying a superseded edit can overwrite newer intent

egm-implementation-readiness-1-2 and egm-codebase-details-1-2 · Lines 158, 166.

The latest receipt replaces earlier ones (`packages/worker/src/storage.ts:86–91,156–168`). The same source can be reused (`packages/worker/src/show.ts:9–15`). The CLI resubmits before checking remote state (`packages/cli/src/main.ts:342–349`). A lost response followed by a deliberate revert restores the original hash, allowing the retry to repeat an obsolete write. Specify how the Worker recognizes retries and returns an inspection-required outcome when acceptance cannot be established. Test the revert sequence. See [initial review Z1](zoom_out_report.md) and [critic finding egm-design-1-1](critic_report.md).

## Major findings

### R3 — Define the API and CLI JSON contracts

egm-implementation-readiness-1-3 and egm-codebase-details-1-3 · Lines 146, 154–156, 162–164.

Specify capability and preview paths, typed fields, valid combinations, unstaged TOML representation, query and cursor formats, page bounds, versioned responses and errors. Use shared fixtures for unsupported Workers, missing consent, changed pages, uncertain submissions and unchanged requests. Explain how unchanged requests skip publication and how to preview a push larger than the 1 MiB request limit. Existing contracts assume staged references, and new acceptances invoke publication. See `packages/domain/src/contracts.ts:13–26`, `packages/worker/src/index.ts:210–227` and `packages/cli/src/api.ts:322–331`.

### R4 — Define durable release evidence and transitions

egm-implementation-readiness-1-4 and egm-codebase-details-1-4 · Lines 148–156, 160.

Withdrawal removes delivery references, and applied outcomes can represent presence or absence (`packages/worker/src/publication.ts:87,245–266`). Title edits change desired identity (`packages/worker/src/show.ts:150–165`). The runner covers a whole Show (`packages/worker/src/index.ts:308–324`). Define the evidence and transaction for a completed release, the scope of active publication, and status precedence for pending or failed replacement. Cover title edits, audio changes, holds, cancellation, export, restore and cursor invalidation. Test a previously released Episode alongside one that falls due during a hold, and edits while another Episode publishes.

### R5 — Cover version checks across all entry points

egm-implementation-readiness-1-5 and egm-codebase-details-1-5 · Lines 150–154, 158.

Pin control, Episode, schema, snapshot and envelope versions, including unchanged versions. Inventory and cleanup have direct routes in `packages/worker/src/index.ts:60–81`. Cleanup reads Episode JSON independently in `packages/worker/src/cleanup.ts:37–44`. Identify a shared guard or include those modules. Verify that legacy and mixed data produce no writes through inventory, cleanup and alarms. Include `packages/worker/test/notification.test.ts:64`, whose version-1 fixture would otherwise become unsupported. See also the [intermediate review](intermediate_zoom_out_report.md) for digest validation.

### R6 — Make intermediate builds safe to test and deploy

egm-implementation-readiness-1-6 and egm-codebase-details-1-6 · Lines 146–168.

A required guard in step 1 breaks existing constructors in `packages/cli/src/main.ts:238–246` until step 10. Stored record and export changes also depend on one another. Step 5 advertises support before steps 6–8 enforce it. Group dependent changes into buildable phases with type checks and relevant tests. Add a negative capability test and advertise support only after enforcement works.

### R7 — Identify the write scope and integration entry point

egm-codebase-details-1-7 · Lines 144–170.

The reviewer found every named existing path. The plan marks new files only. Supply one list of paths with create, modify or delete actions. The integration entry point is `scripts/local-integration.test.ts`, which imports the named CLI test. Include the fixture prerequisite in `docs/verification.md:210–211`.

### R8 — Distinguish the two scheduling deadlines

egm-style-1-1 · Line 156.

“A future release that has become due” could refer to the original reservation or the proposed replacement time. State the result for an expired proposal, an original reservation due before delivery starts, active publication and completed delivery. Specify where force permits withdrawal so the clock-advance test has an expected result. See the [comprehension review](comprehension_report.md).

## Minor findings

### R9 — Limit JSON requirements to JSON mode

egm-style-1-2 · Line 162. Qualify the single-document stdout rule with “In JSON mode” and preserve versioning and prompt suppression on parser errors.

### R10 — Identify what is uncertain during local refresh

egm-style-1-3 · Line 166. Distinguish a superseding remote selection from a failed reference check. Both skip local replacement. An uncertain submission follows the separate retry process.
