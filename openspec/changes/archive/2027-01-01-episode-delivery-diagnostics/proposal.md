# Proposal

## Why

The current delivery probe samples one audio file. Its success can hide a missing RSS item or broken enclosure for the Episode an administrator is investigating.

## What Changes

- Support `podaerie check --delivery --episode <id> [--show <id>] [--json]` to verify the published feed entry and that Episode’s audio.
- Separate feed, enclosure and audio failures while preserving untargeted checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-workspace-and-profiles` adds targeted delivery diagnostics to check.

## Impact

Phase 3 of v0.8.0 affects CLI reads, tests and operator guidance. Reuse existing management endpoints and feed parsing without changing Workers, credentials or publication state.
