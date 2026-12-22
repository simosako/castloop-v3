# Goldfish Annotated Review Report

Status: resolved

## Resolution · 2026-12-23

The [updated design](../../migration.md) governs implementation. The original findings and proposals below describe the pre-SQLite baseline. Ten fixes were accepted, including revised alternatives, and one contest was upheld. No items remain open. Implementation and verification are separate work.

| ID | Decision |
| --- | --- |
| A1 | Require unpublished local and remote state and exact import revisions. Stop on conflicts without an import lock. |
| A2 | Bound public downloads, redirects and workspace use. Preserve local edits. |
| A3 | Offer an explicitly confirmed CLI rebuild from Show publication above 101 copies including artwork. No alarm chain. |
| A4 | Share audio path checks across delivery checks and domain migration. |
| A5 | Bind retries to the installation and Show. Import published Episodes only. Reject future dates. |
| A6 | Verify each old URL and the destination separately. Reject loops and pending work before freezing. |
| A7 | Resolve uncertain receipts first. Re-upload unregistered media and retain normal cleanup. |
| A8 | Use four states. Atomically disable publication when finish starts. Verify withdrawal before releasing edits. |
| A9 | Require protocol 3 and preserve v0.3.0 data. Use optional CLI-only zone credentials. |
| A10 | Clarify terminology, costs, recovery and multi-format test coverage. |
| A11 | Contest upheld. Keep existing full-check frequency and concurrent-write tests. |

## Original review

**Target:** [docs/designs/migration.md](../../migration.md) (full file, lines 1–215 at `06eb4c5`)

[Consolidated findings](consolidated_review_report.md) · A3 includes the administrator’s additional requirement to support more than 100 Episodes. All changes below are proposals.

## Prioritized Findings & AI Suggestions

### A1 — Keep incomplete imports private [`Design and Codebase`] - Severity: Blocker

