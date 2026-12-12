## What this proposes

Administrators and agents will be able to find, preview and change individual Shows or Episodes from the CLI without keeping a local copy. The server will check each affected file and the current publication state before accepting a change. The CLI will report acceptance, delivery and local file refresh separately. This release requires a fresh installation or a backup in the new format.

## How the existing system works, per this document

Administrators edit local TOML and push a whole Show, so unrelated edits can accompany or block a change. An authenticated Worker routes management requests to a Durable Object for each Show. Its SQLite records select authoritative TOML objects in management R2 and schedule work to copy audio and write the feed to delivery R2. Scheduled publication continues with the administrator’s computer offline and can change listener access without changing the TOML hash.

## Findings

- **Major — Selecting Episodes and scheduled release, lines 25, 62, 72, 92–96 and 154.** The phrase “next reservation” has two plausible meanings. A `scheduled` Episode can be overdue while delivery runs or the Show is stopped. Sorting scheduled Episodes oldest first could therefore return yesterday’s delayed Episode ahead of Friday’s upcoming release. Define which one Show info should report and give the equivalent list command.

- **Major — Editing and acceptance, lines 80, 86, 92, 94 and 156.** The design does not identify when “active publication” begins. A due Episode waiting for an alarm, one held by a stopped Show and one undergoing audio transfer all appear as `scheduled`. The implementation plan also says a future release that has become due cannot be overridden. Clarify whether that means the proposed instant has passed or the original reservation has fallen due, and state when each case prevents a move.

- **Major — Results and recovery, lines 30, 92–96, 107–109 and 162.** Exit code 1 covers “pending delivery,” but the document does not say whether an accepted reservation awaiting its future release counts as pending. An agent cannot tell whether a successful Friday scheduling request should exit 0 or 1 today. Show the expected exit code and next action for a future reservation and for a due release still awaiting delivery.

- **Nit — Show holds, lines 70, 88, 94, 152 and 160.** The document uses “stopped Show,” “Show hold,” “restore hold” and “Show withdrawal” without explaining how they relate. A reader could infer that `show publish` clears every hold. Briefly distinguish an administrator stop from a restore hold and link to the existing restore controls.

- **Nit — Editing and recovery, lines 84, 101, 109–111 and 158.** The text introduces a matching receipt, a displaced receipt, an outstanding guarded receipt and a submitted fingerprint without explaining their relationship to the CLI’s pending operation record. A short explanation of what the server retains, how it recognizes a replay and how an administrator knows a receipt is still outstanding would make the retry and rollback instructions easier to follow.
