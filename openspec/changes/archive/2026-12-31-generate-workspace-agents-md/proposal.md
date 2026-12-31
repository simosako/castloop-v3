# Proposal

## Why

Administrators can install PodAerie and its skills independently. A new workspace gives an agent no local instructions for selecting those skills or handling publication and credentials safely.

## What Changes

- Create a short AGENTS.md at the workspace root during explicit init and setup in create mode.
- Preserve existing instructions and leave dry runs, Worker updates and implicit import initialization unchanged.
- Document the generated file, optional skill installation and customization in English and Japanese.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-workspace-and-profiles` owns the workspace guide, its contents and preservation across both entry points.

## Impact

The npm CLI gains one local Markdown file per eligible workspace. CLI and setup tests, package smoke checks and user guides cover the behavior. No new dependencies, Cloudflare changes or automatic skill installation are needed.
