# Spec Delta

## ADDED Requirements

### Requirement: Targeted Episode delivery verification

The CLI SHALL support read-only `podaerie check --delivery --episode <id>` with optional `--show <id>` and `--json`. It SHALL verify the selected Episode by its authoritative GUID and advertised enclosure URL and SHALL never substitute another Episode or send management credentials to public endpoints.

#### Scenario: Selected Episode is not the first sample
- **WHEN** the selected Show has multiple Episodes and its feed contains the target GUID and matching enclosure
- **THEN** check verifies only the selected audio via HEAD and bytes=0-0, requires HTTP 206 with matching Content-Range and positive total length, and reports target IDs and outcomes

#### Scenario: Feed or enclosure fails
- **WHEN** the feed is unavailable or invalid, the target is absent, the GUID has a different enclosure, or no target path is advertised
- **THEN** the report identifies the failing condition and exits nonzero without requesting unverified audio

#### Scenario: Audio failure
- **WHEN** the target matches but HEAD or the range probe fails
- **THEN** the report preserves feed success, identifies the failed audio stage and exits nonzero

#### Scenario: Selector and compatibility
- **WHEN** an Episode selector is malformed, used without delivery, combined with local mode, or lacks an explicit Show when exactly one local Show cannot be resolved
- **THEN** check exits 2 before probing delivery

#### Scenario: Single Show and structured output
- **WHEN** exactly one local Show exists and the administrator omits --show with --json
- **THEN** check selects that Show and emits one versioned JSON report with stable issue codes on failure and matching exit_code

#### Scenario: No Episode selector
- **WHEN** check runs without --episode
- **THEN** existing sampling, local checks, JSON fields and exit semantics are preserved
