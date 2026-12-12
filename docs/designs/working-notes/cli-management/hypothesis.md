# Castloop CLI management for people and agents

> Historical notes. The [approved CLI management design](../../cli-management.md) supersedes these proposals, including the earlier v0.1.0 compatibility plan.

Working hypothesis for Goldfish review, 2026-12-12. The [approved MVP](../../castloop-mvp.md) is the baseline. Scheduled publication already works through Show alarms. One administrator and an agent need to inspect and change accepted metadata without hand-editing every file. Keep the design small, affordable on Cloudflare Free, and compatible with v0.1.0 where practical.

The [review brief](concepts_brief.md) supersedes the original revision flag and search scope with per-file hash checks and title-only search.

## Scope at review time

- Extend show list and add show info, update, publish and unpublish. Include revision, feed URL, metadata, counts by state, next scheduled release and issues in Show details. Confirm stopping the whole Show. Require --yes for noninteractive execution.
- Add episode list and info. Display a compact table with status, publication time, ID and title. Distinguish draft (incomplete), unpublished (ready but disabled), scheduled, published and error. Detail includes metadata, audio facts, validation and delivery URLs. Use list --status scheduled for reservations.
- Combine --status, --episode-id, --episode-number, --search, --before and --after with AND. Search title and description by literal substring, ignoring English case and supporting Japanese. Date-only boundaries exclude the named day in the Show timezone. Accept timestamps too. Filter, sort by publication time (--sort newest by default or oldest, missing dates last), then apply --limit. Use identical selections in text and JSON.
- Add episode schedule --at for future publication and changes. For a published Episode, refuse by default. Only --force may authorize the resulting temporary withdrawal from RSS and public audio. It bypasses no other checks. Episode unpublish also cancels reservations. Episode publish is immediate, preserves past dates, sets missing or future dates to now and does nothing when already published. Preserve GUIDs. Omit --now.
- Show and Episode update support --title, --description and --description-file (including - for stdin). Keep new local for both entities, no create or --remote. Other fields stay in TOML.
- Use accepted Cloudflare TOML as authority. Read the current revision and target into memory, validate and submit conditionally. Support optional --if-revision. No local TOML required given configuration and credentials. Reject unpushed edits to the target, even with --force. Never auto-push, merge or discard edits. Ignore unrelated edits where safe. Refresh existing clean files after acceptance. Report local write failure separately and suggest pull. Detect conflicts and ask the caller to retry after review. Avoid locks and complex coordination.
- Add --dry-run to new mutations for proposed metadata and publication impact. Support --json for agents with stable versioned fields, offset timestamps, structured errors and distinct acceptance and delivery results. Keep stdout JSON-only in that mode and exit codes 0–4. Provide useful help and actionable version mismatch errors. Prefer additive compatibility, discuss costly exceptions.

## Review questions

Check the current implementation for gaps, especially accidental overwrite, transition timing, efficient reads, delivery truth and retry safety. Identify the smallest useful fixes and any product decisions still open. No formal design or implementation yet.
