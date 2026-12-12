# Castloop CLI management for people and agents

> Historical notes. The [approved CLI management design](../../cli-management.md) supersedes these proposals, including the earlier v0.1.0 compatibility plan.

* **Author:** Akira Shimosako
* **Date:** 2026-12-12

## Overview

An administrator or agent should be able to inspect a Show, correct a title or move a reservation with only configuration and credentials. Two mistakes could cost listeners or administrators work. A reschedule could withdraw an episode that went live seconds earlier. A later push could undo a remote edit that the CLI reported as accepted.

This brief reviews the [working hypothesis](hypothesis.md). The [approved MVP](../../castloop-mvp.md) remains authoritative. Recommendations are pending unless marked as agreed.

## Analysis

### Blocker — A reservation can go live during a command

A preview at 09:59 sees a 10:00 reservation. At 10:01 the alarm may have published it without changing the Show revision. A request to move it to noon now removes the RSS entry and public audio. Even a matching TOML hash cannot establish consent.

**Agreed.** In the same transaction that checks the revision, the Show Durable Object checks its clock and the current delivery state. Reject a requested time that is no longer in the future. Reject changes while the episode is being published and ask the caller to check again. Both rules apply even with `--force`. Once the episode is public, require `--force` to move it back to a future release. This requires Worker support.

Use the same rules for a preview. Show the observation time, metadata change, RSS and audio impact and any required consent. A preview needs no confirmation and cannot reserve the outcome. Dry runs and unchanged requests should skip uploads, receipts, revision bumps and delivery work.

### Blocker — A refresh can silently authorize a later overwrite

The CLI stores per-file hashes and one revision for the entire Show. Suppose a laptop has revision 7, another computer changes episode B at 8 and the laptop edits A remotely at 9. Marking the whole laptop current at 9 could let a later edit to B overwrite the unseen change.

**Agreed.** Keep the integer Show revision for internal coordination across accepted operations, paged reads and publication. Use the SHA-256 of each accepted TOML file for editing conflicts. A hash compares content and can match again after a change is reverted. It says nothing about an audio replacement or an alarm firing.

For push, compare the saved original hash of each edited file with its currently selected remote hash. For direct edits, use the hash read before editing and honor an optional `--if-hash` supplied by the caller. Check these conditions atomically at acceptance. Reject a mismatch and identify the file to pull and review. A change to B alone should allow an independent edit to A. Keep validation of current Show dependencies and delivery safeguards. This replaces the proposed public `--if-revision` option.

