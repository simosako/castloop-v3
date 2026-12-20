# Goldfish Annotated Review Report

**Target:** [docs/designs/metadata-storage.md](../../metadata-storage.md) (full file, lines 1–381 at `85e83f4`)

Status: resolved

The author accepted A1–A5 and A7–A9. A6 and S1 were contested. A6 retains the phase order with a testing clarification. No escalations, declines or unresolved findings remain. See the [updated design](../../metadata-storage.md).

The [consolidated review](consolidated_review_report.md) supplies A1–A9 and their severities. Its matrix maps the original findings to these decisions. S1 retains its separate submitted severity. The [reviewed revision](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md) supplies the original line numbers. The updated design governs implementation. The recovery checks and performance budgets still require testing.

## Prioritized Findings & AI Suggestions

### A1 · Establish which recovery is authorized before releasing or rebuilding [`Architecture / Comprehension / Design`] - Severity: Blocker

* **Affected Scope:** [Lines 225–233](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L225-L233) (PITR and rebuild protocol)
* **Discrepancy Description:** [metadata-storage.md — PITR and rebuild protocol](../../metadata-storage.md#pitr-and-rebuild-protocol) and [Agreed restore hold](../../metadata-storage.md#agreed-restore-hold). The marker records intent. A crash can leave undo absent, and a rewind may bring back an earlier attempt row.
* **Rationale:** Neither proves that a particular reset is authorized. Define evidence for an applied rewind, an unapplied request and an unknown result. Tie destructive authorization to the current external hold. Require fresh confirmation after a rewind or undo. Keep the hold when uncertain and give the operator a safe way to proceed. Test disconnects before and after scheduling, lost undo and a restored stale attempt. A stale request must never delete the prefix or publish a withdrawn Episode. The proposed SQL witness is one option to evaluate.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The [Cloudflare PITR API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#onnextsessionrestorebookmark) schedules a restart and returns a way to undo it. The response can be lost. A unique value written after choosing the target distinguishes two histories even when they have the same revision. This assumes Castloop controls the rewind and the marker is intact.
* ***Proposed Edit:***
    * Location: Extend lines 127–131 and replace step 1 at line 229. Apply the same guard to undo and all actions in steps 2–5.
    * Change: Authenticate, confirm the Show and target, exclude active work and pause mutations. Resolve the target bookmark before writing a fresh random hold ID to the temporary SQLite row. Commit that write before recording the ID, Show, target and start time in the R2 marker. Schedule only after marker persistence succeeds. An orphan SQL row grants no authority. Keep the previous marker until a replacement for undo is durable. Save the returned undo bookmark before requesting restart.

      Inspect the marker in a fresh DO session before serving mutations or alarms. A reconnect to the scheduling session reports restart pending. With a readable, compatible database for the correct Show, a matching ID means the rewind did not take effect. Offer explicit retry or cancellation of that unperformed rewind, preserving any prior hold. If the new ID disappeared, the rewind took effect under the single-writer rule. Discard any restored attempt and record the verified outcome against the external ID before reusing the row. Report missing undo as unavailable. Require a new preview and consent even after undo. Never cancel into ordinary operation after delivery deletion has begun.

      On ambiguous evidence keep the hold, allow inspection and offer a newly confirmed recovery to a known valid bookmark after resolving any pending restart. Never infer success from a missing table or a failed read. If the evidence remains unreadable, require operator repair before retry. Reject every stale hold or attempt before changing delivery. Test interruptions around each write, same-session reconnect, lost undo, undo interruption and a target containing an old completed count.

### A2 · Verify all preflight pages on the server [`Implementation readiness`] - Severity: Blocker

* **Affected Scope:** [Lines 230–233](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L230-L233) (Preflight and reset)
* **Discrepancy Description:** [metadata-storage.md — PITR and rebuild protocol](../../metadata-storage.md#pitr-and-rebuild-protocol) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). A preview followed by a reset does not show that the Worker verified all required sources.
* **Rationale:** Bind completion and consent to the same hold, revision and evaluation time. Reject direct reset, skipped pages, a missing source on the final page and stale confirmation. Verify delivery keys remain intact. Elevated because deleting the only usable public copy can lose media.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** A client can skip an HTTP request. Counting verified keys on the DO makes the existing preview enforceable with one temporary row and no per-object checkpoint system.
* ***Proposed Edit:***
    * Location: Replace steps 2–3 at lines 230–231 and extend the tests at line 351.
    * Change: Start the temporary attempt at preview. Bind a fresh attempt ID to the verified hold, Show, revision, evaluation instant and expected asset count. Check schema, placeholder, origin and rendering budget. Walk the fixed selection in key order. The DO accepts only the next offset and advances the verified count after checking every source in that page. Invalidate the preview on failed checks. Require explicit completion even for an empty selection.

      Reset requires a completed preview, matching identifiers, revision, instant and explicit consent to the displayed publication set and downtime. Consume consent once under the Show guard. Clear only this Show’s delivery prefix and purge before enabling copies with a separate count starting at zero. A new run discards the attempt and repeats all checks. Test direct reset, skipped pages, missing final source, zero assets and stale or replayed consent. Assert no public changes on rejection.

### A3 · Make large current-state publications recoverable [`Architecture / Design`] - Severity: Major

* **Affected Scope:** [Lines 215–223](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L215-L223) (Publication and recovery)
* **Discrepancy Description:** [metadata-storage.md — Publication and recovery](../../metadata-storage.md#publication-and-recovery) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). The limit is [101 media copies](../../../../packages/worker/src/copy-contract.ts), including artwork. The documented reset needs PITR.
* **Rationale:** Reuse the CLI batches for confirmed publication of current intent when the normal path cannot finish. Verify first publication, stop and restart with 100, 101 and 1,000 Episodes plus cover. Preserve GUIDs, do not rewind, and publish the feed only after all copies succeed.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** A stopped archive has no reusable public copies. One hundred Episodes plus a cover fit the current cap. One more Episode makes the same retry fail indefinitely.
* ***Proposed Edit:***
    * Location: Append to Publication and recovery and extend phase E at lines 349–351.
    * Change: Count required copies including artwork before changing delivery. Above the ordinary cap, preserve current delivery, report the accepted revision and direct the administrator to `castloop recover --rebuild` for that Show. Keep ordinary recovery and alarms bounded. Never initiate downtime automatically.

      For this explicit command create a current-intent hold without PITR. Skip rewind detection and undo. Use the same checked preview, confirmation, reset, ordered batches, feed finalization and release as restore-resume. Allow cancellation before reset and restart failed rebuilds from zero. Reject an invalid Show for full publication. Preserve withdrawal rules. Test first publication and stop followed by republication at 100, 101 and 1,000 Episodes with artwork, unchanged GUIDs, no rewind and no feed before copy completion.

### A4 · Verify aggregate rendering before reset [`Architecture / Design`] - Severity: Major

* **Affected Scope:** [Lines 207–223](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L207-L223) (Editing and publication)
* **Discrepancy Description:** [metadata-storage.md — Editing and conflict detection](../../metadata-storage.md#editing-and-conflict-detection) and [Verification before release](../../metadata-storage.md#verification-before-release). Per-file limits do not bound the combined working set.
* **Rationale:** Measure long descriptions, drafts and XML escaping against [Workers memory limits](https://developers.cloudflare.com/workers/platform/limits/). Test a supported workload and an oversized case. Reject excess before altering public assets, with an actionable diagnostic. Do not assume that streaming or stored XML fragments are required.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Even valid individual files can collectively exceed the memory available to render a feed. A failed reset could leave the Show offline. The existing measurements establish an R2 read problem only.
* ***Proposed Edit:***
    * Location: Add before candidate construction at line 221 and extend lines 370–372.
    * Change: Before materializing descriptions, use bounded SQL projections to estimate bytes for selected fields, preparation of drafts, escaped XML, fixed markup and simultaneous buffers. Apply the same measured budget to preview, publication, alarms, recovery and rebuild preflight. Check before destructive delivery work. On excess, preserve existing delivery, report the estimated and supported sizes and suggest reducing descriptions. Distinguish an accepted edit from failed delivery. Keep explicit stops and deletions available.

      Calibrate the limit on Free with realistic and long descriptions, escape-heavy input and excluded drafts up to 1,000 Episodes. Record the chosen bound and headroom. Verify an accepted case and an over-budget case with no public mutation. Consider streaming only if the supported workload requires it.

### A5 · Repair missing public artwork despite an applied record [`Design / Architecture`] - Severity: Major

* **Affected Scope:** [Lines 81–90](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L81-L90) (Agreed response to missing media)
* **Discrepancy Description:** [metadata-storage.md — Agreed response to missing media](../../metadata-storage.md#agreed-response-to-missing-media). Existing [copy selection](../../../../packages/worker/src/publication.ts#L179-L204) can skip a manually deleted cover.
* **Rationale:** Have explicit Show recovery verify that cover and replace it from a verified source. Check that diagnostics remain read-only, unrelated audio is untouched and a missing private source cannot destroy a working public copy.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The successful delivery row survives out-of-band deletion. A single targeted check covers missing artwork without a full audio scan.
* ***Proposed Edit:***
    * Location: Append to line 90 and include in phase D tests.
    * Change: On explicit whole-Show recovery, check the intended public cover even if its delivery record says applied. If absent and still intended, verify the selected private source and recopy the cover. A failed probe is inconclusive. Report it without deleting a working object. Test read-only check followed by repair, missing source and no unrelated audio copies.

### A6 · Coordinate the switch to schema 2 [`Implementation readiness / Codebase`] - Severity: Major

* **Affected Scope:** [Lines 235–246](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L235-L246) (Implementation phases and exit criteria)
* **Discrepancy Description:** [metadata-storage.md — phase B](../../metadata-storage.md#b-build-the-per-show-database-and-media-ledger), [phase D](../../metadata-storage.md#d-rebuild-rss-from-selected-rows) and [phase E](../../metadata-storage.md#e-replace-file-restore-with-pitr). Develop typed storage behind isolated tests.
* **Rationale:** Activate it together with candidate reads and protocol 2 routes, disabling legacy file handlers in that same change. Verify fresh create, preview, commit, publish and rejection of legacy requests. R1 blocks the proposed commit order. It requires no legacy migration or second production store.
* ***AI Suggestion:*** CONTEST
* ***Justification:*** The [implementation plan](../../metadata-storage.md#detailed-implementation-plan) releases only the complete set. Temporary failures in unfinished consumers do not require a parallel implementation or an atomic phase D switch.
* ***Proposed Edit:***
    * Location: [Phase exit criteria](../../metadata-storage.md#implementation-phases-and-exit-criteria)
    * Change: Keep the B–E sequence. Test new behavior at each phase. Investigate failures and document those attributable to unfinished dependencies. Require all tests to pass on completion. Never deploy intermediate builds.

### A7 · Specify the protocol fixtures before integrating the CLI [`Comprehension / Implementation readiness`] - Severity: Major

* **Affected Scope:** [Lines 190–213](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L190-L213) (Management API and CLI)
* **Discrepancy Description:** [metadata-storage.md — Management API and CLI](../../metadata-storage.md#management-api-and-cli) and [phase A](../../metadata-storage.md#a-define-the-shared-data-and-wire-formats). Pin page bytes, probe bounds, restore actions, consent and hold/error results in common schema tests.
* **Rationale:** Include a rejected unknown field and an accepted draft missing a title. Establish which validation runs before mutation and which issues block publication only.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The same wire examples can drive both endpoints and prevent drafts from being rejected as malformed input. The following page and probe sizes are proposed application defaults to test.
* ***Proposed Edit:***
    * Location: Append to the route table and extend the phase A contract fixtures at lines 306–308.
    * Change: Cap encoded snapshot and check responses at 1 MiB of UTF-8 JSON including envelope and cursor. Limit checks and source preflight to 50 object probes per call. Stop at the first bound, return a cursor and reject a single oversized entry with its ID. Test exact bounds, one byte over, multibyte text, escaping and stale cursors. Reject malformed TOML, unsupported fields and type errors before mutation. Accept a structurally valid draft missing a title and return its publication issues.

      Use tagged restore actions `start`, `status`, `undo` and `cancel`. Start takes exactly one time or bookmark and explicit target confirmation. Use `preview`, `verify`, `reset`, `copy` and `finalize` for the rebuild. Return hold ID, mode, outcome, undo availability and permitted next actions. Bind rebuild requests after preview to hold ID, attempt ID, revision and evaluation time. Include offset for verify and copy, plus publication and downtime consent for reset. Test missing consent, unknown outcome, stale attempt, incomplete checks and unavailable undo as structured errors with a safe next action. Share request and response fixtures across CLI and Worker.

### A8 · Make the Free-scale trial reproducible and disposable [`Codebase`] - Severity: Major

* **Affected Scope:** [Lines 353–372](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L353-L372) (Free trial and teardown)
* **Discrepancy Description:** [metadata-storage.md — phase F](../../metadata-storage.md#f-verify-the-release-and-publish-operating-instructions) and [Verification before release](../../metadata-storage.md#verification-before-release). Grow the published baseline in bounded increments, confirm delivery before timing the final change and throttle purges where applicable.
* **Rationale:** Track both test Shows in an explicit allowlist. Page listings, delete in bounded batches, refuse foreign keys and verify cleanup after interruption. Resolve before live testing.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Setup can fail at the ordinary copy cap before the measured edit. The [existing cleanup](../../../../scripts/live/cloud.ts#L159-L165) cannot prove that both Shows and all pages were removed.
* ***Proposed Edit:***
    * Location: Extend the live harness and cleanup test rows at lines 357–358.
    * Change: Persist the disposable run’s resource IDs and exact two-Show allowlist locally before seeding. Build the 100, 499 and 999 baselines in bounded increments within mutation and ordinary copy limits, counting artwork. Pace cache purges where enabled. Verify the baseline feed and media before timing each final addition. Keep the second Show unchanged during recovery.

      Before deletion enumerate every page in both disposable buckets and validate all keys against the run’s exact Show prefixes. Stop on foreign keys. Delete in bounded groups, re-list to verify emptiness and verify resource removal. Retain the run record until cleanup succeeds. Test pagination, interruption, retry and refusal of foreign keys.

### S1 · Author attribution [`Structure`] - Severity: Major

* **Affected Scope:** [Lines 262–294](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L262-L294) (Alternatives Considered)
* **Discrepancy Description:** Thirteen author attributions lack linked decision records.
* **Rationale:** Reviewer suggests linking the decision or retaining only the trade-off. Check whether the standard distinguishes author decisions from upstream maintainer decisions.
* ***AI Suggestion:*** CONTEST
* ***Justification:*** The [named author](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L3) records each decision beside its technical rationale in the alternatives tables. The [feature critique](critic_report.md) identifies no claim attributed to an external maintainer. EGM draft 0.2.0 explicitly prescribes “Rejected by author” for this case. Adding links to the same decisions would give readers no new evidence.
* ***Proposed Edit:***
    * Location: Alternatives Considered
    * Change: Retain the existing wording.

### A9 · Clarify the operations text [`Comprehension / Structure / Style`] - Severity: Nit

* **Affected Scope:** [Lines 13–381](https://github.com/simosako/castloop-v3/blob/85e83f49f9dc04ba7bce178654ad8daf95302948/docs/designs/metadata-storage.md#L13-L381) (Operations and handoff)
* **Discrepancy Description:** State the [optional email policy](../../castloop-mvp.md#L287), recipient privacy, first promotion and the published-version withdrawal exception.
* **Rationale:** Name or link the six statuses. Remove B/C labels. Identify the release notes destination and migration restart milestone. These are documentation changes within existing decisions.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Short local clarifications remove ambiguous promises and keep the existing behavior. The consolidated severity is preserved.
* ***Proposed Edit:***
    * Location: Use the following substitutions at lines 13, 88, 120–121, 181, 221, 340, 359 and 381.
    * Change: Use “Verify first promotions and changed media. Reuse successful references for unchanged media.” For scheduled failure use “Keep the release out of RSS. Record failure for check. Attempt configured mail and record unavailable or failed notification separately. Keep recipient addresses out of diagnostics.” Drop the B and C prefixes and name SQLite download and PITR in the verification sentence. List `draft`, `unpublished`, `scheduled`, `publishing`, `published` and `error`. Say “Select current versions for ordinary publication. For withdrawal under an invalid Show use the remaining published versions.” Test recipient selection privately. Publish fresh-install notes in the GitHub Release. Resume migration review after schema 2 implementation and Free verification.
