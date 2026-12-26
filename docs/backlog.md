# Castloop backlog

These items follow the [release criteria](../AGENTS.md#development-and-release-decisions).

Episode credits, artwork and import diagnostics are implemented in [v0.5.0](release-notes.md#castloop-v050). See the [design](designs/episode-metadata.md) for the accepted requirements.

## Deferred from v0.2.0

The IDs refer to the [CLI management review at 9a5295b](designs/reviews/cli-management/2026-12-13_DRIFT_REPORT.md#cli-managementmd--recheck-at-9a5295b).

| Priority | Finding | Impact and workaround | Revisit when |
| --- | --- | --- | --- |
| P2 | H1 | Interrupted `restore-resume` can leave imported Episodes marked published before delivery is rebuilt. Verify the actual feed and audio, then use [delivery recovery](operations.md) if needed. | Extending restore or investigating an interrupted rebuild. |
| P2 | M1 | Resuming a restored Show can label a ready disabled Episode as draft. Check its metadata and audio before editing. | Updating restore readiness checks. |
| P3 | L2 | Some withdrawal and executor failure logs lack scheduling or operation context. Correlate by Show and event time. | Improving diagnostics or investigating a failure with missing context. |
