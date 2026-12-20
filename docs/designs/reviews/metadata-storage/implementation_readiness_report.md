# Stage 9 — Implementation readiness

[Target](../../metadata-storage.md) lines 296–381 at 85e83f4. All three independent reviewers completed their reads. The planned existing paths resolve. The two absent paths are marked for creation.

## Implementation readiness

- **R1 · Blocker · Phases B–E.** B changes storage while preview, publication and legacy file routes still need the previous schema. Keep new storage inactive until those consumers switch together, or define another coordinated cutover. Specify an integration check per commit.
- **R2 · Major · Phase E.** An attempt starts at reset. The server has no specified evidence that the client completed every source check for the confirmed revision and time. Reject skipped, incomplete and stale preflight before deleting any public key. Test direct reset calls.
- **R3 · Major · Phases A, C and E.** Specify response byte bounds, probe counts, restore action discriminators, confirmation fields, hold and error responses. Exercise shared boundary fixtures in client and Worker tests.
- **R4 · Nit · Phase F.** Identify where release notes will be published.

## Codebase details

- **K1 · Major · Phases B–E.** [Candidate reads](../../../../packages/worker/src/candidate.ts#L72-L78), [export](../../../../packages/worker/src/export.ts#L13) and [restore](../../../../packages/worker/src/restore.ts#L56) still use legacy records. Coordinate their switch with schema activation.
- **K2 · Major · Phase F.** [Live cleanup](../../../../scripts/live/cloud.ts#L159-L165) uses one Show and one list/delete call per bucket. Support exactly the run's Show IDs, enumerate all pages, delete in bounded groups and verify emptiness. Test foreign keys, multiple pages and interruption.
- **K3 · Major · Phase F.** Define baseline setup for 499 and 999 published Episodes within the copy cap. Use bounded increments, check delivery and account for cache purge throttling before measuring the final addition.

## Style

- **F1 · Nit · Phase D.** Clarify that configured email goes to the intended recipient. Avoid implying that diagnostics expose the address.
- **F2 · Nit · Migration review checkpoint.** Replace “After storage decisions” with a precise milestone for resuming migration review.