* Reject a modified target before submission. If an existing file has no reliable baseline, propose accepting it as clean only when its bytes match the selected remote TOML. Leave absent files absent.
* Recheck bytes before replacing an existing clean file. Record new hashes only after successful installation. Reuse this sequence on [receipt replay](../../../../packages/cli/src/main.ts#L336). Recording a hash first can make [pull](../../../../packages/cli/src/workspace.ts#L91) keep the old file and a later push revert the edit.
* Keep unrelated file baselines intact. Report skipped or failed local refresh separately from acceptance and advise preserving edits and running `pull`. A last-second local save can still race a rename. Decide whether to retain a recoverable copy or skip automatic refresh where safe replacement cannot be guaranteed.

### Major — A date alone cannot prove delivery

**Agreed.** Show and Episode status are independent. Display Show status once above the human-readable list and once at the top level in JSON, even for empty or filtered results. When a Show is stopped, explain in the header that all episodes are offline. Keep each Episode's own status for rows, JSON, filters and counts. Omit per-Episode `available` and Show-wide blocking reasons.

Provide a Castloop Agent Skill that teaches agents to check Show status first. For a stopped Show, report that the Show is offline even when a row says `published`. A `scheduled` row describes the Episode's settings. Check Show status and delivery outcomes before promising a release. Use `check --delivery` for delivery diagnostics and describe the scope of its probes.

Still open is how to describe a due Episode while delivery is pending within the five labels, and how to explain resumption after a Show hold.

For an unknown submission outcome, replay the original operation ID, payload and resolved instant. [Check the stored receipt](../../../../packages/worker/src/storage.ts#L155) before applying time rules again. If newer work has replaced that receipt, inspect before retrying. For accepted but incomplete delivery, guide the caller to `check` and then `recover` if needed. Include the revision, trigger, target, scheduled time and error code in failure logs without logging credentials or description text.

### Major — A short list can still read the entire archive

**Agreed.** `episode list --search` matches literal substrings in Episode titles only. Ignore English letter case and support Japanese. When the Show Durable Object accepts Episode TOML, save the title and optional episode number alongside the selected reference in SQLite in the same transaction. Use those fields for listing, filtering and counting. Keep the accepted TOML in R2 as the source of truth.

Keep descriptions in R2. Read the selected TOML for `episode info`. For occasional archive searches, run `castloop pull --show <show-id>` and search the local Episode TOML files with `rg` or `grep`. Pull retrieves metadata without audio. Document this workflow in the Agent Skill.

**Design follow-up.** Specify how to populate missing summary fields for older and restored records without silently omitting matches. Measure ordinary lists and searches with an existing archive. Keep audio probes in `check`. Use one observation time for paged results.

## Goals vs. Non-Goals

**In scope**

* Extend `show list`. Add Show and Episode `info`, `update`, `publish` and `unpublish`, plus `episode list` and `episode schedule --at`. Show details include the Show TOML hash, feed URL, metadata, state counts, next scheduled release and issues. Episode details include the Episode TOML hash, metadata, audio facts, validation and delivery URLs.
* List status, publication time, ID and title. Distinguish incomplete drafts, ready but unpublished episodes, scheduled releases, published episodes and errors. Find reservations with `--status scheduled`.
* Intersect status, episode ID, episode number, search, before and after filters. Search titles only with `--search`. Accept timestamps. Exclude the named calendar day for date-only bounds in the Show timezone. Sort newest first or oldest first, missing dates last, then limit. Use the same selection in both formats.
* Update only title and description through flags, including `--description-file -` for stdin. Validate the accepted remote target in memory and submit conditionally. Support optional `--if-hash`, dry runs, versioned JSON and actionable help.

**Out of scope**

Keep `new` local. Leave other fields in TOML. Exclude remote creation, automatic push, merging, discarding local edits, locks and a second scheduler.

## Alternatives Weighed

| Alternative | Why set it aside |
| --- | --- |
| Add `create`, `--remote` or `publish --now` | Local creation stays explicit. Immediate publication already has one command. |
| Push the whole workspace for a one-field edit | Requires local files and risks including unrelated edits. |
| Check consent only in the CLI | An alarm can change delivery after the check. |
| Use full diagnostics for ordinary lists | Repeated media checks add cost to every listing. |
| Search descriptions remotely | Rare searches can use local TOML after pull. This avoids reading every description from R2 or maintaining a full-text index. |

## Key Decisions & Staging for Next Steps

**Agreed behavior.** Confirm stopping an entire Show and require `--yes` noninteractively. Episode unpublish cancels reservations. Schedule only future times. Only `--force` authorizes temporary withdrawal during rescheduling and it bypasses no other check. Immediate publication preserves past dates and GUIDs, replaces missing or future dates with now and leaves already published episodes unchanged.

**Proposed sequence**

1. Settle pending and held states and local refresh safety. Define timestamp offsets, missing-date filters and an ID tie-break. Include a calendar-day example in help.
2. Preserve v0.1.0 snapshots, receipts, deleted Show listings and partial results including `issues` and `incomplete`. Add read capabilities and measure them. Keep JSON stdout to one versioned result even for argument errors. Include offset timestamps, acceptance certainty, operation ID, revision, validation, delivery, local outcome, corrective action and exit code 0–4. Avoid prompts in JSON mode.
3. Deploy Worker support before enabling guarded writes. Reuse metadata acceptance, Show confirmation, alarms and receipts. Detect unsupported versions before upload where possible and give upgrade instructions. Never silently retry without the guard. Resolve pending guarded receipts before rollback.
4. Verify a release crossing the preview boundary, an interrupted reply, a failed refresh followed by retry and pull, an unrelated stale file and identical paginated selections in text and JSON. Check that no preview changes state and no retry creates a second release.

All seven independent reviews completed. They covered design, codebase details, scope, comprehension, implementation readiness, structure and inventive alternatives. No implementation or runtime verification was part of this review.
