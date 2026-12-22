# Podcast migration review

[Design](../../migration.md) at `06eb4c5`. All five stages ran once. Stage 6 used only the design. Other stages used 12 repository sources and the locally cached [Apple audio requirements](https://podcasters.apple.com/support/893-audio-requirements). The external page is excluded from Git. This review assessed a plan. It did not run the proposed implementation or change the specification.

## Consolidated actions

Severity describes the remaining design work after checking the full document. Release priority reflects impact on a single administrator. The source reports preserve their original ratings.

### A1 — Blocker · P0 · Keep incomplete imports private

[Publication during import](../../migration.md#publication-during-import) and [Detailed Implementation Plan](../../migration.md#L179-L182). The CLI generates a private Show and rejects an already public remote Show. Explicitly reject edited local Show TOML with publication enabled **before the first write**. Verify the actual selected flag at completion. This guard belongs to import upload. Keep the accepted ability to manually publish, with the existing operator warning and no new lock. Test both first upload and retry. On a retry after accepted edits, check the exact revision before each new commit. The [ordinary guarded update](../../../../packages/worker/src/show.ts#L342-L346) can retry after a concurrent change. Stop and report an intervening publish or edit instead of rebasing import changes automatically.

### A2 — Blocker · P1 · Bound input from external feeds

[Prepare the offline workspace](../../migration.md#L168-L174). Public targets on each hop, generated paths, document type rejection and an audio limit are already specified. Finish the contract with limits on RSS, cover and audio bytes during transfer, redirects and total workspace use. Stop on actual bytes even when length is unknown. Apply the same public destination checks to outgoing RSS validation. Test interrupted transfers and verify that user files survive. No new service is needed.

### A3 — Major · P1 · Check first publication capacity

[Registration and publication](../../migration.md#L179-L187). The [101-copy ceiling](../../../../packages/worker/src/copy-contract.ts#L5) counts [the cover and due audio](../../../../packages/worker/src/publication.ts#L201-L204). One new cover leaves 100 due items. The 36-item example fits this particular limit. Count due items before bulk transfer and again before publication. Test 100 versus 101 due items with a cover. Report the limit before upload rather than prescribing a retry that cannot succeed. Do not silently omit items.

### A4 — Major · P1 · Complete AAC support

[Carry media types through publication and recovery](../../migration.md#L184-L189). Extend the shared path helper to the [CLI probe](../../../../packages/cli/src/operations.ts#L219-L222) and [domain migration selector](../../../../packages/worker/src/index.ts#L302). Test mixed formats with `check --delivery` and an AAC-only Show with `delivery migrate`. Keep private paths rejected.

### A5 — Major · P1 · Make the upload target and episode set predictable

[Local import and publication times](../../migration.md#local-import-and-publication-times) and [registration](../../migration.md#L173-L182). Show the configuration step after local validation, display the destination and bind retries to the original installation and Show. Define eligibility before comparing IDs. Proposed default for review: preserve future dates using normal scheduling and report scheduled items separately from immediately due items. Verify both sets against the saved snapshot. Never silently drop an item.

### A6 — Major · P1 · Verify forwarding at both ends

[Moving listeners to another host](../../migration.md#moving-listeners-to-another-host) and [redirect controls](../../migration.md#L192-L197). The plan already rejects loops and checks active work. Include all original feed aliases in destination chain validation. Distinguish testing the old URL’s first 301 from checking that the final RSS independently loads. Test starting during an alarm, unresolved delivery or a pending domain change. A rejected start must leave the current feed usable.

### A7 — Major · P2 · Define the retry boundary

[Publication during import](../../migration.md#publication-during-import) and [submission](../../migration.md#L178-L181). The [current upload](../../../../packages/cli/src/operations.ts#L115-L118) can finish before a receipt exists. A crash in that interval can cost another upload. To reuse that object, persist its planned key and digest before sending bytes and verify ownership, availability and digest before registration. Otherwise explicitly allow this narrow retry cost. Keep existing receipt recovery for uncertain submissions. No server ledger is needed.

### A8 — Blocker · P0 · Finish without accidental republication

[Control outgoing redirects](../../migration.md#L192-L197) requires the stopped Show to persist but omits the operation that selects unpublished TOML while writes are frozen. Define request and status fields, allowed transitions, retry IDs and which verification releases the lock. On finish, permit the transfer operation to select a new private Show TOML with publication off. Keep the feed redirect during withdrawal despite the [normal missing route](../../../../packages/worker/src/index.ts#L55-L63). Verify removal and the stopped state before unlocking. Test an interruption at each external change and a subsequent metadata edit. The old feed must stay offline after finish. Cancel must restore it.

### A9 — Major · P1 · Define compatibility and credentials

[Define audio formats and imported identities](../../migration.md#L164) and [redirect controls](../../migration.md#L193-L196). The [strict schema](../../../../packages/domain/src/contracts.ts#L85) and [CLI guard](../../../../packages/cli/src/api.ts#L381-L384) can reject extra capability keys. Use opt-in discovery or specify the supported upgrade sequence. Test ordinary push and import against old and new Workers. Name the zone ID and token inputs for custom-domain operations and document the optional permission. Check configuration before freezing edits. Keep the extra permission out of workers.dev-only installations.

### A10 — Nit · P3 · Documentation and test details

Use “Show snapshot” for selected metadata and media, identify the CLI as the baseline writer and name `castloop recover <show>`. Define restore hold, routing guards and reservations. Explain that verification still hashes files and compare delivery costs at constant traffic and volume. Fix spacing at line 35. Update routing mocks and any reused MP3 smoke helper.

### A11 — Already planned · Verify during implementation

[Registration](../../migration.md#L177-L182) and [verification](../../migration.md#L210-L215) already separate audio submission from per-file full checks. Count full checks during a synthetic 36-item run, and confirm first publication succeeds. Keep the planned in-flight write checks. No additional architecture review is needed for these points.

## Traceability matrix

Each row names all findings from one reviewer. Multiple entries in a cell share a disposition.

| Stage and report | Finding IDs → actions |
| --- | --- |
| [5 · Zoom out](zoom_out_report.md) | Z1 → A3, Z2 → A4, Z3 → A9, I1 → A7, I2 → A4 |
| [6 · Comprehension](comprehension_report.md) | C1, C2 → A5, C3, C4 → A10 |
| [7 · Design](critic_report.md) | D1 → A2, D2 → A1 and A5, D3 → A11, D4 → A6 and A11, D5 → A6 |
| [7 · Structure and style](critic_report.md) | S1, T1, T2, T3 → A10 |
| [8 · Intermediate zoom out](intermediate_zoom_out_report.md) | M1 → A3, M2 → A4, M3 → A7, M4 → A1, A2, A5 and A6, M5 → A9 |
| [9 · Readiness](implementation_readiness_report.md) | R1 → A8, R2 → A7, R3 → A9, R4 → A4, R5 → A9 |
| [9 · Codebase](implementation_readiness_report.md) | K1, K2 → A1, K3 → A7, K4 → A4, K5 → A9, K6 → A8, K7 → A10 |
| [9 · Style](implementation_readiness_report.md) | V1, V2 → A10 |

## Suggested disposition

Resolve A1 and A8 together as publication intent safeguards. A2 needs explicit input bounds before accepting external feeds. Address A3–A6 and A9 with targeted acceptance tests before release. A7 is recoverable and A10 can be handled with routine documentation and test edits. The synthesis promotes A1 because a partial public archive violates the import workflow. It treats A2 as a design requirement, not evidence of an incident. No decisions in this report have been applied to the approved document.
