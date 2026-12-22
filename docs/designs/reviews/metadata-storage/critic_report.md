# Stage 7 — Feature critique

[Target](../../metadata-storage.md) lines 1–295 at 85e83f4. Three independent reviewers completed the assigned reads.

## Design

- **D1 · Major · Publication and recovery.** Stop deletes public media. The [101-copy check](../../../../packages/worker/src/publication.ts#L204) blocks republishing a 1,000-Episode Show. Specify a current-intent batch entry point and test it without PITR.
- **D2 · Major · Agreed response to missing media.** When a public cover disappears, check leaves an applied record. [Publication](../../../../packages/worker/src/publication.ts#L179-L204) can skip that cover and the [recovery handler](../../../../packages/worker/src/index.ts#L440-L448) accepts only an Episode selector. Test explicit repair of a deleted cover from a healthy private source.
- **D3 · Major · PITR and rebuild protocol.** Neither requested time nor undo bookmark proves completion. Define evidence and safe exits after interruptions, particularly between scheduling and saving undo.
- **D4 · Major · Editing and conflict detection.** Per-file checks permit roughly 250 MiB of input before escaping. Bound aggregate rendering, test escape-heavy descriptions and preserve existing delivery on overflow.

## Structure

- **S1 · Major as submitted · Alternatives Considered.** Thirteen author attributions lack linked decision records. Reviewer suggests linking the decision or retaining only the trade-off. Check whether the standard distinguishes author decisions from upstream maintainer decisions.
- **S2 · Nit · Agreed backup and recovery strategy.** Labels B and C imply a missing A.

## Style

- **T1 · Major · Agreed response to missing media.** CALIBRATE the notification promise. Record failure for check, attempt configured email and distinguish unavailable or failed email per the [MVP policy](../../castloop-mvp.md#L287).
- **T2 · Nit · Overview.** CALIBRATE the unchanged-media shortcut to cover only already delivered assets. First promotion of a scheduled item requires verification.
- **T3 · Nit · Agreed backup and recovery strategy.** Drop orphan letters and explicitly name both features awaiting verification.
- **T4 · Nit · Publication and recovery.** Limit current-only selection to ordinary publication. The invalid-Show withdrawal path uses published versions.