* **Affected Scope:** [Lines 58–75](../../migration.md#L58-L75) (Publication during import)
* **Discrepancy Description:** [Publication during import](../../migration.md#publication-during-import) and [Detailed Implementation Plan](../../migration.md#L179-L182).
* **Rationale:** The CLI generates a private Show and rejects an already public remote Show. Explicitly reject edited local Show TOML with publication enabled **before the first write**. Verify the actual selected flag at completion. This guard belongs to import upload. Keep the accepted ability to manually publish, with the existing operator warning and no new lock. Test both first upload and retry. On a retry after accepted edits, check the exact revision before each new commit. The [ordinary guarded update](../../../../packages/worker/src/show.ts#L342-L346) can retry after a concurrent change. Stop and report an intervening publish or edit instead of rebasing import changes automatically.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** A locally edited flag could expose a partially registered Show. The ordinary guarded update can retry against a newer revision. Import needs a stable baseline even with one administrator.
* ***Proposed Edit:***
  * Location: Append after line 71
  * Change:

> Before staging any write, including a retry, require local Show TOML to resolve to publication off. Reconcile uncertain receipts by reading their status. Require the selected remote Show to remain unpublished on every import commit and at final verification. For creation require absence. Bind every subsequent import write to the exact expected Show revision and advance it only from accepted receipts. Reject mismatches without automatic rebase. Report the conflicting Show and require the operator to inspect the changes before retrying. Test local publication enabled on first upload and retry, a concurrent publish and a concurrent metadata edit.

### A2 — Bound input from external feeds [`Design`] - Severity: Blocker

* **Affected Scope:** [Lines 168–174](../../migration.md#L168-L174) (Prepare the offline workspace)
* **Discrepancy Description:** [Prepare the offline workspace](../../migration.md#L168-L174).
* **Rationale:** Public targets on each hop, generated paths, document type rejection and an audio limit are already specified. Finish the contract with limits on RSS, cover and audio bytes during transfer, redirects and total workspace use. Stop on actual bytes even when length is unknown. Apply the same public destination checks to outgoing RSS validation. Test interrupted transfers and verify that user files survive. No new service is needed.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Untrusted lengths may be missing or inaccurate. The proposed RSS and workspace budgets bound unattended downloads while allowing larger archives by explicit operator choice. Cover and audio limits match packages/cli/src/media.ts.
* ***Proposed Edit:***
  * Location: Append to line 171
  * Change:

> Use one download policy for source RSS, media and destination probes. Allow at most five redirects per request. Validate each resolved address before connecting and ensure the connection uses a validated public address. Reject credentials in URLs. Limit decoded RSS to 16 MiB before XML parsing, covers to 20 MiB and audio to 1 GiB per file. Default to a 64 GiB import budget adjustable with `--max-download-bytes`. Count retained downloads and in-progress bytes against it. Enforce limits while streaming even without a reliable length. On failure remove only the current temporary download and identify the failed item and limit. Test missing and false lengths, oversized streams, forbidden redirects, interruptions and preservation of edited files.

### A8 — Finish without accidental republication [`Readiness and Codebase`] - Severity: Blocker

* **Affected Scope:** [Lines 191–197](../../migration.md#L191-L197) (Control outgoing redirects)
* **Discrepancy Description:** [Control outgoing redirects](../../migration.md#L192-L197) requires the stopped Show to persist but omits the operation that selects unpublished TOML while writes are frozen.
* **Rationale:** Define request and status fields, allowed transitions, retry IDs and which verification releases the lock. On finish, permit the transfer operation to select a new private Show TOML with publication off. Keep the feed redirect during withdrawal despite the [normal missing route](../../../../packages/worker/src/index.ts#L55-L63). Verify removal and the stopped state before unlocking. Test an interruption at each external change and a subsequent metadata edit. The old feed must stay offline after finish. Cancel must restore it.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The normal publicRoute check returns missing after withdrawal. Removing forwarding early risks a gap, and leaving the selected TOML published risks restoring the feed on the next edit.
* ***Proposed Edit:***
  * Location: Replace line 197 with this list item
  * Change:

> * Send `{show_id, action, expected_revision, operation_id, destination?, stopped_show_ref?}`. Return `{state, revision, operation_id, destination, rule_ref, withdrawal, next_action}` on status and mutation. The CLI adds observed routing and mismatches. Start moves normal to starting to forwarding. Cancel moves starting or forwarding to cancelling and then normal after original feed delivery and removal of the owned rule are verified. Confirmed finish moves forwarding to withdrawing to removing to stopped. Retry a transition with its original operation ID and payload. Reject conflicting operations and stale revisions. Record completion for replay before checking the old revision. Keep ordinary writes frozen through all intermediate states and forwarding.
>
>    * For finish only, stage an immutable private copy of the selected Show TOML with publication off. Validate ownership and unchanged remaining fields. In one Show transaction select that reference, advance the revision and record withdrawal intent. From that point require finish retries and reject cancel. Keep the feed-only redirect ahead of the normal missing-route check during withdrawal. After verified withdrawal, remove the owned zone rule and Worker forwarding, then check all old feed URLs and public assets for absence. Only a matching completion acknowledgement after verification releases the freeze. Retain the unpublished selection for subsequent edits. Test lost responses at each transition, withdrawal and rule change, cancel restoration and a metadata edit after finish.

### A3 — Check first publication capacity [`Zoom out and Intermediate zoom out`] - Severity: Major

* **Affected Scope:** [Lines 176–189](../../migration.md#L176-L189) (Registration and publication)
* **Discrepancy Description:** [Registration and publication](../../migration.md#L179-L187).
* **Rationale:** The [101-copy ceiling](../../../../packages/worker/src/copy-contract.ts#L5) counts [the cover and due audio](../../../../packages/worker/src/publication.ts#L201-L204). One new cover leaves 100 due items. The 36-item example fits this particular limit. Count due items before bulk transfer and again before publication. Test 100 versus 101 due items with a cover. Report the limit before upload rather than prescribing a retry that cannot succeed. Do not silently omit items.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The administrator requires archives above 100 episodes. A warning alone leaves them stranded. The existing four-object copier groups and 101-copy ceiling bound one attempt. Candidate preparation also reads metadata and verifies sources per Episode. A bounded series of successful invocations can use the existing Show alarm and copier. This extends the approved copy delegation design for large jobs. Explicit recovery still starts over. The proposed sizes require measurement.
* ***Proposed Edit:***
  * Location: Insert before line 77 as a new section and reference it from line 187
  * Change:

> ### Publishing large archives
>
> Support a Show with more than 100 due Episodes. Count due and scheduled items, cover and required copies before bulk upload and recalculate at publication. Report the counts and chosen execution path. Keep the existing single invocation for measured small workloads. Use bounded work whenever candidate reads or copies exceed that budget, including recovery and subsequent feed rebuilds. Apply the same bounded validation to the final remote import check. Never truncate the feed to fit a request.
>
> On explicit publication the Show Durable Object captures the revision, evaluation time, operation ID and source pins. Use its existing alarm to process ordered pages of up to 50 Episodes, initially, with at most four copies per private copier call. Budget reads, deletes, service calls and CPU per invocation. Keep the 101-copy guard per invocation. Validate each page and build its RSS items from the captured selection. Save temporary item data in Show SQLite keyed by attempt and Episode ID. Advance the page boundary transactionally after all required copies for the page succeed. Replaying an unacknowledged page must be safe. Keep scheduling the next page while work remains. Recompute the next scheduled release after completion, including dates that fell due during the run.
>
> Keep the Show in publishing progress using existing delivery outcomes. Expose progress through status. Preparing public media after explicit authorization can make individual URLs accessible before the feed appears. Preserve any prior feed until every required page succeeds. Check the revision, exact expected ID set and copy results, purge changed media and render the entire ordered feed once from temporary rows without rereading each R2 source. Replace and purge the feed, then commit delivery references and published status under the revision guard. Discard temporary rows and release pins on completion or abandonment. On revision change abandon stale work and reconcile the latest selection, including removal of obsolete media. On failure record the error and stop. Explicit `castloop recover <show>` starts at page one, deletes and recopies affected media and rebuilds the entire feed. Never resume a failed attempt from its last page.
>
> Test 100, 101, 250 and 1,000 due Episodes plus a cover and future items. Verify no partial feed, complete unique GUIDs, media hashes, a failed middle page followed by full recovery, a concurrent withdrawal and an ordinary edit after publication. Require a disposable Free-plan run above 100 before release. Measure page and finalization costs, including memory, CPU, SQL, subrequests and elapsed time. Document measured capacity and tune page size before claiming a supported maximum.

### A4 — Complete AAC support [`Zoom out and Codebase`] - Severity: Major

* **Affected Scope:** [Lines 184–189](../../migration.md#L184-L189) (Carry media types through publication and recovery)
* **Discrepancy Description:** [Carry media types through publication and recovery](../../migration.md#L184-L189).
* **Rationale:** Extend the shared path helper to the [CLI probe](../../../../packages/cli/src/operations.ts#L219-L222) and [domain migration selector](../../../../packages/worker/src/index.ts#L302). Test mixed formats with `check --delivery` and an AAC-only Show with `delivery migrate`. Keep private paths rejected.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The CLI path filter and the domain migration probe can reject or overlook valid AAC media even when delivery serves it.
* ***Proposed Edit:***
  * Location: Append to line 188
  * Change:

> Use the shared public audio path recognizer in `packages/cli/src/operations.ts` for delivery checks and in `packages/worker/src/index.ts` for domain migration probes. Test mixed-format `check --delivery`, AAC-only `delivery migrate`, malformed paths and private keys.

### A5 — Make the upload target and episode set predictable [`Comprehension`] - Severity: Major

* **Affected Scope:** [Lines 50–75](../../migration.md#L50-L75) (Local import and publication times)
* **Discrepancy Description:** [Local import and publication times](../../migration.md#local-import-and-publication-times) and [registration](../../migration.md#L173-L182).
* **Rationale:** Show the configuration step after local validation, display the destination and bind retries to the original installation and Show. Define eligibility before comparing IDs. Proposed default for review: preserve future dates using normal scheduling and report scheduled items separately from immediately due items. Verify both sets against the saved snapshot. Never silently drop an item.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** Offline preparation needs an explicit transition to a configured installation. A future item can be registered successfully without appearing in the initial public feed.
* ***Proposed Edit:***
  * Location: Insert a configuration step between lines 64 and 65 and append this paragraph after line 73
  * Change:

> Run `castloop init` in the prepared workspace if unconfigured. Before the first write display and persist the management origin, installation identity and Show ID. Reject a changed target on retry. Each RSS item must map to one valid, publication-enabled Episode with verified audio and a resolved instant. Report missing, disabled or invalid items and block upload until corrected. Count instants at or before the evaluation time as due and later instants as scheduled. Check both sets against the saved import and accepted Show snapshot. Recalculate at publication and verify only due items in the initial RSS. Test a mixed snapshot and a changed installation on retry.

### A6 — Verify forwarding at both ends [`Design`] - Severity: Major

* **Affected Scope:** [Lines 111–129](../../migration.md#L111-L129) (Moving listeners to another host)
* **Discrepancy Description:** [Moving listeners to another host](../../migration.md#moving-listeners-to-another-host) and [redirect controls](../../migration.md#L192-L197).
* **Rationale:** The plan already rejects loops and checks active work. Include all original feed aliases in destination chain validation. Distinguish testing the old URL’s first 301 from checking that the final RSS independently loads. Test starting during an alarm, unresolved delivery or a pending domain change. A rejected start must leave the current feed usable.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** A valid final document can conceal a loop through an old alias. An unresolved writer may mutate public content during the switch.
* ***Proposed Edit:***
  * Location: Append after line 123
  * Change:

> Reject any destination hop returning to a normalized workers.dev or custom-domain feed alias for this Show. Check the first response and exact Location of each old URL without following it. Independently fetch and parse the destination RSS through the bounded download policy. Before freezing writes, reject active alarms doing delivery work, unresolved publication or withdrawal, and pending domain changes. Test each refusal with the original feed still usable, plus an indirect alias loop and an unreachable destination.

### A7 — Define the retry boundary [`Readiness`] - Severity: Major

* **Affected Scope:** [Lines 71–75](../../migration.md#L71-L75) (Publication during import)
* **Discrepancy Description:** [Publication during import](../../migration.md#publication-during-import) and [submission](../../migration.md#L178-L181).
* **Rationale:** The [current upload](../../../../packages/cli/src/operations.ts#L115-L118) can finish before a receipt exists. A crash in that interval can cost another upload. To reuse that object, persist its planned key and digest before sending bytes and verify ownership, availability and digest before registration. Otherwise explicitly allow this narrow retry cost. Keep existing receipt recovery for uncertain submissions. No server ledger is needed.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** An upload may complete before a submission receipt exists. Persisting the intended key locally closes that gap without a new remote ledger.
* ***Proposed Edit:***
  * Location: Append to line 73
  * Change:

> Before sending media, save its operation ID, intended private key, size and SHA-256 locally. On retry resolve any pending submission first. Reuse an unregistered object only after verifying ownership, availability, length and digest against the plan. If absent, retry the upload. Stop on a mismatch. Test a crash immediately after R2 accepts the bytes and before receipt creation.

### A9 — Define compatibility and credentials [`Readiness and Codebase`] - Severity: Major

* **Affected Scope:** [Lines 162–166](../../migration.md#L162-L166) (Define audio formats and imported identities)
* **Discrepancy Description:** [Define audio formats and imported identities](../../migration.md#L164) and [redirect controls](../../migration.md#L193-L196).
* **Rationale:** The [strict schema](../../../../packages/domain/src/contracts.ts#L85) and [CLI guard](../../../../packages/cli/src/api.ts#L381-L384) can reject extra capability keys. Use opt-in discovery or specify the supported upgrade sequence. Test ordinary push and import against old and new Workers. Name the zone ID and token inputs for custom-domain operations and document the optional permission. Check configuration before freezing edits. Keep the extra permission out of workers.dev-only installations.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** The existing strict protocol schema and CLI guard can reject unsolicited fields. Zone rule edits require separate optional credentials.
* ***Proposed Edit:***
  * Location: Append to lines 164 and 196 respectively
  * Change:

> Keep the default protocol-v1 capability response and ordinary push unchanged. Add an authenticated opt-in `GET /migration-capabilities` returning `{import: 1, forwarding: 1, native_audio: 1, large_publication: 1}` for supported features. Gate expanded snapshot fields on explicit opt-in. Missing support must stop the affected operation before writes and explain which Worker to upgrade. Test old and new CLI and Worker pairings for ordinary push, import and AAC upload.
>
> For custom domains only, read `CASTLOOP_REDIRECT_ZONE_ID` and `CASTLOOP_REDIRECT_API_TOKEN` on the CLI. Document zone-scoped Dynamic URL Redirects Write, verify access and capacity before freezing, and test missing credentials. Keep the Worker purge secret separate. Require neither variable for workers.dev.

### A11 — Verify during implementation [`Design`] - Severity: Major (D3 and D4, already planned)

* **Affected Scope:** [Lines 177–215](../../migration.md#L177-L215) (Registration and verification)
* **Discrepancy Description:** [Registration](../../migration.md#L177-L182) and [verification](../../migration.md#L210-L215) already separate audio submission from per-file full checks.
* **Rationale:** Count full checks during a synthetic 36-item run, and confirm first publication succeeds. Keep the planned in-flight write checks. No additional architecture review is needed for these points.
* ***AI Suggestion:*** CONTEST
* ***Justification:*** D3 and D4 were rated Major and consolidated as already planned. Lines 178 and 213 explicitly separate submission from full checks and measure their frequency. Line 194 requires active-work checks and commit-time rechecks. A6 covers the outstanding refusal cases. Keep the synthetic 36-item check and publication test.
* ***Proposed Edit:***
  * Location: Lines 178, 194 and 213
  * Change:

> Retain the existing requirements and tests.

### A10 — Documentation and test details [`Style and Comprehension`] - Severity: Nit

* **Affected Scope:** [Lines 35–208](../../migration.md#L35-L208) (Shared delivery goals and implementation plan)
* **Discrepancy Description:** Use “Show snapshot” for selected metadata and media, identify the CLI as the baseline writer and name `castloop recover <show>`.
* **Rationale:** Define restore hold, routing guards and reservations. Explain that verification still hashes files and compare delivery costs at constant traffic and volume. Fix spacing at line 35. Update routing mocks and any reused MP3 smoke helper.
* ***AI Suggestion:*** PROPOSE FIX
* ***Justification:*** These edits clarify operator actions and distinguish the selected records from storage inventory.
* ***Proposed Edit:***
  * Location: Apply the following line-specific edits
  * Change:

> Insert a blank line before line 35. At line 37 qualify costs with “at equal traffic and media volume”. At line 56 append “Verification still reads and hashes local files.” At line 73 replace “existing metadata inventory” with “Show snapshot of selected metadata”. At line 109 name `castloop recover <show>`. At lines 179 and 182 use “Show snapshot” for the selected metadata and media. At line 182 specify “The CLI saves the accepted workspace baseline.” At line 189 define restore hold as “the block on public delivery after restore until explicit release”. At line 194 define reservations as “claims protecting sources used by active operations”. At line 195 explain that the origin guard restricts domain redirects to the configured origin. At line 208 append “Update routing mocks and reused MP3 smoke helpers for all supported formats.”
