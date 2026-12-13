## cli-management.md

*   **[High] Unexplained deviation**: An uncertain creation can be reported as rejected after a later edit displaces its receipt.
    *   Design: docs/designs/cli-management.md:155 Keep an unmatched retry uncertain on revision mismatch and preserve the pending operation.
    *   Code: packages/worker/src/show.ts:259-266 limits UncertainReplay to batches with an update. A create-only retry falls through to RevisionConflict. packages/worker/src/index.ts:265-267 maps this to rejection and packages/cli/src/main.ts:381-391 removes the receipt and exits 3.
    *   Priority: An agent may recreate an Episode that was already accepted because it lost the evidence needed to reconcile the original request.
    *   Proposed action: Code change

*   **[High] Unexplained deviation**: Preview can promise publication or hide a withdrawal when readiness checks fail.
    *   Design: docs/designs/cli-management.md:210 Use the same validation and delivery decision in preview and acceptance.
    *   Code: packages/worker/src/management.ts:102-126 uses publish flags, status and due time. packages/worker/src/show.ts:274-275,290-292,320-325 checks Show readiness and audio. packages/domain/src/selection.ts:30-32 and packages/worker/src/publication.ts:184-202 exclude invalid Episodes and remove public media.
    *   Priority: An administrator can approve an apparently harmless change whose actual effect is removal of a public MP3, or expect a missing MP3 to be published.
    *   Proposed action: Code change

*   **[High] Unexplained deviation**: An oversized push can leave a pending operation that the CLI cannot read.
    *   Design: docs/designs/cli-management.md:95 Preflight the compact request size and guards before staging the atomic batch.
    *   Code: packages/cli/src/main.ts:249-270 uploads TOML and saves the receipt before packages/cli/src/api.ts:296-298 checks the 1 MiB limit. packages/cli/src/workspace.ts:124-135,145-148 writes the larger receipt without a bound and rejects it on read.
    *   Priority: An operation that never reached the Worker can block subsequent work and cannot be retried through the normal receipt path.
    *   Proposed action: Code change

*   **[High] Unexplained deviation**: Editing a failed Episode can clear the rescheduling guard before delivery recovers.
    *   Design: docs/designs/cli-management.md:109 Reject future moves during publishing or unresolved delivery failure even with force.
    *   Code: packages/worker/src/show.ts:414-420 converts a ready, failed Episode to scheduled on a title edit. Lines 151-154,326,369-371 and 159-166 replace a changed target identity with pending. Lines 337-340 then test only the current status and failed outcome. packages/worker/src/index.ts:377-378 can perform Show withdrawal instead of resolving Episode delivery.
    *   Priority: A later move can proceed while a previously failed delivery is still unresolved, for example after a title change during a Show stop.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: The CLI misclassifies a valid unchanged response as uncertain and omits the operation ID on a local no-op.
    *   Design: docs/designs/cli-management.md:95 Return unchanged with the operation ID and current revision, with exit 0 per line 145.
    *   Code: packages/worker/src/index.ts:268 returns unchanged. packages/cli/src/api.ts:329-334 permits only accepted and already_accepted. Passing a synthetic HTTP 200 unchanged response to submitOperation reproduced UncertainOperationError. packages/cli/src/management.ts:184-187 omits the ID on local short circuit.
    *   Priority: A caller can be directed to retry an operation that made no change.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Failed withdrawal recovery can leave a cancelled Episode in error after successful removal.
    *   Design: docs/designs/cli-management.md:126 Return cancelled Episodes to draft or unpublished according to readiness.
    *   Code: packages/worker/src/candidate.ts:117 selects withdraw. packages/worker/src/publication.ts:245-256,278-281 sets error on failure but maps a successful withdraw to null, skipping the status update.
    *   Priority: A recovered Episode can still appear in the error filter and prompt unnecessary recovery.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: A local receipt deletion error can hide confirmed remote acceptance.
    *   Design: docs/designs/cli-management.md:97 Keep acceptance, delivery and refresh details visible after local failures.
    *   Code: packages/cli/src/management.ts:219-233 removes the pending file before rendering the response. If removal throws, printFailure at lines 96-107 receives only the operation ID and error.
    *   Priority: An agent cannot distinguish a completed remote update from a failed submission.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: The compatibility error code disappears on several CLI paths.
    *   Design: docs/designs/cli-management.md:66 Report unsupported_data_version for legacy data and identify affected Shows.
    *   Code: packages/worker/src/index.ts:566-570 sends the issue code but packages/cli/src/api.ts:153-155 keeps only path and message. packages/cli/src/restore.ts:13-16 converts old envelopes to generic usage errors. packages/worker/src/restore.ts:29 and packages/worker/src/index.ts:125-129 map invalid versions to malformed_input.
    *   Priority: Automation cannot reliably distinguish an incompatible installation or export from other failures.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Direct writes may fail on a missing route before the upgrade check runs.
    *   Design: docs/designs/cli-management.md:105 Give upgrade instructions when the Worker lacks guarded metadata support.
    *   Code: packages/cli/src/management.ts:133,193-194,208 requests detail and preview before calling requireGuards. packages/cli/src/api.ts:354-359 supplies the upgrade message only in the capability check.
    *   Priority: An old Worker can look like a missing Episode or Show instead of an installation requiring upgrade.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: An individual oversized preview TOML gets HTTP 400 instead of 413.
    *   Design: docs/designs/cli-management.md:95 Return preview_too_large for oversized previews including the per-file bound.
    *   Code: packages/domain/src/contracts.ts:152-153 rejects TOML over 256 KiB. packages/worker/src/management.ts:92-94 and packages/worker/src/index.ts:48-49 map the schema failure to malformed input. Only the whole-body limit at packages/worker/src/index.ts:505-506 produces 413.
    *   Priority: A client cannot distinguish a size issue from malformed metadata for a request below 1 MiB.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Interrupted local ID recovery bypasses the management JSON contract.
    *   Design: docs/designs/cli-management.md:97 New management commands must consistently return version, command, data, issues, next_action and exit_code.
    *   Code: packages/cli/src/main.ts:21-27,415-420 emits only version, error and exit_code in the pre-action hook and suppresses normal error rendering.
    *   Priority: An agent parsing the documented fields cannot reliably detect the required recovery step.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: The tested transition validator is disconnected from persisted Episode transitions.
    *   Design: docs/designs/cli-management.md:198 Share validation of the six statuses and their transitions.
    *   Code: packages/domain/src/management.ts:7 defines transitionEpisode. A repository search for transitionEpisode finds callers only in packages/domain/test/management.test.ts:35-42. packages/worker/src/show.ts:414-420 and packages/worker/src/publication.ts:138-140,278-280 implement separate decisions.
    *   Priority: The transition tests can stay green when storage permits a forbidden transition.
    *   Proposed action: Code change

