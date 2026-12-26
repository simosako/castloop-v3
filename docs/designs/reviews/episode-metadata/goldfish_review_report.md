Status: resolved

# Goldfish Annotated Review Report

**Target** [docs/designs/episode-metadata.md](../../episode-metadata.md), lines 1–530. All six Major and four Nit findings from the [consolidated review](consolidated_review_report.md) were accepted and applied to the design. Line ranges refer to the reviewed draft. Implementation and runtime checks are still pending.

## Prioritized Findings & AI Suggestions

### A1 — Contact details in credits [Comprehension] — Major

* **Affected scope** [Credit selection and RSS output](../../episode-metadata.md#credit-selection-and-rss-output), lines 224–238.
* **Discrepancy** The rule excludes bare addresses but leaves mixed values ambiguous.
* **Rationale** An imported display credit may expose an address through the public feed.
* **AI suggestion** PROPOSE FIX
* **Justification** Two common forms preserve explicit names without a mailbox parser. Dropping an ambiguous source still permits a safe lower-priority field.
* **Proposed edit** Replace the first sentence at line 232 with the following text.

> For each Show and Episode credit candidate, trim whitespace and accept a plain display name. For a single unambiguous `Name <address>` or `address (Name)`, take only the name. Skip bare addresses, multiple mailboxes and ambiguous mixtures. Never accept a remaining address as a name. Never derive a credit from an address or administrator contact. Continue in the listed order. If no safe name remains, omit the credit and let the Episode inherit. Compare only extracted names. Never echo contact addresses in credit diagnostics. Report author_email_removed as info when a safe name survives at the same scope, otherwise as warning.

Test all three fields at both scopes. Verify the generated credit fields, RSS and diagnostics without altering the private administrator contact.

### A2 — Isolate an unavailable cover [Design Critic] — Major

* **Affected scope** [Public artwork and publication](../../episode-metadata.md#public-artwork-and-publication), lines 166–177.
* **Discrepancy** The design promises an Episode-level block, but the current verification batch rejects on one failed check.
* **Rationale** A missing image could prevent unrelated scheduled releases.
* **AI suggestion** PROPOSE FIX
* **Justification** Reuse Episode decisions and existing delivery recovery. A failed request does not prove absence.
* **Proposed edit** Add after line 170.

> If the selected private cover is confirmed missing, block that version and continue with other eligible Episodes. Omit a first release. Keep a working published version during a failed replacement while publication remains intended. Explicit withdrawal or deletion takes precedence. On an inconclusive lookup use the existing delivery failure path and preserve working copies. Record the failure and notify the administrator when configured. Test three simultaneous releases with valid, missing and inherited covers, a failed replacement and an inconclusive lookup.

### A3 — Same-byte rename [Zoom Out] — Major

* **Affected scope** [Design](../../episode-metadata.md#public-artwork-and-publication), original lines 141–160.
* **Discrepancy and rationale** The private key changes even when the public path stays fixed. Clearing the destination first could remove a working image.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Compare verified delivery paths before planning deletes and copies. Test failed feed writes after renames and explicit recovery of missing copies.

### A4 — Probe pagination [Readiness and Codebase Details] — Major

* **Affected scope** [Design](../../episode-metadata.md#phase-e--preserve-diagnostics-across-import-local-checks-and-upload), original lines 471–488.
* **Discrepancy and rationale** Two probes per row can jump from 49 to 51 and violate the response limit.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Allocate one ordered row per role and resume after the last emitted row. Test 51 private probes, public paths and boundary issues.

### A5 — Stable readiness codes [Codebase Details] — Major

* **Affected scope** [Design](../../episode-metadata.md#diagnostics-from-import-through-verification), original lines 471–482.
* **Discrepancy and rationale** Generic codes conflate missing and invalid media.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Preserve codes in all adapters. Exempt only expected show_cover_missing and episode_audio_missing pairs during private registration. Test unsuppressed final checks.

### A6 — Protocol cutover [Readiness and Codebase Details] — Major

* **Affected scope** [Design](../../episode-metadata.md#phase-a--define-the-contracts-and-storage-boundary), original lines 352–384.
* **Discrepancy and rationale** Changing the protocol before consumers and fixtures breaks the Phase A checkpoint.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Keep the existing delivery_refs shape and distinguish Episode covers by target prefix. Update producers, readers and positive fixtures together. Run typecheck and all affected suites.

### N1 — Artwork reuse [Design and Style] — Nit

* **Affected scope** [Design](../../episode-metadata.md#goals), original lines 40–42.
* **Discrepancy and rationale** The original goal could imply sharing custom assets across Episodes.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Restrict reuse to matches with Show artwork. Defer cross-Episode download caching.

### N2 — Rehearsal evidence [Comprehension and Style] — Nit

* **Affected scope** [Design](../../episode-metadata.md#verification-plan), original lines 20–23 and 518–521.
* **Discrepancy and rationale** The trial records field counts. The snapshot and exact notices need reproducible checks.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Use author field counts, a private offline request callback, an image request count and the two specific HTML notices.

### N3 — Recovery and cleanup [Design and Style] — Nit

* **Affected scope** [Design](../../episode-metadata.md#phase-d--publish-withdraw-and-recover), original lines 155–177 and 440–452.
* **Discrepancy and rationale** Readers need a recovery route, an exact retirement condition and coverage of selected private covers.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Link rebuild guidance. Keep check read-only. Require successful feed write and purge. Test retention during scheduling, replacement and withdrawal.

### N4 — Diagnostic presentation [Style] — Nit

* **Affected scope** [Design](../../episode-metadata.md#phase-e--preserve-diagnostics-across-import-local-checks-and-upload), original lines 258–261 and 469–479.
* **Discrepancy and rationale** The phase title implied every command shared this behavior. Group size was unspecified.
* **AI suggestion** PROPOSE FIX (accepted)
* **Applied edit** Scope formatting to import, check --local and import upload. Leave the listing cutoff to the CLI without affecting issue counts.
