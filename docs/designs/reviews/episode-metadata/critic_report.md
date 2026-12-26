# Design critique

Three independent reviewers completed on [the feature](../../episode-metadata.md), lines 1–342. See [inputs](inputs.md).

## Design

* D1 Major — Private retention, 118–125 and 155–165. Protect selected and published Episode covers on the same terms as audio. Test scheduled, unpublished, replacing and pending withdrawal cases. The detailed plan already addresses protection in Phase D, lines 450–452.
* D2 Major — Publication, 166–177. A single missing source rejects the existing verifyMedia batch. Specify how two simultaneous releases proceed when only one cover is missing and how the previous version is handled. Test both items in the same alarm.
* D3 Nit — Goals, 40–42, 93–97, 141–145. Clarify whether non-Show URLs shared across Episodes reuse a download. Separate that from independent object ownership.

## Structure

No structural findings. Heading hierarchy, fences, tables, alternatives and the playback link passed. The reviewer verified all 78 input paths.

## Style

* S1 Major — Goals, 40–42. Limit duplicate download and storage promises to matches with the Show cover. See 93–97 and 143–145.
* S2 Nit — The Problem, 20–23. The linked trial counts 37 author fields without proving equality. Say “author fields” or supply the evidence.
* S3 Nit — Public artwork, 168–170. Clarify that check reports the repair commands and cannot edit artwork.
* S4 Nit — Diagnostics, 258–261. Define “small groups” or leave the threshold to the CLI explicitly.
