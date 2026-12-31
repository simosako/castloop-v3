# Design

## Context

The CLI already resolves local Shows, stores push baselines and pending receipts, and pages through management Episode summaries. The pre-action hook in main.ts currently blocks most commands during interrupted ID changes.

## Goals / Non-Goals

**Goals**

Give administrators one safe inspection command that also works without credentials. Keep the pending list accessible after terminal loss.

**Non-Goals**

No separate operation list command, automatic recovery, environment probes, feed requests, new Worker API or storage migration.

## Decisions

- Register a top-level workspace command exempt from the interrupted-ID guard only for inspection. Preserve existing single-Show omission rules on entity commands. Validate explicit IDs before discovery.
- Collect local results first. Reuse local Show resolution and compare current metadata to saved push baselines without preparing a push. Distinguish new files, edits and missing tracked files. Missing files never imply remote deletion. Without a trustworthy baseline report uncertainty.
- Enumerate active pending receipts only using bounded validated reads. Return allowlisted IDs and guidance from operations.md. A retained receipt may follow server acceptance. Keep ID recovery a separate workspace warning and never replay saved requests.
- For online mode merge local IDs with management discovery or query the explicit ID directly. Distinguish local drafts absent from successful discovery from failed discovery. Share validated Episode pagination from management.ts. Aggregate by status across pages using the first observed_at_ms, reject mixed revisions and mark incomplete counts unknown. Compare scheduled timestamps against that observation and display the earliest future time in ISO 8601 UTC. This avoids per-Episode requests for time zones.
- Render one sanitized result as text or JSON. Use stable issue codes and safe next checks. Exit 0 for complete inspections, 1 for incomplete reads and 2 for usage errors. Local mode marks remote reads skipped. Direct users to check --delivery for live evidence.

## Risks / Trade-offs

- Large catalogs require multiple metadata calls. Process Shows sequentially and keep only counters, actionable IDs and the next release. Test pagination beyond 100 Episodes.
- Metadata and receipts can contain private text. Avoid raw exceptions and payloads in both output streams. Verify with sentinel secrets and snapshots of the workspace before and after inspection.
