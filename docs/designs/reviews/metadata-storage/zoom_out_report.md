# Stage 5 — Initial architecture review

[Target](../../metadata-storage.md) at 85e83f4. Both independent reviewers confirmed their assigned reads. Context included 22 repository files and 13 Cloudflare pages.

## Architecture

- **Z1 · Major · Publication and recovery.** A stopped Show with 1,000 Episodes needs 1,001 copies to return to service. Both ordinary publication and recovery retain the 101-copy cap. Reuse the rebuild driver without PITR for confirmed current-intent recovery. Test stop and restart above 100 Episodes. See [publication.ts](../../../../packages/worker/src/publication.ts#L201-L204).
- **Z2 · Major · Editing and conflict detection, Verification before release.** A thousand descriptions of 150 KiB exceed the [128 MB isolate budget](https://developers.cloudflare.com/workers/platform/limits/) before XML rendering. Measure a practical total, detect excess before removing delivery, and test the boundary before changing the renderer.

## Inventive catalyst (advisory)

- **I1 · Major · Publication and recovery.** The CLI rebuild solves the same copying problem for rewind alone. Shared recovery would require separate entry and release of the hold plus interruption tests.
- **I2 · Major · Agreed restore hold.** A crash after scheduling PITR but before persisting undo can strand the Show. A possible witness is a unique SQL token written after selecting the target and recorded in R2 before scheduling. A rewind removes it on restart. Define how to proceed without undo and account for a token returning on undo. This adds a write and cleanup.
- **I3 · Nit · Feed assembly.** Test aggregate size and XML expansion. Ordered, revision-bound rendering chunks would add coordination and failure handling. Consider them only if measurement requires it.
