# CLI management — Critic review, round 1

[Feature specification](../../cli-management.md), lines 1–141. The three reviewers independently read the [MVP](../../castloop-mvp.md) and [concepts brief](../../working-notes/cli-management/concepts_brief.md). Design and structural review used the EGM Feature Specification Standard. Style used its own rubric.

| Reviewer | Status | Blocker | Major | Nit |
| --- | --- | ---: | ---: | ---: |
| egm-design | Completed | 2 | 3 | 0 |
| egm-structural | Completed | 0 | 0 | 1 |
| egm-style | Completed | 0 | 2 | 3 |

Eleven findings describe ten issues. The two withdrawal findings overlap. The round remains open pending decisions. No changes have been applied to the specification.

## Findings

### egm-design-1-1 · Blocker · Replay after a lost response

Lines 82–86, 101, 109. A change from A to B succeeds but loses its response. A later edit restores A, replacing the only receipt. The original hash matches again, so a retry could overwrite the later edit before the caller knows to inspect the state. Distinguish retries from fresh edits. One option returns a matching receipt first and refuses a retry when the receipt is missing and the original revision has advanced. Test both A → B → A and an independent edit. See [initial review Z1](zoom_out_report.md#z1--blocker--retrying-a-lost-response-can-undo-a-later-edit).

### egm-design-1-2 · Blocker · Public writes can precede recorded success

Lines 86, 92–96, 130–132. A crash after writing the feed, a failed purge or a superseding revision can leave public content without an active runner or a recorded success. A scheduled or failed release could then move into the future without the consent required to withdraw public content. Define what durable evidence indicates possible exposure before external writes and how the Worker handles uncertainty through reconciliation or consent. Test interruption between public writes and completion recording.

### egm-design-1-3 · Major · Show stop and withdrawal completion

Lines 26, 70, 88, 94–96. An accepted stop may leave a feed or audio accessible after a failed deletion or purge. Show the requested state and withdrawal outcome together in the header and JSON. Teach agents to report uncertainty until withdrawal completes. Test failed withdrawal. See [initial review Z2](zoom_out_report.md#z2--major--a-stopped-show-can-still-have-accessible-media) and egm-style-1-1.

### egm-design-1-4 · Major · Evidence of release across a hold

Lines 64, 66, 92–94. Withdrawal can remove previously advertised references and record applied absence. A previously published Episode and a reservation that fell due during the hold can then look identical. Specify the link between a release and its retained evidence, reset rules and preservation across export and restore. Check status after withdrawal, restart and restore.

Scope note from the coordinator. [Implementation step 8](../../cli-management.md#detailed-implementation-plan) already covers retention across withdrawal and clearing evidence on cancellation or rescheduling. The feature specification leaves that dependency implicit.

### egm-design-1-5 · Major · Archive query costs

Lines 64, 72–74, 111. SQLite may scan the archive repeatedly for title substrings, counts and sorted pages. Define a budget and a response when it is exceeded. Measure SQL rows read, CPU, memory and total pagination cost at 100, 1,000 and larger Episode counts, including sparse matches and no matches.

### egm-structural-1-1 · Nit · Diagram alignment

Lines 47–48. The verification branch ends one column to the right of the Durable Object connector. Remove one dash. The reviewer found no other structural issue with headings, tables, lists, fences, links or the alternatives rationale.

### egm-style-1-1 · Major · Withdrawal wording

Lines 19, 70, 86. The same issue as egm-design-1-3 also affects Episode rescheduling. Qualify claims about taking audio offline and removing feed entries. Explain how to describe pending or failed withdrawal.

### egm-style-1-2 · Major · Basis for dropping legacy support

Lines 66, 140. The claim that no production deployment exists exceeds the stated knowledge of production users. Use “no known production users” consistently or identify the installation covered by the claim.

### egm-style-1-3 · Nit · Release time

Lines 11, 96. Use “confirm the scheduled release time” because a preview can establish only the earliest release time.

### egm-style-1-4 · Nit · Export terminology

Lines 66, 140. The MVP export depends on separately retained R2 objects. Use “management exports” or “snapshots” to avoid implying a self-contained backup.

### egm-style-1-5 · Nit · Unmeasured risks and delays

Lines 102, 123, 131. Describe the interval from final hash check to replacement and the interval from alarm to recorded delivery. Terms such as “small,” “short” and “usual” suggest estimates without measurements.
