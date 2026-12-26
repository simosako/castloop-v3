# Initial zoom out

Both independent reviewers completed. See [inputs](inputs.md). All citations refer to [the design](../../episode-metadata.md).

* Z1 Major — Public artwork and Phase D, lines 147–160 and 440–443. A rename changes the private key while keeping the public digest path. [Publication](../../../../packages/worker/src/publication.ts) selects by key and clears copy destinations first. Reuse an unchanged verified destination so a failed recopy cannot remove the live cover. Test a rename with identical bytes and failed publication.
* Z2 Nit — Goals and Phase C, lines 40–42 and 418–421. Limit the promise of no duplicate storage to matches with Show artwork. Distinct Episodes retain independent custom assets.

## Inventive catalyst

* I1 Nit — Goals and Phase C, lines 40–42, 93–97 and 416–421. Repeated non-Show URLs could incur repeated downloads. Reusing a verified download from inventory 2 would preserve ownership but adds retry state and local budget accounting. Consider only if repeated transfers matter.
