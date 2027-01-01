# Spec Delta

## MODIFIED Requirements

### Requirement: Portable podcast administration instructions

The guide SHALL identify the PodAerie workspace, describe basic CLI use and map all six optional skills to their workflows. It SHALL contain no installation-specific values or source checkout paths.

#### Scenario: Agent starts without installed skills
- **WHEN** an agent reads the generated guide
- **THEN** it can find `podaerie --help`, a read-only example and `npx skills add simosako/podaerie` without any automatic installation
- **AND** it can identify `podaerie-setup` for deployment and updates, `podaerie-onboarding` for the first Show and Episode, `podaerie-migrate` for RSS transfer, `podaerie` for routine operations and recovery, `podaerie-editorial` for Show editorial guidance, and `podaerie-produce` for Episode production drafts and optional local transcription

#### Scenario: Agent prepares a consequential action
- **WHEN** an agent consults the guide before changing a podcast
- **THEN** it is instructed to preview where supported, obtain explicit approval before publication, scheduling or deletion, keep credentials out of chat, logs and version control, and use the CLI instead of editing .podaerie internals

#### Scenario: Agent begins editorial work
- **WHEN** an agent reads a newly generated AGENTS.md
- **THEN** it finds a concise pointer to `production/<show-id>/GUIDE.md` and the optional `podaerie-editorial` skill for creating or updating it, with interview details left to the skill

#### Scenario: Agent begins Episode drafting or transcription
- **WHEN** an agent reads a newly generated AGENTS.md
- **THEN** it finds a concise pointer to `production/<show-id>/episodes/<episode-key>/` and the optional `podaerie-produce` skill for BYO or optional local transcription and Episode drafting, with workflow details left to the skill
