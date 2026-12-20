# Stage 8 — Intermediate architecture review

The reviewer read the full [target](../../metadata-storage.md), persona, standard, previous three reports and relevant context. No edits occurred between stages.

- **M1 · Major · PITR and rebuild protocol.** A rewind can resurrect an old rebuild attempt ID and count. Bind confirmation to the current R2 hold and reject earlier attempts after rewind or undo. Test a target inside a previous interrupted rebuild. Reuse the same identity for interruption detection if possible.
- **M2 · Major · Publication and recovery.** Consolidate Z1, I1 and D1 into a single CLI batch driver. Require confirmation for a destructive reset. For D2 check the one cover during ordinary whole-Show recovery and avoid clearing the archive.
- **M3 · Nit · Editing and conflict detection.** Combine Z2, I3 and D4 into one measured aggregate check before destructive work. Include drafts loaded during preparation and XML expansion. Defer chunked rendering until measurements justify it.
