# Spec Delta

## MODIFIED Requirements

### Requirement: Local workspace initialization and credential safety
After successful deployment, the setup tool SHALL initialize `.castloop/config.toml` (including `delivery_base` and `profile` set to the prefix) and non-secret `.castloop/installation.json`, write credentials under `[profiles.<prefix>]` in `credentials.toml` (`0600`) without modifying other profiles or legacy keys, guard same-profile overwrites unless `--force` is set, and print the management and delivery URLs.

#### Scenario: Fresh workspace and credentials are initialized automatically
- **WHEN** deployment succeeds for a new workspace with prefix `staging` (even when `credentials.toml` already contains legacy keys or another profile such as `[profiles.prod]`)
- **THEN** `.castloop/config.toml` (including `delivery_base` and `profile = "staging"`) and `.castloop/installation.json` are written in the workspace, `~/.config/castloop/credentials.toml` (or `$XDG_CONFIG_HOME/castloop/credentials.toml`) stores `[profiles.staging]` with mode `0600` preserving existing keys/profiles, and the summary prints the management URL and delivery base URL

#### Scenario: Existing credentials are protected from silent overwrite
- **WHEN** `credentials.toml` already contains different credentials under `[profiles.<prefix>]` and `--force` is not set
- **THEN** the setup tool warns the administrator and requires confirmation (or fails cleanly in non-interactive mode with instructions) rather than silently overwriting that profile's credentials