*   **[Medium] Missing implementation**: The Worker tests omit the publication crossing between preview and acceptance.
    *   Design: docs/designs/cli-management.md:210 Advance time between preview and commit and test both force values, interrupted delivery and unrelated publication.
    *   Code: packages/worker/test/management.test.ts:23-42 previews a Show title. Lines 57-79 change status between list pages. Searching packages/worker/test for confirm_withdrawal or releaseDecision found no such test. packages/cli/integration/local-integration.test.ts:207-226 schedules first and reschedules after release.
    *   Priority: The boundary that protects a just-published Episode from accidental withdrawal lacks a regression test.
    *   Proposed action: Code change

*   **[Medium] Missing implementation**: The direct-edit recovery tests omit failure between file replacement and baseline persistence.
    *   Design: docs/designs/cli-management.md:224 Exercise failed rename, failure after rename and guarded replay across an unrelated edit.
    *   Code: packages/cli/test/workspace.test.ts:334-356 calls refreshTarget and recordAcceptedOperation separately. Searching packages/cli/test for finishDirect and local_refresh found no end-to-end fault injection covering these steps.
    *   Priority: A successful server change followed by a filesystem failure can leave the client unable to reconcile its baseline.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: Overdue labels appear only in Show info.
    *   Design: docs/designs/cli-management.md:76 Mark overdue scheduled reservations in text.
    *   Code: packages/cli/src/management.ts:124-129,137-141 prints status and time without the overdue marker in Episode list and info. Only next_reservation uses the marker.
    *   Priority: A delayed reservation is easy to overlook in a table.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: Pending immediate delivery advice omits --delivery.
    *   Design: docs/designs/cli-management.md:151 Direct the caller to check --delivery for incomplete immediate work.
    *   Code: packages/cli/src/management.ts:225-230 suggests plain check or pull. packages/cli/src/main.ts:376-378 also suggests plain check on retry.
    *   Priority: Following the suggestion skips live feed and range probes.
    *   Proposed action: Code change

*   **[Low] Missing implementation**: Failure logs omit the scheduled instant.
    *   Design: docs/designs/cli-management.md:155 Include the scheduled instant alongside trigger, target, revision and error code.
    *   Code: packages/worker/src/publication.ts:219-220 and packages/worker/src/index.ts:398-399 emit failure events without the scheduled instant.
    *   Priority: Operators need a second lookup to correlate failures with a reservation.
    *   Proposed action: Code change

