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
`skills/castloop-setup/SKILL.md` SHALL guide agents through `workers.dev` and `--custom-domain <host>` setup (create and `--update`), including required Cloudflare permissions, `--dry-run` previews, manual R2 fallback without chat secrets, per-profile credentials, deployment verification, and Show migration handoff (`castloop delivery migrate` + `castloop check --delivery`), while gating login, cloud mutations, same-profile credential overwrites, and Show migration on user approval.

#### Scenario: Agent performs guided setup with confirmation before cloud mutations
- **WHEN** an agent follows `castloop-setup` to deploy a new Castloop installation
- **THEN** it runs prerequisite and `--dry-run` checks first, summarizes the planned Cloudflare resources and free-tier considerations, obtains explicit user approval before executing create or `--update`, and reports the management URL, delivery base URL, and configured profile without displaying any secret values

#### Scenario: Agent guides automated custom-domain setup and Show migration handoff
- **WHEN** an agent follows `castloop-setup` to configure a custom delivery domain for a new or existing installation
- **THEN** it explains the required Cloudflare permissions up front, previews the custom-domain plan with `--dry-run`, obtains explicit user approval before executing `bun run setup [--update] --custom-domain <host>`, keeps `ZONE_PURGE_TOKEN` out of chat and local files, confirms at least one Episode is published before migrating a Show, and gates `castloop delivery migrate --to https://<host>` followed by `castloop check --delivery` on user approval

### Requirement: New-podcast onboarding skill workflow and confirmation gates
`skills/castloop-onboarding/SKILL.md` SHALL guide users through Show and first-Episode creation using `castloop show create` and `castloop episode create` (with single-Show omission and CLI media hints), Apple category validation, `--dry-run --json` previews, explicit approval before `show publish` and `episode publish`, and post-publish delivery verification with the feed URL.

#### Scenario: Agent guides first Show and Episode creation safely
- **WHEN** an agent follows `castloop-onboarding` to create and publish a user's first podcast episode
- **THEN** it validates Show metadata and media via `castloop show create` and `castloop episode create` (following CLI `ffmpeg`/`magick` hints only after user approval to convert files), previews publication with `--dry-run --json`, asks for explicit approval before publishing the Show and Episode, verifies live delivery with `castloop check --delivery --json`, and shares the feed URL

### Requirement: RSS migration skill workflow and confirmation gates
`skills/castloop-migrate/SKILL.md` SHALL guide agents through RSS import (directly within an existing configured workspace or linked via `--workspace`), explicit IANA timezone selection, issue triage without exposing `author_email_removed` PII, resumable `import upload --json`, and `castloop import verify --json`, while gating bulk edits, >101-copy rebuilds, publication, and host-transfer redirects on user approval.

#### Scenario: Agent triages import warnings and protects destructive or public transitions
- **WHEN** an agent follows `castloop-migrate` to import an existing podcast RSS feed
- **THEN** it summarizes warnings and blocking errors without leaking removed email addresses, obtains approval before editing TOML files, requires separate downtime approval before any >101-copy full rebuild (`--yes` or `recover --rebuild`), runs `castloop import verify --json` after publication to confirm feed and HTTP `206` Range parity, and gates outgoing host-transfer redirects on explicit user confirmation

### Requirement: Secret hygiene across all lifecycle skills
All three lifecycle skills SHALL forbid printing, quoting, logging, or committing secrets (`ADMIN_TOKEN`, R2 S3 keys, Cloudflare API tokens, or private author emails removed during import) and SHALL direct agents to use environment variables or interactive terminal prompts when user-supplied credentials are required.

#### Scenario: Agent avoids secret exposure during fallback or diagnostics
- **WHEN** an agent encounters a manual credential fallback or import diagnostic containing sensitive fields
- **THEN** the skill instructs the agent to have the user enter secrets via no-echo terminal prompts or environment variables outside chat transcripts and to omit raw secret or email values from summaries
