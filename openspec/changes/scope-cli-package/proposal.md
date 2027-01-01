## Why

PodAerie v0.9.0 introduces a second npm package. Publishing both under the PodAerie organization makes their origin clear as the maintainer reports no production users to migrate.

## What Changes

- **BREAKING** Replace the unscoped `podaerie` distribution with `@podaerie/cli`. Existing global installs require a one-time uninstall and reinstall.
- Keep `podaerie` and `podae` commands, workspace data, credentials and Worker compatibility unchanged.
- Publish the two scoped artifacts independently through the existing release workflow. Keep transcription optional.
- Document migration and retain the legacy package for existing installs. Defer deprecation until the replacement is verified.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-distribution` — supersede the unscoped manifest and tag publishing rules, including upgrade guidance and isolated installation checks.
- `local-transcription-cli` — identify the scoped core package in the runtime isolation requirement.

## Impact

Staging, smoke tests, GitHub Actions, CLI diagnostics, agent instructions and bilingual installation docs change. Both package identities need their own npm publishing setup. No new dependencies, protocol changes or Cloudflare operations.