*   **[Low] Missing implementation**: No automated comparison exercises multi-page text and JSON selections.
    *   Design: docs/designs/cli-management.md:220 Compare the same ordered selections across pages in both output formats.
    *   Code: packages/cli/test/commands.test.ts:1038-1049 forces JSON and limit 1. packages/cli/integration/local-integration.test.ts:205 and packages/cli/integration/live.ts:91 use the same restriction. Searching packages/cli/test and packages/cli/integration for Episode list calls found no parity test.
    *   Priority: Formatting or limit changes could silently alter the selection seen by one audience.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: The document still labels the entire implementation as pending.
    *   Design: docs/designs/cli-management.md:4 The status describes the approved plan as awaiting implementation.
    *   Code: packages/cli/src/management.ts:236-251 registers the management commands and packages/worker/src/index.ts:491-509 exposes the corresponding reads and preview in 04a4ac6.
    *   Priority: The wording can cause the next maintainer to restart work before reconciling the remaining differences.
    *   Proposed action: Design correction

## cli-management.md — Recheck at 2c161d1

*   **[High] Unexplained deviation**: A Show preview can hide the withdrawal of published Episodes.
    *   Design: docs/designs/cli-management.md:95,103,213 require preview to report feed and audio effects using the publication decision.
    *   Code: packages/worker/src/management.ts:110-117 reports audio none for an enabled Show that stays enabled and only examines explicitly submitted Episodes. Changing an episodic Show to serial invalidates unnumbered Episodes under packages/domain/src/readiness.ts:64. packages/worker/src/candidate.ts:135-149,179-183 evaluates the whole archive and excludes them. packages/worker/src/publication.ts:225-240 removes their public audio.
    *   Priority: A Show-only API preview can conceal removal of multiple live MP3s. The direct CLI update currently limits fields to title and description.
    *   Proposed action: Code change

*   **[High] Unexplained deviation**: A displaced receipt for audio, artwork, deletion or delivery migration can still produce a definitive rejection on retry.
    *   Design: docs/designs/cli-management.md:156-158 require an uncertain outcome, exit 1 and pending request retention when a retry has no matching receipt and the revision changed.
    *   Code: packages/worker/src/show.ts:22-28,175-181,228-234,288-304 dispatches these media and deletion operations before the metadata replay check. packages/worker/src/index.ts:231-234,283-287 omits replay for delivery.set. The resulting revision conflict is a rejection at packages/worker/src/index.ts:270-272,689-690. packages/cli/src/main.ts:401-412 removes the pending request and returns exit 3.
    *   Priority: After a successful operation loses its response and a later edit replaces the receipt, an administrator can be told the change never happened and lose the request needed for reconciliation.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: An unrelated invalid Episode can turn a successful future reservation into a failure result.
    *   Design: docs/designs/cli-management.md:144-154,223 specify delivery scheduled, exit 0 and no next action for an accepted future reservation.
    *   Code: packages/worker/src/index.ts:398-401 returns blocked for any invalid Episode before checking the next alarm. Lines 240-250 narrow only scheduled or applied results to the submitted targets. packages/cli/src/management.ts:273-278 returns exit 1 for blocked even when the requested Episode is valid and scheduled.
    *   Priority: An agent can treat a saved reservation as failed solely because a different enabled Episode lacks an MP3.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: The local integration test still expects the former displaced creation result.
    *   Design: docs/designs/cli-management.md:158,233-239 require uncertain replay handling and a local integration check across workspaces.
    *   Code: packages/cli/integration/local-integration.test.ts:263-281 loses a successful Show creation response, accepts another edit and expects rejected with exit 3. packages/worker/src/show.ts:300-304 and packages/cli/src/api.ts:345 now produce uncertainty. packages/cli/test/commands.test.ts:148-152 expects unknown, exit 1 and a retained receipt.
    *   Priority: The documented integration check would reject the corrected behavior and cannot validate the subsequent pull as written.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Preview accepts creation identities that submission rejects.
    *   Design: docs/designs/cli-management.md:105,199,213 require unused identities, GUID checks and consistent preview validation.
    *   Code: packages/worker/src/management.ts:20-25,117-128 hides deleted rows when checking for collisions and does not validate the proposed GUID beyond the nonempty string in packages/domain/src/contracts.ts:130. packages/worker/src/show.ts:327-332,378-381 rejects reused tombstones, malformed UUID URNs and existing GUIDs.
    *   Priority: An API client can stage a batch after a successful preview even though a known identity conflict will reject the entire batch.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: The plan places search in SQLite while the Worker filters and sorts in TypeScript.
    *   Design: docs/designs/cli-management.md:241 specifies keeping search in SQLite.
    *   Code: packages/worker/src/management.ts:15-17,76-89 loads every Episode record per page. packages/domain/src/management.ts:17-36 performs title matching and sorting in memory. docs/verification.md:172-187 records the measured read cost.
    *   Priority: The wording can mislead maintainers estimating query cost. Document the measured implementation and its limits before considering optimization.
    *   Proposed action: Design correction

