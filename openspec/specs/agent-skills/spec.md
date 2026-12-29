# agent-skills Specification

## Purpose

Defines lifecycle agent skills that guide AI coding agents through Castloop installation setup, new-podcast onboarding, and existing-feed migration with explicit human confirmation gates and strict secret hygiene.

## Requirements

### Requirement: Lifecycle skill coverage and discoverability
The repository SHALL provide three standalone agent skills—`skills/castloop-setup/SKILL.md`, `skills/castloop-onboarding/SKILL.md`, and `skills/castloop-migrate/SKILL.md`—each containing valid YAML frontmatter (`name`, `description`) and clear scope boundaries relative to the day-2 operational skill `skills/castloop/SKILL.md`, and SHALL cross-link them from repository documentation.

#### Scenario: Each lifecycle stage maps to a distinct skill
- **WHEN** an agent inspects `skills/` to handle initial Cloudflare deployment, first-podcast creation, existing RSS migration, or ongoing show operations
- **THEN** it finds a dedicated `SKILL.md` with matching `name` and `description` frontmatter for `castloop-setup`, `castloop-onboarding`, `castloop-migrate`, and `castloop`

### Requirement: Setup skill workflow and confirmation gates
`skills/castloop-setup/SKILL.md` SHALL instruct agents to verify prerequisites, run the automated setup tool with `--dry-run` before mutating cloud resources, handle manual R2 credential fallback without requesting secrets in chat, verify deployment health, and present the delivery base URL, while requiring explicit user approval before Cloudflare login, resource creation/updates, or overwriting existing local credentials.

#### Scenario: Agent performs guided setup with confirmation before cloud mutations
- **WHEN** an agent follows `castloop-setup` to deploy a new Castloop installation
- **THEN** it runs prerequisite and `--dry-run` checks first, summarizes the planned Cloudflare resources and free-tier considerations, obtains explicit user approval before executing create or `--update`, and reports the management and delivery URLs without displaying any secret values

### Requirement: New-podcast onboarding skill workflow and confirmation gates
`skills/castloop-onboarding/SKILL.md` SHALL instruct agents to guide users from a configured workspace through creating a new Show and publishing its first Episode, including Apple Podcast category validation, cover image and audio format checks with local conversion guidance, handling expected intermediate exit-code-2 validation steps during staged creation, dry-run previewing, explicit user approval before `show publish` and `episode publish`, and post-publish delivery verification.

#### Scenario: Agent guides first Show and Episode creation safely
- **WHEN** an agent follows `castloop-onboarding` to create and publish a user's first podcast episode
- **THEN** it verifies Show metadata and media constraints before upload, explains expected intermediate exit-code-2 states rather than treating them as fatal errors, previews publication with `--dry-run --json`, asks for explicit approval before publishing the Show and Episode, and verifies live delivery with `castloop check --show <show> --delivery --json`

### Requirement: RSS migration skill workflow and confirmation gates
`skills/castloop-migrate/SKILL.md` SHALL guide agents through offline RSS import in a fresh directory with an explicit IANA timezone, issue triage without exposing `author_email_removed` data, resumable upload verification, and old-versus-new feed checks, while requiring explicit user approval before bulk TOML edits, >101-copy full rebuilds, Show publication, and host-transfer redirects.

#### Scenario: Agent triages import warnings and protects destructive or public transitions
- **WHEN** an agent follows `castloop-migrate` to import an existing podcast RSS feed
- **THEN** it summarizes warnings and blocking errors without leaking removed email addresses, obtains approval before editing TOML files, requires separate downtime approval before any >101-copy full rebuild (`--yes` or `recover --rebuild`), verifies uploaded media and feed parity before requesting publication approval, and gates outgoing host-transfer redirects on explicit user confirmation

### Requirement: Secret hygiene across all lifecycle skills
All three lifecycle skills SHALL forbid printing, quoting, logging, or committing secrets (`ADMIN_TOKEN`, R2 S3 keys, Cloudflare API tokens, or private author emails removed during import) and SHALL direct agents to use environment variables or interactive terminal prompts when user-supplied credentials are required.

#### Scenario: Agent avoids secret exposure during fallback or diagnostics
- **WHEN** an agent encounters a manual credential fallback or import diagnostic containing sensitive fields
- **THEN** the skill instructs the agent to have the user enter secrets via no-echo terminal prompts or environment variables outside chat transcripts and to omit raw secret or email values from summaries
