# Proposal

## Why

A failed workspace query can leave an administrator unsure whether to check the selected profile, network, management Worker or R2. A second machine should be diagnosable before any Show exists and without deployment tooling.

## What Changes

- Add read-only `podaerie doctor [--json]` for local configuration, active credentials, management authentication and protocol compatibility, and management bucket access.
- Give each failure a stable code, target, likely cause and safe next check. Align environment troubleshooting in status and check with doctor while preserving existing output contracts and release guidance.
- Document exit codes, diagnostic limits and recovery examples in English and Japanese.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-workspace-and-profiles` gains environment diagnostics and consistent troubleshooting guidance for workspace inspection.

## Impact

Phase 2 of the v0.8.0 backlog affects CLI readers, error presentation, tests and guides. Reuse current Worker and R2 interfaces. No automatic repair, credential changes, new dependencies or deployment requirements. Episode delivery selection stays in Phase 3.
