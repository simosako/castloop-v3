# CLI management — Initial Zoom Out Review

Stage 5 covers the full [CLI management design](../../cli-management.md) with the [MVP baseline](../../castloop-mvp.md) and [concepts brief](../../working-notes/cli-management/concepts_brief.md). Two independent reviews yielded three distinct findings. Proposed changes await a decision.

## Architecture review — egm-zoom-out

The design reuses the publication executor and retains one metadata authority. The title and Episode number support list queries without reading every TOML file.

### Z1 · Blocker — Retrying a lost response can undo a later edit

See [Editing and acceptance](../../cli-management.md#editing-and-acceptance), [Results and recovery](../../cli-management.md#results-and-recovery) and steps 7 and 11. The MVP retains only the latest receipt per Show (`packages/worker/src/storage.ts`, `lookupReceipt`).

1. A command changes X to Y. The server accepts it, but the response is lost.
2. A second command deliberately restores X and displaces the first receipt.
3. The first command retries. Its original hash matches X again. Reapplying Y silently reverses the second command.

Checking the remote reference before refreshing local TOML comes too late to prevent the remote write. On an explicit retry, check for a matching receipt first. If none matches and the original Show revision has advanced, return an uncertain outcome before writing. Retain per-file checks for fresh submissions. Test the sequence above without introducing receipt history.

### Z2 · Major — A stopped Show can still have accessible media

See [Selecting Episodes](../../cli-management.md#selecting-episodes), [Scheduled release and publication](../../cli-management.md#scheduled-release-and-publication) and step 5. “A stopped Show means all Episodes are offline” assumes withdrawal succeeded. After stop acceptance, withdrawal may still be pending or fail, leaving audio or a feed accessible.

Use the existing Show withdrawal outcome in the text header and top-level JSON. Report confirmed withdrawal only after success. Keep the five Episode labels and avoid per-Episode probes.

### Z3 · Nit — Limit the paging guarantee to one Show

See [Selecting Episodes](../../cli-management.md#selecting-episodes) and step 5. A single revision cannot describe discovery across Shows. Specify that selection consistency applies to Episode pages within one Show. Reuse the per-Show snapshot pattern in `packages/worker/src/storage.ts`. Keep the existing Show discovery cursor and partial results.

## Independent alternatives review — egm-inventive-catalyst

### I1 · Major — Separate first submissions from uncertain retries (Z1)

Independent edits can still proceed under per-file guards if the retry path uses the original revision when its receipt is missing. This requires distinguishing replay explicitly. An unrelated edit can then require manual inspection after a lost response. Test both the X → Y → X sequence and a lost response followed by an unrelated revision. Verify that a matching receipt still takes precedence.

### I2 · Major — Display intent and withdrawal outcome together (Z2)

Expose the Show publication setting and the existing withdrawal result together. Teach agents to describe access as uncertain when withdrawal is incomplete and direct administrators to `check` and `recover`. This adds a Show-level output field. Test pending, failed and recovered withdrawal in text and JSON, including an empty list.
