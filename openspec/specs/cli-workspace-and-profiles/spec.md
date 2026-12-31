# cli-workspace-and-profiles Specification

## Purpose

Defines CLI workspace configuration for delivery origins and ready-to-subscribe feed URLs, per-profile credential isolation in `credentials.toml`, and automatic single-Show ID resolution when `<show>` is omitted.

## Requirements

### Requirement: Delivery base configuration and ready-to-subscribe feed URLs
The CLI SHALL support an optional `delivery_base` origin in `.castloop/config.toml` (falling back to `.castloop/installation.json`), SHALL prefer authoritative server `delivery_base` values when available, and SHALL output ready-to-subscribe `<delivery_base>/<show-id>/feed.xml` URLs in human and `--json` outputs.

#### Scenario: Check displays authoritative per-Show feed URL
- **WHEN** the administrator runs `castloop check` (or `castloop check --json`) for a Show whose check response reports `delivery_base`
- **THEN** the output includes `<delivery_base>/<show-id>/feed.xml` from the server response even if `.castloop/config.toml` has a different or absent `delivery_base`

#### Scenario: Show info, publish, list, and delivery commands display feed URL
- **WHEN** `.castloop/config.toml` (or `.castloop/installation.json`) defines `delivery_base` and the administrator runs `show info`, `show publish`, `show list`, or `delivery migrate`/`rollback`
- **THEN** human output prints the ready-to-subscribe `Feed URL` and `--json` output includes `feed_url`

#### Scenario: Invalid delivery_base is rejected
- **WHEN** the administrator runs `castloop config set delivery_base` with a non-HTTPS remote URL or a URL containing path segments, query parameters, fragments, or credentials
- **THEN** the CLI rejects the value with exit code 2 without modifying `.castloop/config.toml`

### Requirement: Per-profile credential storage and isolation
The CLI SHALL support named `[profiles.<name>]` tables in `credentials.toml` alongside top-level legacy keys, selected via `--profile`, `CASTLOOP_PROFILE`, or `.castloop/config.toml` `profile`, SHALL isolate active profiles from legacy keys while preserving `CASTLOOP_*` environment overrides, and SHALL provide non-secret `castloop auth list`.

#### Scenario: Workspaces with distinct profiles do not collide
- **WHEN** workspace A sets `profile = "prod"` and workspace B sets `profile = "staging"` and credentials are saved for each profile in `credentials.toml`
- **THEN** `credentials.toml` retains mode `0600` with separate `[profiles.prod]` and `[profiles.staging]` tables, and each workspace reads only its own profile's credentials

#### Scenario: Active profile does not leak legacy or other profile credentials
- **WHEN** a workspace specifies `profile = "staging"` whose `[profiles.staging]` table is missing `r2_secret_access_key` while top-level legacy credentials define `r2_secret_access_key`
- **THEN** reading secrets for `"staging"` returns `undefined` for `r2_secret_access_key` rather than falling back to the legacy top-level value

#### Scenario: Legacy workspaces without profile continue working unchanged
- **WHEN** a workspace has no `profile` in `.castloop/config.toml` and `CASTLOOP_PROFILE` is unset
- **THEN** the CLI reads and writes top-level keys in `credentials.toml` identically to prior versions

#### Scenario: Auth list reports profiles without exposing secrets
- **WHEN** the administrator runs `castloop auth list` (or `castloop auth list --json`)
- **THEN** the CLI lists configured profile names (including legacy default if present) and which credential keys are set without printing any secret value

### Requirement: Single-Show ID omission
When `<show>` is omitted on Show, Episode, recovery, redirect, or delivery commands, the CLI SHALL resolve `<show>` automatically if the local workspace contains exactly one Show (across local `<show-id>/show.toml` directories and non-deleted `.castloop/state.json` entries) and SHALL exit with code 2 when zero or multiple Shows exist.

#### Scenario: Single-Show workspace omits show ID across commands
- **WHEN** a workspace contains exactly one Show `s-aaaaaaaa` and the administrator runs `show info`, `episode list`, `episode info e-bbbbbbbb`, `episode upload-audio e-bbbbbbbb audio.mp3`, or `show upload-cover cover.jpg`
- **THEN** the CLI resolves the Show ID to `s-aaaaaaaa` and executes the command identically to passing `s-aaaaaaaa` explicitly

#### Scenario: Zero or multiple Shows require explicit show ID
- **WHEN** a workspace contains zero Shows or two or more Shows and the administrator omits `<show>` on a Show-scoped command
- **THEN** the CLI exits with code 2 without sending remote mutations and instructs the administrator to specify `<show>`

### Requirement: Workspace agent guide creation

After successful explicit workspace initialization, PodAerie SHALL create AGENTS.md in the selected workspace root if absent. It SHALL preserve existing entries without following symbolic links. A failure writing this optional guide SHALL produce a warning without invalidating successful initialization or changing structured stdout.

#### Scenario: Local initialization
- **WHEN** an administrator runs `podaerie init` in a fresh directory
- **THEN** AGENTS.md appears alongside .podaerie in that directory

#### Scenario: Deployment from another directory
- **WHEN** create-mode setup succeeds with a different directory selected by `--workspace` and no existing guide
- **THEN** the selected directory receives the same guide as init and the invocation directory remains unchanged

#### Scenario: Existing instructions
- **WHEN** either command encounters an existing AGENTS.md file or symbolic link
- **THEN** it leaves the entry and any link target untouched and continues normally

#### Scenario: Ineligible operations
- **WHEN** setup runs with `--dry-run` or `--update`, initialization is rejected, or RSS import initializes a workspace implicitly
- **THEN** the operation neither creates nor changes AGENTS.md

#### Scenario: Guide write fails
- **WHEN** a filesystem error prevents creating the guide after otherwise successful initialization
- **THEN** stderr identifies AGENTS.md without exposing secrets and the command retains its successful result

### Requirement: Portable podcast administration instructions

The guide SHALL identify the PodAerie workspace, describe basic CLI use and map all four optional skills to their workflows. It SHALL contain no installation-specific values or source checkout paths.

#### Scenario: Agent starts without installed skills
- **WHEN** an agent reads the generated guide
- **THEN** it can find `podaerie --help`, a read-only example and `npx skills add simosako/podaerie` without any automatic installation
- **AND** it can identify `podaerie-setup` for deployment and updates, `podaerie-onboarding` for the first Show and Episode, `podaerie-migrate` for RSS transfer and `podaerie` for routine operations and recovery

#### Scenario: Agent prepares a consequential action
- **WHEN** an agent consults the guide before changing a podcast
- **THEN** it is instructed to preview where supported, obtain explicit approval before publication, scheduling or deletion, keep credentials out of chat, logs and version control, and use the CLI instead of editing .podaerie internals
