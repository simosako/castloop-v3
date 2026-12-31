# Spec Delta

## ADDED Requirements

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
