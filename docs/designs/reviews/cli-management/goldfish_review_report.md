# Goldfish Annotated Review Report

Status: resolved

**Target:** [CLI management design](../../cli-management.md), reviewed in full (original lines 1–170).

## Resolution summary

22 accepted and applied, 0 contested, 0 escalated, 1 declined by the reviewer (22), 1 skipped by the author (10), 0 awaiting a decision. The author confirmed there is no production deployment to migrate. The original findings and suggested edits below document review history. The decisions and revised design supersede them.

## Prioritized Findings & AI Suggestions

The five reports contain 35 entries representing 41 reviewer findings. The 24 decisions below group overlapping findings. Each source retains its severity. The heading uses the highest severity in its group. Source excerpts are verbatim. Scope links refer to the revised document. Source reports retain the original line numbers.

### [Issue 1] Retry after a lost response [egm-zoom-out, egm-inventive-catalyst, egm-design, egm-implementation-readiness and egm-codebase-details] - Severity: Blocker

**Decision:** Applied.

* **Affected Scope:** [Lines 107–155](../../cli-management.md#L107-L155) (Editing and acceptance, steps 7 and 11)
* **Source:** [zoom_out · Z1](zoom_out_report.md) · egm-zoom-out · Blocker
* **Discrepancy Description:** See [Editing and acceptance](../../cli-management.md#editing-and-acceptance), [Results and recovery](../../cli-management.md#results-and-recovery) and steps 7 and 11.
* **Rationale:** The MVP retains only the latest receipt per Show (`packages/worker/src/storage.ts`, `lookupReceipt`).

  1. A command changes X to Y. The server accepts it, but the response is lost.
  2. A second command deliberately restores X and displaces the first receipt.
  3. The first command retries. Its original hash matches X again. Reapplying Y silently reverses the second command.

  Checking the remote reference before refreshing local TOML comes too late to prevent the remote write. On an explicit retry, check for a matching receipt first. If none matches and the original Show revision has advanced, return an uncertain outcome before writing. Retain per-file checks for fresh submissions. Test the sequence above without introducing receipt history.
* **Source:** [zoom_out · I1](zoom_out_report.md) · egm-inventive-catalyst · Major
* **Discrepancy Description:** Independent edits can still proceed under per-file guards if the retry path uses the original revision when its receipt is missing.
* **Rationale:** This requires distinguishing replay explicitly. An unrelated edit can then require manual inspection after a lost response. Test both the X → Y → X sequence and a lost response followed by an unrelated revision. Verify that a matching receipt still takes precedence.
* **Source:** [critic · egm-design-1-1](critic_report.md) · egm-design · Blocker
* **Discrepancy Description:** A change from A to B succeeds but loses its response.
* **Rationale:** A later edit restores A, replacing the only receipt. The original hash matches again, so a retry could overwrite the later edit before the caller knows to inspect the state. Distinguish retries from fresh edits. One option returns a matching receipt first and refuses a retry when the receipt is missing and the original revision has advanced. Test both A → B → A and an independent edit. See [initial review Z1](zoom_out_report.md#z1--blocker--retrying-a-lost-response-can-undo-a-later-edit).
* **Source:** [intermediate_zoom_out · Z1](intermediate_zoom_out_report.md) · egm-zoom-out · Blocker
* **Discrepancy Description:** An uncertain retry can reapply X → Y after another edit restores X.
* **Rationale:** Only the most recent receipt survives. Step 11 checks too late to protect the remote state. Return matching receipts first. Stop an explicit retry before writing if the receipt is absent and the original revision has advanced. Keep independent first submissions under per-file guards.
* **Source:** [implementation_readiness · R2](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Blocker
* **Discrepancy Description:** The latest receipt replaces earlier ones (`packages/worker/src/storage.ts:86–91,156–168`).
* **Rationale:** The same source can be reused (`packages/worker/src/show.ts:9–15`). The CLI resubmits before checking remote state (`packages/cli/src/main.ts:342–349`). A lost response followed by a deliberate revert restores the original hash, allowing the retry to repeat an obsolete write. Specify how the Worker recognizes retries and returns an inspection-required outcome when acceptance cannot be established. Test the revert sequence. See [initial review Z1](zoom_out_report.md) and [critic finding egm-design-1-1](critic_report.md).

  ## Major findings
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The latest receipt in packages/worker/src/storage.ts (lookupReceipt) cannot prove that a displaced operation never ran. The retry check must precede any write.
* ***Proposed Edit:***
  * Location: Add at line 84 and require in steps 7 and 11
  * Change: Send the unchanged original operation to POST /v1/shows/{showId}/operations?retry=1 on every uncertain retry. Keep the transport flag outside the fingerprint. Check the latest receipt first, returning an exact match and rejecting ID reuse with a changed fingerprint. Without a match, require the original expected revision on retry both before preparation and inside the commit transaction. On mismatch return HTTP 409 with outcome_uncertain, preserve pending state and instruct the caller to inspect and pull. Never automatically resubmit as fresh. Fresh guarded edits retain per-file checks. Test a lost response followed by a revert, an unrelated edit, and an unchanged revision.

### [Issue 2] Public writes before recorded delivery [egm-design] - Severity: Blocker

**Decision:** Applied. Persist publishing as the sixth status. Omit the proposed exposure flag.

* **Affected Scope:** [Lines 113–130](../../cli-management.md#L113-L130) (Scheduled release and publication, step 8)
* **Source:** [critic · egm-design-1-2](critic_report.md) · egm-design · Blocker
* **Discrepancy Description:** A crash after writing the feed, a failed purge or a superseding revision can leave public content without an active runner or a recorded success.
* **Rationale:** A scheduled or failed release could then move into the future without the consent required to withdraw public content. Define what durable evidence indicates possible exposure before external writes and how the Worker handles uncertainty through reconciliation or consent. Test interruption between public writes and completion recording.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The existing publication transaction in packages/worker/src/publication.ts runs before external writes. A pending result alone cannot distinguish an untouched reservation from an interrupted copy. Keep the five visible labels.
* ***Proposed Edit:***
  * Location: Insert at line 92 and extend step 8
  * Change: Before external publication writes, mark each affected Episode exposure_unconfirmed=true in the existing preparation transaction. Check the current revision before setting it. Clear it only after recording matching delivery or confirmed withdrawal. Reject rescheduling while that Episode is being published or exposure remains uncertain, even with --force. For interrupted work direct the caller to check and recover from the start. Do not block withdrawal. Test interruption after audio and after RSS writes, a failed purge and supersession before completion.

### [Issue 3] Valid acceptance across a revision gap [egm-implementation-readiness and egm-codebase-details] - Severity: Blocker

**Decision:** Applied.

* **Affected Scope:** [Lines 224–224](../../cli-management.md#L224-L224) (Steps 7, 9 and 11)
* **Source:** [implementation_readiness · R1](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Blocker
* **Discrepancy Description:** Both `packages/cli/src/api.ts:329` and `packages/cli/src/metadata.ts:345` require the accepted revision to equal the expected revision plus one.
* **Rationale:** After a read at 7, an unrelated edit at 8 and acceptance at 9, the CLI would report uncertainty. Replaying the same receipt would fail the same check. Define guarded response validation, local revision and per-file baseline updates, and replay handling in both places. Preserve strict checks for other operations. Test the full CLI sequence with a lost response and an unrelated stale baseline.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Both packages/cli/src/api.ts:329 and packages/cli/src/metadata.ts:345 enforce a one-step advance. A replay can also return an older receipt than the current local observation.
* ***Proposed Edit:***
  * Location: Append to step 11
  * Change: For guarded metadata only, require the matching operation ID and a safe integer accepted_revision greater than expected_revision in the API response validator and recordAcceptedOperation. Retain the exact one-step check elsewhere. Treat the receipt revision as an observation, never advance a whole-workspace baseline across a gap or lower an existing revision. Update only verified target files. Require pull before a later operation needs a current whole-Show snapshot. Test a read at 7, an unrelated change at 8 and acceptance at 9, including lost response, replay and untouched unrelated baselines.

### [Issue 4] Show intent and withdrawal outcome [egm-zoom-out, egm-inventive-catalyst, egm-design, egm-style] - Severity: Major

**Decision:** Applied. Warn in text only when incomplete. Always include withdrawal in JSON.

* **Affected Scope:** [Lines 70–70](../../cli-management.md#L70-L70) (The Problem, Selecting Episodes, steps 5 and 13)
* **Source:** [zoom_out · Z2](zoom_out_report.md) · egm-zoom-out · Major
* **Discrepancy Description:** See [Selecting Episodes](../../cli-management.md#selecting-episodes), [Scheduled release and publication](../../cli-management.md#scheduled-release-and-publication) and step 5.
* **Rationale:** “A stopped Show means all Episodes are offline” assumes withdrawal succeeded. After stop acceptance, withdrawal may still be pending or fail, leaving audio or a feed accessible.

  Use the existing Show withdrawal outcome in the text header and top-level JSON. Report confirmed withdrawal only after success. Keep the five Episode labels and avoid per-Episode probes.
* **Source:** [zoom_out · I2](zoom_out_report.md) · egm-inventive-catalyst · Major
* **Discrepancy Description:** Expose the Show publication setting and the existing withdrawal result together.
* **Rationale:** Teach agents to describe access as uncertain when withdrawal is incomplete and direct administrators to `check` and `recover`. This adds a Show-level output field. Test pending, failed and recovered withdrawal in text and JSON, including an empty list.
* **Source:** [critic · egm-design-1-3](critic_report.md) · egm-design · Major
* **Discrepancy Description:** An accepted stop may leave a feed or audio accessible after a failed deletion or purge.
* **Rationale:** Show the requested state and withdrawal outcome together in the header and JSON. Teach agents to report uncertainty until withdrawal completes. Test failed withdrawal. See [initial review Z2](zoom_out_report.md#z2--major--a-stopped-show-can-still-have-accessible-media) and egm-style-1-1.
* **Source:** [critic · egm-style-1-1](critic_report.md) · egm-style · Major
* **Discrepancy Description:** The same issue as egm-design-1-3 also affects Episode rescheduling.
* **Rationale:** Qualify claims about taking audio offline and removing feed entries. Explain how to describe pending or failed withdrawal.
* **Source:** [intermediate_zoom_out · Z2](intermediate_zoom_out_report.md) · egm-zoom-out · Major
* **Discrepancy Description:** Show stop acceptance can precede successful withdrawal.
* **Rationale:** Expose the existing pending, failed or applied outcome from packages/worker/src/publication.ts alongside Show intent, including on empty lists. Teach agents to check incomplete withdrawal and use recovery as needed.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** withdrawDeletedShow in packages/worker/src/publication.ts records withdrawal separately. A stopped Show can still have accessible content.
* ***Proposed Edit:***
  * Location: Replace the offline claim at line 70 and qualify withdrawal at lines 19 and 86
  * Change: Stopping a Show requests withdrawal of all Episodes. Return the Show setting and withdrawal outcome (null when inapplicable, otherwise pending, blocked, failed or applied) once in the header and top-level JSON, even for empty selections. Rescheduling a published Episode requests removal of its feed entry and audio. Report removal only after the corresponding withdrawal succeeds. For incomplete withdrawal tell agents that access is uncertain and direct them to check and recover. Test pending, failed and recovered stops without changing Episode labels.

### [Issue 5] Meaning of next reservation [egm-comprehension] - Severity: Major

**Decision:** Applied.

* **Affected Scope:** [Lines 76–76](../../cli-management.md#L76-L76) (Goals and Selecting Episodes)
* **Source:** [comprehension · Finding 1](comprehension_report.md) · egm-comprehension · Major
* **Discrepancy Description:** The phrase “next reservation” has two plausible meanings.
* **Rationale:** A `scheduled` Episode can be overdue while delivery runs or the Show is stopped. Sorting scheduled Episodes oldest first could therefore return yesterday’s delayed Episode ahead of Friday’s upcoming release. Define which one Show info should report and give the equivalent list command.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Including overdue work keeps Show info consistent with a single sorted list and makes delayed releases visible.
* ***Proposed Edit:***
  * Location: Insert after line 74
  * Change: The next reservation is the earliest scheduled Episode, including an overdue release still awaiting delivery. Return null when none exists. Use castloop episode list <show> --status scheduled --sort oldest --limit 1 for the same result at the same observation time. Show the original time for overdue work.

### [Issue 6] Proposed time and original reservation [egm-comprehension, egm-style] - Severity: Major

**Decision:** Applied. Use the persisted publishing status to guard scheduling.

* **Affected Scope:** [Lines 109–109](../../cli-management.md#L109-L109) (Editing and acceptance, step 6)
* **Source:** [comprehension · Finding 2](comprehension_report.md) · egm-comprehension · Major
* **Discrepancy Description:** The design does not identify when “active publication” begins.
* **Rationale:** A due Episode waiting for an alarm, one held by a stopped Show and one undergoing audio transfer all appear as `scheduled`. The implementation plan also says a future release that has become due cannot be overridden. Clarify whether that means the proposed instant has passed or the original reservation has fallen due, and state when each case prevents a move.
* **Source:** [implementation_readiness · R8](implementation_readiness_report.md) · egm-style · Major
* **Discrepancy Description:** “A future release that has become due” could refer to the original reservation or the proposed replacement time.
* **Rationale:** State the result for an expired proposal, an original reservation due before delivery starts, active publication and completed delivery. Specify where force permits withdrawal so the clock-advance test has an expected result. See the [comprehension review](comprehension_report.md).

  ## Minor findings
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The old deadline can pass before any delivery begins. The proposal must still be in the future at acceptance.
* ***Proposed Edit:***
  * Location: Replace the deadline sentence in step 6 and mirror at line 86
  * Change: Reject a proposed instant at or before server time at commit. If the old time has passed but the Episode is still waiting for an alarm or held and no delivery has started, allow a future move. Active publication begins for the affected Episode when its pre-write transaction commits. Reject a move during that work or unresolved exposure, regardless of force. After confirmed publication require --force. Another Episode being published does not alone block the move. Test each boundary with and without consent.

### [Issue 7] Exit status for reservations [egm-comprehension] - Severity: Major

**Decision:** Applied.

* **Affected Scope:** [Lines 141–151](../../cli-management.md#L141-L151) (Results and recovery, step 9)
* **Source:** [comprehension · Finding 3](comprehension_report.md) · egm-comprehension · Major
* **Discrepancy Description:** Exit code 1 covers “pending delivery,” but the document does not say whether an accepted reservation awaiting its future release counts as pending.
* **Rationale:** An agent cannot tell whether a successful Friday scheduling request should exit 0 or 1 today. Show the expected exit code and next action for a future reservation and for a due release still awaiting delivery.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The existing mutation result distinguishes scheduled from pending. An agent needs to know when it can stop.
* ***Proposed Edit:***
  * Location: Append to line 107
  * Change: An accepted future reservation with delivery scheduled exits 0 and needs no action. A due mutation awaiting delivery exits 1 with delivery pending and next action check --delivery. Do not repeat the edit. A successful read exits 0 even when a listed Episode is scheduled. Independent command errors retain their own exit codes.

### [Issue 8] Evidence of a completed release [egm-design, egm-implementation-readiness and egm-codebase-details] - Severity: Major

**Decision:** Applied. Store the six statuses directly. Omit both the release timestamp and the exposure flag.

* **Affected Scope:** [Lines 113–130](../../cli-management.md#L113-L130) (Scheduled release and publication, steps 3, 4 and 8)
* **Source:** [critic · egm-design-1-4](critic_report.md) · egm-design · Major
* **Discrepancy Description:** Withdrawal can remove previously advertised references and record applied absence.
* **Rationale:** A previously published Episode and a reservation that fell due during the hold can then look identical. Specify the link between a release and its retained evidence, reset rules and preservation across export and restore. Check status after withdrawal, restart and restore.
* **Source:** [implementation_readiness · R4](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Major
* **Discrepancy Description:** Withdrawal removes delivery references, and applied outcomes can represent presence or absence (`packages/worker/src/publication.ts:87,245–266`).
* **Rationale:** Title edits change desired identity (`packages/worker/src/show.ts:150–165`). The runner covers a whole Show (`packages/worker/src/index.ts:308–324`). Define the evidence and transaction for a completed release, the scope of active publication, and status precedence for pending or failed replacement. Cover title edits, audio changes, holds, cancellation, export, restore and cursor invalidation. Test a previously released Episode alongside one that falls due during a hold, and edits while another Episode publishes.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Step 8 already requires retention but withdrawal removes delivery references. A nullable timestamp on the Episode separates first publication from later replacements.
* ***Proposed Edit:***
  * Location: Add after line 94 and reference in steps 3, 4 and 8
  * Change: Persist released_at_ms (nullable UTC epoch milliseconds) and exposure_unconfirmed (boolean, initially false) in each Episode record. The release belongs to that Episode until cancellation, deletion or a change of publication instant. Reset released_at_ms on those transitions. Retain it on Show holds, title edits and audio replacements. Set it on first confirmed audio and feed success for the current release in the revision-checked completion transaction. A failed release or replacement shows error, a pending replacement retains the previous release label, and a due reservation without success remains scheduled. Preserve and validate both fields on export and restore. A restore hold still blocks delivery. Invalidate Episode cursors when displayed outcomes change. Test restart, restore and both kinds of Episode under a hold.

### [Issue 9] Archive performance checks [egm-design] - Severity: Major

**Decision:** Applied. Measure SQLite first and prioritize free-tier operation.

* **Affected Scope:** [Lines 238–238](../../cli-management.md#L238-L238) (Selecting Episodes, steps 5 and 12)
* **Source:** [critic · egm-design-1-5](critic_report.md) · egm-design · Major
* **Discrepancy Description:** SQLite may scan the archive repeatedly for title substrings, counts and sorted pages.
* **Rationale:** Define a budget and a response when it is exceeded. Measure SQL rows read, CPU, memory and total pagination cost at 100, 1,000 and larger Episode counts, including sparse matches and no matches.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The MVP already defines measurement against the configured execution budget. Reuse it before adding indexes or a search service.
* ***Proposed Edit:***
  * Location: Append to step 5
  * Change: At 100, 1,000 and a larger generated archive size, test sparse, late and absent title matches and full pagination. Record SQL rows read, R2 calls, CPU, memory and elapsed time separately per page and in total. Require zero Episode object reads and probes on lists, identical selections and each page within configured invocation limits. Report unavailable metrics explicitly. If a supported size exceeds budget, stop rollout and review the measured bottleneck.

### [Issue 10] Compatibility claim [egm-style] - Severity: Major

**Decision:** Skipped by author. Retain the existing production statement.

* **Affected Scope:** [Lines 66–66](../../cli-management.md#L66-L66) (Reads and archive compatibility)
* **Source:** [critic · egm-style-1-2](critic_report.md) · egm-style · Major
* **Discrepancy Description:** The claim that no production deployment exists exceeds the stated knowledge of production users.
* **Rationale:** Use “no known production users” consistently or identify the installation covered by the claim.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The stated decision at line 140 relies on known deployments. A public release makes stronger claims unverifiable.
* ***Proposed Edit:***
  * Location: Replace the second sentence of the compatibility paragraph
  * Change: There are no known production users of the previous format.

### [Issue 11] Require digests for selected TOML [egm-zoom-out] - Severity: Major

**Decision:** Applied.

* **Affected Scope:** [Lines 206–206](../../cli-management.md#L206-L206) (Steps 1 and 4)
* **Source:** [intermediate_zoom_out · Z4](intermediate_zoom_out_report.md) · egm-zoom-out · Major
* **Discrepancy Description:** The export schema uses objectRefSchema, which permits a null SHA-256.
* **Rationale:** Restore checks source identity with HEAD, while readMetadataSource requires a TOML digest. A snapshot could replace a working Show and leave its metadata unreadable. Require a digest on selected Show and Episode TOML references using the preparedRef constraint in packages/domain/src/contracts.ts. Keep inventory references unchanged. Test rejection in the CLI before staging and on the Worker before replacement.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** objectRefSchema in packages/domain/src/contracts.ts permits null SHA-256. The selected metadata schemas in packages/domain/src/export.ts use it. readMetadataSource requires a digest.
* ***Proposed Edit:***
  * Location: Append to step 4
  * Change: Share the preparedRef constraint from contracts.ts for every selected Show and Episode TOML reference in supported snapshots. Reject missing, null or malformed SHA-256 in the CLI before staging and in the Worker before destination replacement. Leave inventory reference rules unchanged. Test both rejection paths and unchanged destination state.

### [Issue 12] Freeze the management contract [egm-implementation-readiness and egm-codebase-details] - Severity: Major

**Decision:** Applied. Define primary API behavior here and keep exact types in TypeScript and Zod.

* **Affected Scope:** [Lines 78–97](../../cli-management.md#L78-L97) (Steps 1, 5, 6, 9 and 10)
* **Source:** [implementation_readiness · R3](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Major
* **Discrepancy Description:** Specify capability and preview paths, typed fields, valid combinations, unstaged TOML representation, query and cursor formats, page bounds, versioned responses and errors.
* **Rationale:** Use shared fixtures for unsupported Workers, missing consent, changed pages, uncertain submissions and unchanged requests. Explain how unchanged requests skip publication and how to preview a push larger than the 1 MiB request limit. Existing contracts assume staged references, and new acceptances invoke publication. See `packages/domain/src/contracts.ts:13–26`, `packages/worker/src/index.ts:210–227` and `packages/cli/src/api.ts:322–331`.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The MVP defines metadata.batch and staged references. Sharing fixtures keeps preview and acceptance aligned while allowing existing commands to retain their envelopes.
* ***Proposed Edit:***
  * Location: Insert after step 1
  * Change: Use authenticated GET /v1/capabilities → {protocol_version:1,guarded_metadata:1}. Missing support stops before staging (unsupported_worker, exit 1). Under /v1/shows/{showId}, POST preview takes the MVP metadata.batch payload with each metadata reference replaced by toml:string. In preview and submitted batches add original_sha256 (64 lowercase hex) to updates only. Episode updates carry intent (edit, schedule, publish or unpublish), proposed_at_ms (UTC integer for schedule or publish, otherwise null) and optional confirm_withdrawal:true only for a future move. Derive equivalent push intent from the original and proposed TOML. Verify against the proposed bytes. Include guards and consent in the submitted fingerprint. Keep Show confirmation separate. Reject duplicate targets and invalid combinations. Preview returns {protocol_version:1,observed_at_ms,changes:[{episode_id,fields,feed,audio,consent}]}, with null ID for Show, field names as strings, effects none/write/remove and consent none/yes/force. Reject oversized inline previews before staging (413 preview_too_large, exit 2). Do not split atomic batches. For a regular push exceeding the inline bound, check the compact request and guards before staging and validate staged references at acceptance. Return acceptance unchanged with operation_id and current revision for a no-op, without receipt or executor.

    Use snake_case query names matching flags, decimal positive integers, UTF-8 search, ISO dates or offset timestamps and an opaque cursor. Return {protocol_version:1,show,episodes,next_cursor} with at most 100 rows per page. Encode {version:1,show_id,query_hash,observed_at_ms,revision,delivery_hash,offset} as base64url JSON. Hash canonical normalized filters and sort separately from ordered delivery states affecting selection. Reject malformed cursors (400) and changed observations (409 selection_changed, exit 3). Keep existing commands’ JSON contracts. New CLI results use {version:1,command,data,issues,next_action,exit_code}, data null on errors or the typed read, preview or operation result with local_refresh. Use MVP issues. Map missing consent to exit 4, stale targets to 3, invalid input to 2 and uncertainty to 1. Pin success and failure examples in shared contract tests.

### [Issue 13] Version guards and test fixtures [egm-implementation-readiness and egm-codebase-details] - Severity: Major

**Decision:** Applied.

* **Affected Scope:** [Lines 204–206](../../cli-management.md#L204-L206) (Steps 3–5 and 7)
* **Source:** [implementation_readiness · R5](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Major
* **Discrepancy Description:** Pin control, Episode, schema, snapshot and envelope versions, including unchanged versions.
* **Rationale:** Inventory and cleanup have direct routes in `packages/worker/src/index.ts:60–81`. Cleanup reads Episode JSON independently in `packages/worker/src/cleanup.ts:37–44`. Identify a shared guard or include those modules. Verify that legacy and mixed data produce no writes through inventory, cleanup and alarms. Include `packages/worker/test/notification.test.ts:64`, whose version-1 fixture would otherwise become unsupported. See also the [intermediate review](intermediate_zoom_out_report.md) for digest validation.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The SQL layout stays intact. A shared compatibility check must also cover routes outside normal acceptance. packages/worker/test/notification.test.ts:64 builds a control record directly.
* ***Proposed Edit:***
  * Location: Append to step 3
  * Change: Keep schema_meta.schema_version, protocol_version, ledger, outcome and delivery record versions at 1. Use record_version 2 for Show control and Episode, snapshot_version 2 and format_version 2. Before any data access beyond compatibility checks or mutation, check the Show and reject mixed Episode versions. Route inventory, cleanup, exports, restores, reads, writes and alarms through this guard in index.ts and storage.ts. Allow an empty destination. Report unsupported_data_version without mutation. Extend packages/worker/test/notification.test.ts with a supported control fixture and exercise legacy and mixed records through routing, inventory, cleanup and alarm tests.

### [Issue 14] Buildable phases and capability rollout [egm-implementation-readiness and egm-codebase-details] - Severity: Major

**Decision:** Applied. Use four phases and deploy only after all checks.

* **Affected Scope:** [Lines 188–240](../../cli-management.md#L188-L240) (Detailed Implementation Plan)
* **Source:** [implementation_readiness · R6](implementation_readiness_report.md) · egm-implementation-readiness and egm-codebase-details · Major
* **Discrepancy Description:** A required guard in step 1 breaks existing constructors in `packages/cli/src/main.ts:238–246` until step 10.
* **Rationale:** Stored record and export changes also depend on one another. Step 5 advertises support before steps 6–8 enforce it. Group dependent changes into buildable phases with type checks and relevant tests. Add a negative capability test and advertise support only after enforcement works.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The API must not advertise a feature whose consent and replay rules are incomplete. Existing operation constructors rely on the inferred types.
* ***Proposed Edit:***
  * Location: Insert before step 1
  * Change: Treat steps as work groups. Phase A adds parallel schemas and pure logic (1–2), with domain tests. Phase B lands storage, export, restore and Worker enforcement together (3–8), keeping old constructors buildable and disabling capability advertisement. Run domain and Worker suites, including a negative capability test. Phase C switches CLI constructors, fixtures and Worker routing together (9–11), rejects unguarded metadata writes and enables the capability only after end-to-end enforcement passes. Run all three suites. Typecheck each phase. Complete integration and documentation (12–13) before deploying Worker first, then CLI. Do not deploy intermediate phases.

### [Issue 15] File boundaries and local integration [egm-codebase-details] - Severity: Major

**Decision:** Applied.

* **Affected Scope:** [Lines 190–240](../../cli-management.md#L190-L240) (Detailed Implementation Plan, steps 12–13)
* **Source:** [implementation_readiness · R7](implementation_readiness_report.md) · egm-codebase-details · Major
* **Discrepancy Description:** The reviewer found every named existing path.
* **Rationale:** The plan marks new files only. Supply one list of paths with create, modify or delete actions. The integration entry point is `scripts/local-integration.test.ts`, which imports the named CLI test. Include the fixture prerequisite in `docs/verification.md:210–211`.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Line 144 already distinguishes existing and new paths. The useful clarification is the exact test entry point. docs/verification.md describes the local-only bridge.
* ***Proposed Edit:***
  * Location: Append to lines 144 and 168
  * Change: Create only files marked new. Modify the other named implementation, test and documentation files. Delete none. Treat test runners and configurations referenced solely for invocation as read-only. For integration, build the CLI and start the two local Wrangler fixtures described in docs/verification.md, then run env CASTLOOP_LOCAL_INTEGRATION_ORIGIN=http://127.0.0.1:18787 bun test scripts/local-integration.test.ts. Never deploy the fixture.

### [Issue 16] Episode cursor scope [egm-zoom-out] - Severity: Nit

**Decision:** Applied. Keep cross-Show discovery independent.

* **Affected Scope:** [Lines 74–76](../../cli-management.md#L74-L76) (Selecting Episodes and step 5)
* **Source:** [zoom_out · Z3](zoom_out_report.md) · egm-zoom-out · Nit
* **Discrepancy Description:** See [Selecting Episodes](../../cli-management.md#selecting-episodes) and step 5.
* **Rationale:** A single revision cannot describe discovery across Shows. Specify that selection consistency applies to Episode pages within one Show. Reuse the per-Show snapshot pattern in `packages/worker/src/storage.ts`. Keep the existing Show discovery cursor and partial results.

  ## Independent alternatives review — egm-inventive-catalyst
* **Source:** [intermediate_zoom_out · Z3](intermediate_zoom_out_report.md) · egm-zoom-out · Nit
* **Discrepancy Description:** Limit the observation and revision guarantee to Episode pages within one Show.
* **Rationale:** Preserve partial errors and existing cross-Show discovery.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Discovery spans independent Show revisions.
* ***Proposed Edit:***
  * Location: Replace “Bind each cursor” at line 154
  * Change: Bind each Episode cursor within one Show

### [Issue 17] Show holds [egm-comprehension] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 128–128](../../cli-management.md#L128-L128) (Scheduled release and publication)
* **Source:** [comprehension · Finding 4](comprehension_report.md) · egm-comprehension · Nit
* **Discrepancy Description:** The document uses “stopped Show,” “Show hold,” “restore hold” and “Show withdrawal” without explaining how they relate.
* **Rationale:** A reader could infer that `show publish` clears every hold. Briefly distinguish an administrator stop from a restore hold and link to the existing restore controls.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Readers need to know which operation can resume delivery.
* ***Proposed Edit:***
  * Location: Insert after line 94
  * Change: A Show stop is an administrator setting. Withdrawal removes public resources. A restore hold independently suspends delivery until restore-resume succeeds. Running show publish cannot clear a restore hold. See [MVP restore controls](../../castloop-mvp.md#6-export-and-restore).

### [Issue 18] Pending requests and receipts [egm-comprehension] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 153–155](../../cli-management.md#L153-L155) (Results and recovery)
* **Source:** [comprehension · Finding 5](comprehension_report.md) · egm-comprehension · Nit
* **Discrepancy Description:** The text introduces a matching receipt, a displaced receipt, an outstanding guarded receipt and a submitted fingerprint without explaining their relationship to the CLI’s pending operation record.
* **Rationale:** A short explanation of what the server retains, how it recognizes a replay and how an administrator knows a receipt is still outstanding would make the retry and rollback instructions easier to follow.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The retry and rollback instructions assume the reader knows what is retained.
* ***Proposed Edit:***
  * Location: Insert before line 109
  * Change: The CLI keeps the original pending request until it knows the result. The Show keeps only its latest accepted operation ID, fingerprint and response. The fingerprint is a digest of the canonical request. A newer acceptance replaces this receipt. Inspect pending local requests on each workspace before rollback and resolve any uncertain outcome first.

### [Issue 19] Diagram alignment [egm-structural] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 47–48](../../cli-management.md#L47-L48) (Components and data flow)
* **Source:** [critic · egm-structural-1-1](critic_report.md) · egm-structural · Nit
* **Discrepancy Description:** The verification branch ends one column to the right of the Durable Object connector.
* **Rationale:** Remove one dash. The reviewer found no other structural issue with headings, tables, lists, fences, links or the alternatives rationale.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The connector is in column 59 while the vertical rule is in column 58.
* ***Proposed Edit:***
  * Location: Replace the line 48 suffix
  * Change: verify ──┤

### [Issue 20] Release time wording [egm-style] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 11–11](../../cli-management.md#L11-L11) (Overview)
* **Source:** [critic · egm-style-1-3](critic_report.md) · egm-style · Nit
* **Discrepancy Description:** Release time
* **Rationale:** Use “confirm the scheduled release time” because a preview can establish only the earliest release time.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Preview predicts the earliest time only.
* ***Proposed Edit:***
  * Location: Replace “confirm when it will go live”
  * Change: confirm the scheduled release time

### [Issue 21] Snapshot terminology [egm-style] - Severity: Nit

**Decision:** Applied. Explain R2 dependencies once and use management exports thereafter.

* **Affected Scope:** [Lines 66–186](../../cli-management.md#L66-L186) (Compatibility and alternatives)
* **Source:** [critic · egm-style-1-4](critic_report.md) · egm-style · Nit
* **Discrepancy Description:** The MVP export depends on separately retained R2 objects.
* **Rationale:** Use “management exports” or “snapshots” to avoid implying a self-contained backup.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The management export depends on retained R2 objects.
* ***Proposed Edit:***
  * Location: Replace “backups” in lines 66 and 140
  * Change: management exports that reference separately retained R2 objects

### [Issue 22] Unmeasured intervals [egm-style] - Severity: Nit

**Decision:** Declined. Keep the existing text.

* **Affected Scope:** [Lines 136–177](../../cli-management.md#L136-L177) (Local refresh and alternatives)
* **Source:** [critic · egm-style-1-5](critic_report.md) · egm-style · Nit
* **Discrepancy Description:** Describe the interval from final hash check to replacement and the interval from alarm to recorded delivery.
* **Rationale:** Terms such as “small,” “short” and “usual” suggest estimates without measurements.
* ***AI Suggestion:*** DECLINE
* ***Justification:*** Line 102 already describes the precise race and line 92 defines the start and end of delivery. The adjectives supply no operational thresholds. Keep the existing text for this pass.
* ***Proposed Edit:***
  * Location: Lines 102, 123 and 131
  * Change: No edit.

### [Issue 23] JSON mode [egm-style] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 220–220](../../cli-management.md#L220-L220) (Step 9)
* **Source:** [implementation_readiness · R9](implementation_readiness_report.md) · egm-style · Nit
* **Discrepancy Description:** R9 — Limit JSON requirements to JSON mode
* **Rationale:** Qualify the single-document stdout rule with “In JSON mode” and preserve versioning and prompt suppression on parser errors.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Parser failures must follow the selected output mode.
* ***Proposed Edit:***
  * Location: Replace the stdout sentence
  * Change: In JSON mode emit exactly one versioned JSON document on stdout, including on parser errors, and never prompt.

### [Issue 24] Refresh uncertainty [egm-style] - Severity: Nit

**Decision:** Applied.

* **Affected Scope:** [Lines 224–224](../../cli-management.md#L224-L224) (Step 11)
* **Source:** [implementation_readiness · R10](implementation_readiness_report.md) · egm-style · Nit
* **Discrepancy Description:** R10 — Identify what is uncertain during local refresh
* **Rationale:** Distinguish a superseding remote selection from a failed reference check. Both skip local replacement. An uncertain submission follows the separate retry process.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** An accepted edit with a failed read-back should not trigger retry.
* ***Proposed Edit:***
  * Location: Replace the sentence starting “If superseded”
  * Change: If another remote selection superseded the accepted bytes or the reference cannot be verified, skip local replacement, retain the baseline and advise inspection and pull. Retry only an uncertain submission.
