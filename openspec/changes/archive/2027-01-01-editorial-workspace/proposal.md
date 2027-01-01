# Proposal

## Why

Administrators repeat editorial choices across sessions. A short interview and a portable Show guide let their usual agent reuse confirmed decisions without relying on conversation history.

## What Changes

- Add a standalone `podaerie-editorial` skill for creating, consulting and revising Show guidance. Bound historical analysis to the latest ten published Episodes.
- Point newly generated workspace instructions to the skill and Show guide. Document the same opt-in steps for existing workspaces.
- Keep production cadence human-owned. Separate guidance from scheduling and publishing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-skills` — editorial interviews, confirmed updates and five-skill distribution.
- `cli-workspace-and-profiles` — discoverable editorial pointers in generated instructions.

## Impact

Skill packaging, workspace instruction template, tests and bilingual documentation. No new CLI commands, services, protocol, dependencies or data migration. Transcription and per-Episode workspace design remain separate.
