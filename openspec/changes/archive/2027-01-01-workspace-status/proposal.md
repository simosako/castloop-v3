# Proposal

## Why

Administrators currently combine several Show and Episode queries to spot late releases. After losing terminal output they also need a safe way to find pending operation IDs, including during an outage.

## What Changes

- Add read-only `podaerie status [--show <id>] [--local] [--json]` with Show restrictions, Episode counts, upcoming releases and attention items.
- Separate accepted state from local TOML changes, pending receipts and interrupted ID changes. Preserve useful results when one source fails.
- Cover the first and third v0.8.0 goals in docs/backlog.md. Leave environment diagnostics and targeted delivery checks to subsequent changes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-workspace-and-profiles` gains a workspace-wide summary with optional Show filtering and offline inspection.

## Impact

CLI command registration, workspace readers, management queries, tests and operations guide and bilingual READMEs. Reuse current Worker endpoints, credentials and workspace formats. No new service, dependency or mutation.