## cli-management.md — Recheck at 9a5295b

*   **[High] Unexplained deviation**: After restore-resume clears the hold, an imported `published` Episode can still appear published while its public files are missing.
    *   Design: docs/designs/cli-management.md:126-130,215,223 preserve status in the held snapshot, require confirmed audio and feed inclusion for publication, and require interruption handling during restore.
    *   Code: packages/worker/src/restore.ts:56-63 imports statuses and outcomes. packages/worker/src/index.ts:176-188,204-208 clears the hold and delivery references before rebuilding, leaving eligible Episodes with their imported status and outcome. packages/worker/src/publication.ts:162-178 excludes applied outcomes from the transition and skips published rows. An interruption before the feed write at lines 249-251 can leave the enabled Show reporting published indefinitely.
    *   Priority: A caller can report a restored release as available even after an interrupted rebuild left it inaccessible.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Resuming an active restored Show can turn a fully prepared disabled Episode from `unpublished` into `draft`.
    *   Design: docs/designs/cli-management.md:119-124,130,215 distinguish disabled Episodes by readiness and preserve their status through export and restore.
    *   Code: packages/worker/src/candidate.ts:137-145 returns a withdrawal decision without readiness facts for disabled Episodes. packages/worker/src/index.ts:183-187 overwrites readiness with false for that decision. On successful withdrawal packages/worker/src/publication.ts:324-328 recomputes the status through packages/worker/src/storage.ts:69-72, which then returns draft even when the imported TOML and MP3 are complete.
    *   Priority: The administrator can be told that a ready Episode needs repairs after a successful restore.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: An identical schedule request can bypass the server's time and delivery checks, including during dry runs.
    *   Design: docs/designs/cli-management.md:28,105,113 require future instants and reject scheduling during publication or unresolved failure even with force.
    *   Code: packages/cli/src/management.ts:210-220,228-243 returns success locally when the serialized TOML is unchanged. For an enabled Episode with an explicit timezone, supplying the identical past publication timestamp can take this branch. packages/worker/src/management.ts:155-159 and packages/worker/src/show.ts:452-464 would check this intent before skipping unchanged content.
    *   Priority: A human or agent testing a past reservation can receive exit 0 without the server checking the request.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: Preview can report no feed effect even when acceptance rewrites and purges the feed.
    *   Design: docs/designs/cli-management.md:97,105,219 require previews to describe feed and audio effects using the same decision as submission.
    *   Code: packages/worker/src/management.ts:160-166 returns feed none for a valid future reservation with no previous delivery. On an active healthy Show, packages/worker/src/index.ts:393-402 still applies the complete candidate and packages/worker/src/publication.ts:244-251 deletes, writes and purges feed.xml. packages/worker/test/updates.test.ts:60 also expects none for an undelivered Episode without audio.
    *   Priority: The caller cannot distinguish unchanged membership in RSS from the absence of a public file write.
    *   Proposed action: Design correction

*   **[Low] Missing implementation**: The preview contract omits the affected feed and audio paths.
    *   Design: docs/designs/cli-management.md:219 asks for the observed time and affected feed and audio paths.
    *   Code: packages/domain/src/contracts.ts:160-165 accepts only the target ID, fields, effect enums and consent in each change. packages/worker/src/management.ts:139-142,164-170 supplies no path and packages/cli/src/management.ts:245-248 prints only effects, fields, consent and optional publication time.
    *   Priority: Clients expecting explicit paths must obtain or derive them separately.
    *   Proposed action: Design correction

*   **[Low] Unexplained deviation**: Failure events do not consistently include the required diagnostic fields.
    *   Design: docs/designs/cli-management.md:164,223 require trigger, target, revision, scheduled instant or null, and an error code.
    *   Code: packages/worker/src/publication.ts:103-104 omits scheduled_at_ms on show_withdrawal_failed. packages/worker/src/index.ts:208,257,347 logs only the event, Show ID and message for restore, acceptance and alarm executor exceptions, unlike the preparation failure at lines 407-419.
    *   Priority: Operators cannot correlate these exceptional failures with a release using the documented log fields.
    *   Proposed action: Code change

### Final disposition for v0.2.0

The CLI management review is closed. [Deferred items](../../../backlog.md) cover H1 and M1 (P2) and L2 (P3). M2 is accepted as a local no-op. M3 and L1 are resolved by clarifying the [preview contract](../../cli-management.md#editing-and-acceptance). The effects refer to the target's public content and omit file paths.
