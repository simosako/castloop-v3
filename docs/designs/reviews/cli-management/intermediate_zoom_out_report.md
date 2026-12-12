# CLI management — Intermediate Zoom Out Review

The independent egm-zoom-out reviewer considered the entire [design](../../cli-management.md), the [MVP](../../castloop-mvp.md), the [concepts brief](../../working-notes/cli-management/concepts_brief.md) and the [initial report](zoom_out_report.md). The specification remained unchanged during review.

## Recurring findings

- **Z1 · Blocker · Lines 84, 101, 109, 158, 166.** An uncertain retry can reapply X → Y after another edit restores X. Only the most recent receipt survives. Step 11 checks too late to protect the remote state. Return matching receipts first. Stop an explicit retry before writing if the receipt is absent and the original revision has advanced. Keep independent first submissions under per-file guards.
- **Z2 · Major · Lines 70, 94–96, 154, 170.** Show stop acceptance can precede successful withdrawal. Expose the existing pending, failed or applied outcome from packages/worker/src/publication.ts alongside Show intent, including on empty lists. Teach agents to check incomplete withdrawal and use recovery as needed.
- **Z3 · Nit · Lines 62, 74, 154.** Limit the observation and revision guarantee to Episode pages within one Show. Preserve partial errors and existing cross-Show discovery.

## Additional finding

**Z4 · Major · Steps 1, 3 and 4, lines 146–152.** The export schema uses objectRefSchema, which permits a null SHA-256. Restore checks source identity with HEAD, while readMetadataSource requires a TOML digest. A snapshot could replace a working Show and leave its metadata unreadable. Require a digest on selected Show and Episode TOML references using the preparedRef constraint in packages/domain/src/contracts.ts. Keep inventory references unchanged. Test rejection in the CLI before staging and on the Worker before replacement.

These proposals reuse existing components. The review found no need for another scheduler, receipt history, per-Episode probes or a second metadata authority.
