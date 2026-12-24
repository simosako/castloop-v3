## migration.md

*   **[High] Unexplained deviation**: H1 — A failed start can leave the Show forwarding to an unusable destination with no way to cancel.
    *   Design: docs/designs/migration.md:36,158-161,172-174 require recovery and cancellation with original delivery verified before unlocking. Finish is the point after which cancellation is prohibited.
    *   Code: packages/worker/src/redirect.ts:15-22,68-82,93-97 freeze edits and expose the destination during pending start. packages/cli/src/redirect.ts:91-104,121-139 reject cancellation or a different destination and require the same destination to validate again. If it disappears between the two probes, neither completion nor cancellation is possible through the CLI.
    *   Priority: P1 because a third-party feed failure can leave subscribers stranded and the administrator unable to resume hosting without that third party.
    *   Proposed action: Code change

*   **[High] Unexplained deviation**: H2 — An archive above 64 GiB can be downloaded with a raised budget but cannot pass the subsequent offline check or upload.
    *   Design: docs/designs/migration.md:67-75,81-87 provide an adjustable aggregate download budget and repeated verification of the saved workspace before upload.
    *   Code: packages/cli/src/import.ts:18-21,109-112,126-137 omit the budget from the inventory and charge retained files against the default on every invocation. packages/cli/src/download.ts:6,56-58 enforce that limit. packages/cli/src/main.ts:137-138 offer no override for the local check and packages/cli/src/import-upload.ts:23-24 reject an override and pass empty options.
    *   Priority: P1 for large transfers because a successful download can consume the entire archive bandwidth before reaching a permanent upload blocker.
    *   Proposed action: Code change

*   **[Medium] Missing implementation**: M1 — Restore releases its hold without confirming actual feed routing.
    *   Design: docs/designs/migration.md:235 requires routing verification before release because a database rewind cannot restore external rules.
    *   Code: packages/worker/src/publication.ts:15-36 validate configured origins and purge caches. packages/worker/src/restore.ts:287-297 commit and release immediately after writing and purging. packages/cli/src/restore.ts:89-91 end at finalize with no public routing check.
    *   Priority: P2 because a restored database can appear ready while a stale external rule still sends subscribers elsewhere.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: M2 — A metadata request can supply an arbitrary imported GUID without opting into the private import safeguards.
    *   Design: docs/designs/migration.md:93,111,209 restrict arbitrary source identities to imports and require private, revision-checked registration.
    *   Code: packages/domain/src/contracts.ts:197-206 accept an imported identity with import_only absent. packages/worker/src/acceptance.ts:99-100,210-220,239-241 apply the import guards only when import_only is true. packages/worker/test/episode.test.ts:29-38 exercise this separate identity flag through a regular batch.
    *   Priority: P2 because a management API client can accidentally import into a published Show, although the supplied importer sets both flags.
    *   Proposed action: Code change

*   **[Medium] Unexplained deviation**: M3 — Repeating a completed start cannot restore a missing owned custom-domain rule.
    *   Design: docs/designs/migration.md:157,161,172,243 require status and retry to reconcile observed routing with the intended transfer.
    *   Code: packages/cli/src/redirect.ts:98-100,121-132 treat forwarding as done and skip reconcile before checking rule presence. packages/worker/src/redirect.ts:37 supplies no pending action in this state, yet the CLI requests a retry of the pending action.
    *   Priority: P2 because the two feed aliases can disagree until the administrator cancels and restarts or repairs the rule manually.
    *   Proposed action: Code change

*   **[Medium] Intentional deviation**: M4 — The custom-domain preflight checks read access and capacity but cannot establish write permission before freezing.
    *   Design: docs/designs/migration.md:242 requires checking the zone credential and available capacity before freezing edits.
    *   Code: packages/cli/src/redirect-rule.ts:34-53 inspect by GET and only attempt a write in reconcile. packages/cli/src/redirect.ts:106-108,121-125 begin the transition first.
    *   Record: 0bde46e, docs/deployment.md:66 explicitly documents the read-only token case and permission repair followed by retry.
    *   Priority: P2 because a readable token with insufficient rights leaves the Show frozen until the administrator corrects the credentials.
    *   Proposed action: Design correction

*   **[Medium] Missing implementation**: M5 — The isolated custom-domain transfer rehearsal is outstanding.
    *   Design: docs/designs/migration.md:261,264 require AAC-only domain migration and live checks of both aliases, interruptions, rule ownership and cleanup.
    *   Code: packages/cli/test/redirect.test.ts:14-39 simulate rule changes. packages/cli/integration/live.ts:216-252 exercise the disposable transfer. docs/verification.md:462-466 explicitly record simulated zone responses only.
    *   Priority: P2 because the live zone API and the interaction between the two delivery routes remain unverified, so complete the isolated rehearsal before a real custom-domain cutover.
    *   Proposed action: Code change

*   **[Medium] Missing implementation**: M6 — Recovery and replacement regression tests omit the combined imported-identity and non-MP3 failure cases.
    *   Design: docs/designs/migration.md:137-139,252 call for replacement ordering, failed copies, purge errors, withdrawal and recovery of imported GUIDs with non-MP3 media.
    *   Code: packages/worker/test/publication.test.ts:30-76 and packages/worker/test/restore.test.ts:27-149 contain no M4A or AAC case. packages/cli/integration/local-integration.test.ts:407-413 assert the final replacement result only. packages/cli/integration/live.ts:203-223,259-274 separate format changes from the PITR scenario.
    *   Priority: P2 because a regression that retires the old file too early or restores the wrong enclosure could escape the current tests.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: L1 — The import upload report loses the machine-readable unsupported_worker code.
    *   Design: docs/designs/migration.md:55,219 require the compatibility error identifier and actionable JSON diagnostics.
    *   Code: packages/cli/src/api.ts:330-336 raise unsupported_worker, but packages/cli/src/import-upload.ts:32-39 serialize only severity, Show path and message.
    *   Priority: P3 because agents must parse English text to distinguish an upgrade requirement from a transient failure.
    *   Proposed action: Code change

*   **[Low] Missing implementation**: L2 — The compatibility and transition test matrix omits several specified cases.
    *   Design: docs/designs/migration.md:253,259,261,263 require old Worker import and AAC checks, stale large-publication approval, draft warnings and failed transition checks.
    *   Code: packages/cli/test/commands.test.ts:1190-1207 use MP3 and an operation retry. packages/cli/integration/local-integration.test.ts:386-392 exercise decline and approval without an intervening revision change. packages/worker/test/redirect.test.ts:8-88 lack assertions for draft counts or an unresolved delivery on start. packages/worker/test/routing.test.ts:16-44 cover protocol and check pages. Searches for draft warnings and stale rebuild approval in those tests found no such assertions.
    *   Priority: P3 because these gaps concern regression coverage of narrower scenarios without an observed failure in the supported CLI workflow.
    *   Proposed action: Code change

*   **[Low] Unexplained deviation**: L3 — Implementation locations in the plan are out of date.
    *   Design: docs/designs/migration.md:222-224,234,239-240 place snapshot construction and transfer persistence in storage.ts, registration in import.ts and domain probing in index.ts.
    *   Code: packages/worker/src/versions.ts:92-162 build snapshot entries, packages/cli/src/import-upload.ts:47-179 register imports, packages/worker/src/publication.ts:47-52 and packages/worker/src/delivery.ts:17-22 probe the domain, and packages/worker/src/redirect.ts:41-109 persist transitions.
    *   Priority: P3 because maintainers following the named paths need extra searches to locate the code.
    *   Proposed action: Design correction
