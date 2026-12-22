# Initial zoom out review

[Migration design](../../migration.md) at 06eb4c5, lines 1–215. Both reviewers read all 13 sources including Apple’s audio guidance.

## Zoom out

- Z1 Major, lines 71–75 and 179–187. Registration can outgrow first publication. The copy limit in packages/worker/src/publication.ts:204 includes the cover. Check the supported count before transfer and test the boundary.
- Z2 Major, lines 163 and 188. The CLI delivery probe (operations.ts:219–222) and domain migration (worker/src/index.ts:302) select MP3 paths. Use the shared recognizer and test mixed and AAC-only Shows.
- Z3 Nit, lines 164 and 177. Adding fields to a strict capability response can break older clients. Define upgrade order or opt in to new fields.

## Inventive catalyst

- I1 Major, lines 73 and 177–182. A completed R2 upload can precede the local receipt. To avoid repeating a transfer after interruption, record the planned key and digest before upload and verify the object on retry. This adds a local write and a conditional lookup. Respect cleanup claims.
- I2 Nit, lines 163 and 213. Share the path check with the CLI probe and add AAC coverage. This overlaps Z2 and requires keeping the CLI aligned with the format table.
