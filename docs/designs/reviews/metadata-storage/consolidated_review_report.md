# SQLite metadata storage — consolidated design review

[Design](../../metadata-storage.md) at `85e83f4` · 2026-12-20 · one uninterrupted pass. Stages 5–9 ran sequentially with nine independent reviewers. Feature scope was lines 1–295 and detailed scope was lines 296–381. Stage 6 read the target alone. Other stages received 22 linked repository files and 13 authorized Cloudflare documents. No reviewer reported a failed read. This is a document and source review. No cloud operations were tested.

## Findings and acceptance tests

### 🔴 Blocker

**A1 · P0 · Establish which recovery is authorized before releasing or rebuilding.** [metadata-storage.md — PITR and rebuild protocol](../../metadata-storage.md#pitr-and-rebuild-protocol) and [Agreed restore hold](../../metadata-storage.md#agreed-restore-hold). The marker records intent. A crash can leave undo absent, and a rewind may bring back an earlier attempt row. Neither proves that a particular reset is authorized. Define evidence for an applied rewind, an unapplied request and an unknown result. Tie destructive authorization to the current external hold. Require fresh confirmation after a rewind or undo. Keep the hold when uncertain and give the operator a safe way to proceed. Test disconnects before and after scheduling, lost undo and a restored stale attempt. A stale request must never delete the prefix or publish a withdrawn Episode. The proposed SQL witness is one option to evaluate.

**A2 · P0 · Verify all preflight pages on the server.** [metadata-storage.md — PITR and rebuild protocol](../../metadata-storage.md#pitr-and-rebuild-protocol) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). A preview followed by a reset does not show that the Worker verified all required sources. Bind completion and consent to the same hold, revision and evaluation time. Reject direct reset, skipped pages, a missing source on the final page and stale confirmation. Verify delivery keys remain intact. Elevated because deleting the only usable public copy can lose media.

### 🟡 Major

**A3 · P1 · Make large current-state publications recoverable.** [metadata-storage.md — Publication and recovery](../../metadata-storage.md#publication-and-recovery) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). The limit is [101 media copies](../../../../packages/worker/src/copy-contract.ts), including artwork. The documented reset needs PITR. Reuse the CLI batches for confirmed publication of current intent when the normal path cannot finish. Verify first publication, stop and restart with 100, 101 and 1,000 Episodes plus cover. Preserve GUIDs, do not rewind, and publish the feed only after all copies succeed.

**A4 · P1 · Verify aggregate rendering before reset.** [metadata-storage.md — Editing and conflict detection](../../metadata-storage.md#editing-and-conflict-detection) and [Verification before release](../../metadata-storage.md#verification-before-release). Per-file limits do not bound the combined working set. Measure long descriptions, drafts and XML escaping against [Workers memory limits](https://developers.cloudflare.com/workers/platform/limits/). Test a supported workload and an oversized case. Reject excess before altering public assets, with an actionable diagnostic. Do not assume that streaming or stored XML fragments are required.

**A5 · P1 · Repair missing public artwork despite an applied record.** [metadata-storage.md — Agreed response to missing media](../../metadata-storage.md#agreed-response-to-missing-media). Existing [copy selection](../../../../packages/worker/src/publication.ts#L179-L204) can skip a manually deleted cover. Have explicit Show recovery verify that cover and replace it from a verified source. Check that diagnostics remain read-only, unrelated audio is untouched and a missing private source cannot destroy a working public copy.

**A6 · P1 · Coordinate the switch to schema 2.** [metadata-storage.md — phase B](../../metadata-storage.md#b-build-the-per-show-database-and-media-ledger), [phase D](../../metadata-storage.md#d-rebuild-rss-from-selected-rows) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). Develop typed storage behind isolated tests. Activate it together with candidate reads and protocol 2 routes, disabling legacy file handlers in that same change. Verify fresh create, preview, commit, publish and rejection of legacy requests. R1 blocks the proposed commit order. It requires no legacy migration or second production store.

**A7 · P1 · Specify the protocol fixtures before integrating the CLI.** [metadata-storage.md — Management API and CLI](../../metadata-storage.md#management-api-and-cli) and [phase A](../../metadata-storage.md#a-define-the-shared-data-and-wire-formats). Pin page bytes, probe bounds, restore actions, consent and hold/error results in common schema tests. Include a rejected unknown field and an accepted draft missing a title. Establish which validation runs before mutation and which issues block publication only.

**A8 · P1 · Make the Free-scale trial reproducible and disposable.** [metadata-storage.md — phase F](../../metadata-storage.md#f-verify-the-release-and-publish-operating-instructions) and [Verification before release](../../metadata-storage.md#verification-before-release). Grow the published baseline in bounded increments, confirm delivery before timing the final change and throttle purges where applicable. Track both test Shows in an explicit allowlist. Page listings, delete in bounded batches, refuse foreign keys and verify cleanup after interruption. Resolve before live testing.

### 🟢 Nit

- **A9 · P3 · Clarify the operations text.** State the [optional email policy](../../castloop-mvp.md#L287), recipient privacy, first promotion and the published-version withdrawal exception. Name or link the six statuses. Remove B/C labels. Identify the release notes destination and migration restart milestone. These are documentation changes within existing decisions.

## Traceability matrix

The original findings remain in the linked reports. C1–C4 refer to the comprehension findings in order.

| Stage | Raw findings | Consolidated item |
| --- | --- | --- |
| [5](zoom_out_report.md) | Z1, I1 / Z2, I3 / I2 | A3 / A4 / A1 |
| [6](comprehension_report.md) | C1 / C2 / C3, C4 | A1 / A7 / A9 |
| [7](critic_report.md) | D1 / D2 / D3 / D4 | A3 / A5 / A1 / A4 |
| [7](critic_report.md) | S2, T1–T4 | A9 |
| [7](critic_report.md) | S1 | Contested. EGM drafting explicitly calls for author attribution. The feature standard requires links for maintainer claims. The design records the author's own choices. No external maintainer claim was identified. |
| [8](intermediate_zoom_out_report.md) | M1 / M2 / M3 | A1 / A3 and A5 / A4 |
| [9](implementation_readiness_report.md) | R1, K1 / R2 / R3 / K2, K3 / R4, F1, F2 | A6 / A2 / A7 / A8 / A9 |

## Recommended order

Resolve A1 and A2 together before destructive recovery work. Decide A3 and the safety boundary for A4 before publication changes. Address A6 and A7 before switching storage, A5 in delivery tests and A8 before the live trial. T1 was downgraded because the inherited notification policy already specifies optional email. Verify fixes with targeted tests. No design edits or disposition approvals are implied.
