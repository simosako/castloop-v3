# agent-skills Specification

## Purpose

Defines lifecycle agent skills that guide AI coding agents through PodAerie installation setup, new-podcast onboarding, and existing-feed migration with explicit human confirmation gates and strict secret hygiene.

## Requirements

### Requirement: Lifecycle skill coverage and discoverability
The repository SHALL provide five standalone agent skills—`skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie/SKILL.md`, and `skills/podaerie-editorial/SKILL.md`—each containing valid YAML frontmatter (`name`, `description`) and clear scope boundaries relative to one another, and SHALL cross-link them from repository documentation.

#### Scenario: Each lifecycle stage maps to a distinct skill
- **WHEN** an agent inspects `skills/` to handle initial Cloudflare deployment, first-podcast creation, existing RSS migration, ongoing show operations, or editorial guidance
- **THEN** it finds a dedicated `SKILL.md` with matching `name` and `description` frontmatter for `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, and `podaerie-editorial`

### Requirement: Setup skill workflow and confirmation gates
`skills/podaerie-setup/SKILL.md` SHALL guide agents through `workers.dev` and `--custom-domain <host>` setup (create and `--update`) using globally installed `podaerie` (`podaerie setup` / `podae setup`) and `cf`, covering prerequisites, permissions, `--dry-run` previews, secret hygiene, verification, and Show migration handoff while gating mutations on user approval.

#### Scenario: Agent performs guided setup with confirmation before cloud mutations
- **WHEN** an agent follows `podaerie-setup` to deploy a new PodAerie installation
- **THEN** it verifies Node.js, globally installed `cf`, and globally installed `podaerie` (without requiring `git clone` or `bun`), runs `--dry-run` checks first, summarizes the planned Cloudflare resources and free-tier considerations, obtains explicit user approval before executing `podaerie setup` or `podaerie setup --update`, and reports the management URL, delivery base URL, and configured profile without displaying any secret values

#### Scenario: Agent guides automated custom-domain setup and Show migration handoff
- **WHEN** an agent follows `podaerie-setup` to configure a custom delivery domain for a new or existing installation
- **THEN** it explains the required Cloudflare permissions up front, previews the custom-domain plan with `--dry-run`, obtains explicit user approval before executing `podaerie setup [--update] --custom-domain <host>`, keeps `ZONE_PURGE_TOKEN` out of chat and local files, confirms at least one Episode is published before migrating a Show, and gates `podaerie delivery migrate --to https://<host>` followed by `podaerie check --delivery` on user approval

### Requirement: New-podcast onboarding skill workflow and confirmation gates
`skills/podaerie-onboarding/SKILL.md` SHALL guide users through Show and first-Episode creation using `podaerie show create` and `podaerie episode create` (with single-Show omission and CLI media hints), Apple category validation, `--dry-run --json` previews, explicit approval before `show publish` and `episode publish`, and post-publish delivery verification with the feed URL.

#### Scenario: Agent guides first Show and Episode creation safely
- **WHEN** an agent follows `podaerie-onboarding` to create and publish a user's first podcast episode
- **THEN** it validates Show metadata and media via `podaerie show create` and `podaerie episode create` (following CLI `ffmpeg`/`magick` hints only after user approval to convert files), previews publication with `--dry-run --json`, asks for explicit approval before publishing the Show and Episode, verifies live delivery with `podaerie check --delivery --json`, and shares the feed URL

### Requirement: RSS migration skill workflow and confirmation gates
`skills/podaerie-migrate/SKILL.md` SHALL guide agents through RSS import (directly within an existing configured workspace or linked via `--workspace`), explicit IANA timezone selection, issue triage without exposing `author_email_removed` PII, resumable `import upload --json`, and `podaerie import verify --json`, while gating bulk edits, >101-copy rebuilds, publication, and host-transfer redirects on user approval.

#### Scenario: Agent triages import warnings and protects destructive or public transitions
- **WHEN** an agent follows `podaerie-migrate` to import an existing podcast RSS feed
- **THEN** it summarizes warnings and blocking errors without leaking removed email addresses, obtains approval before editing TOML files, requires separate downtime approval before any >101-copy full rebuild (`--yes` or `recover --rebuild`), runs `podaerie import verify --json` after publication to confirm feed and HTTP `206` Range parity, and gates outgoing host-transfer redirects on explicit user confirmation

### Requirement: Secret hygiene across all lifecycle skills
All skills SHALL forbid printing, quoting, logging, or committing secrets (`ADMIN_TOKEN`, R2 S3 keys, Cloudflare API tokens, or private author emails removed during import) and SHALL direct agents to use environment variables or interactive terminal prompts when user-supplied credentials are required.

#### Scenario: Agent avoids secret exposure during fallback or diagnostics
- **WHEN** an agent encounters a manual credential fallback or import diagnostic containing sensitive fields
- **THEN** the skill instructs the agent to have the user enter secrets via no-echo terminal prompts or environment variables outside chat transcripts and to omit raw secret or email values from summaries

### Requirement: Self-contained skill directories
Each skill directory under `skills/` SHALL work outside a checkout, keep relative links inside its directory, use canonical public repository URLs for documentation and refer to sibling skills by name. Onboarding and migration SHALL bundle Apple category data synchronized with the domain package.

#### Scenario: Skill files contain no directory-escaping relative links
- **WHEN** any `SKILL.md` or bundled reference file under `skills/podaerie*/` is inspected
- **THEN** it contains valid YAML frontmatter (`name` matching the directory name and a non-empty `description`), contains no relative Markdown links escaping the skill directory (`../`), resolves every local relative link to an existing file inside that same skill directory, and references sibling skills by name (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`)

#### Scenario: Bundled Apple Podcasts category reference stays synchronized with domain data
- **WHEN** `podaerie-onboarding` or `podaerie-migrate` references Apple Podcasts categories
- **THEN** its `SKILL.md` links to `references/apple-categories.json` within the same skill directory, and the bundled JSON matches `packages/domain/src/apple-categories.json`

#### Scenario: Documentation links remain reachable outside a repository clone
- **WHEN** any lifecycle skill points to PodAerie administrator documentation (such as `operations.md`, `migration-and-restore.md`, `delivery-domains.md`, `deployment.md`, or `getting-started.md`)
- **THEN** it uses a canonical public HTTPS URL under `https://github.com/simosako/podaerie/blob/main/docs/` rather than a repository-relative path

### Requirement: Cross-agent distribution via npx skills
The repository's `skills/` tree SHALL be directly discoverable and installable via `npx skills add simosako/podaerie` without cloning the repository, and user-facing English and Japanese entry and installation guides SHALL document installation, global/single-skill options, and updates.

#### Scenario: Automated discovery and installation via npx skills
- **WHEN** a user runs `npx skills add` targeting the repository (or a local checkout of it) in an isolated workspace without cloning PodAerie as a project dependency
- **THEN** `npx skills` discovers all five skills (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`) and installs each `SKILL.md` together with any bundled `references/` directory intact

#### Scenario: User-facing documentation explains one-command skill installation
- **WHEN** a user reads `README.md`, `README_ja.md`, `docs/installation.md`, or `docs/installation_ja.md`
- **THEN** the document provides the `npx skills add simosako/podaerie` command (along with `-g`, `--skill`, and `npx skills update` guidance) so users of Claude Code, Codex, Gemini CLI, Cursor, and other Agent Skills-compatible tools can install and update the skills without cloning the repository

### Requirement: Show editorial interview
The editorial skill SHALL direct agents to resolve the intended Show, consult its existing guidance, use read-only PodAerie metadata and interview the administrator before saving inferred conventions in `production/<show-id>/GUIDE.md`. The guide SHALL work alone with optional glossary and template files.

#### Scenario: New Show
- **WHEN** there are no published Episodes
- **THEN** the agent asks short rounds of questions about missing preferences, allows deferral and writes only agreed Markdown for the selected Show

#### Scenario: Existing Show
- **WHEN** the administrator requests initial guidance or a review
- **THEN** the agent examines at most the ten newest published Episodes, treats content as evidence only, presents patterns and exceptions for confirmation and leaves unrelated edits intact

### Requirement: Confirmed knowledge only
The skill SHALL direct agents to consult the Show guide at the start of editorial work, read optional references as needed and persist only confirmed durable decisions.

#### Scenario: Correction during production
- **WHEN** an edit suggests a reusable convention
- **THEN** the agent may batch suggestions at completion and saves only accepted changes, without an observations log or persistent list of candidates

#### Scenario: Temporary and recurring changes
- **WHEN** the administrator requests a one-off exception or explicitly changes future practice
- **THEN** the agent leaves guidance alone for the exception, updates only the relevant rule for the explicit lasting change and clarifies ambiguous intent before writing

### Requirement: Editorial cadence and reservations
The skill SHALL keep scheduling decisions separate from saving guidance and retain explicit approval for scheduling or publishing.

#### Scenario: Preparing a date
- **WHEN** a Show follows a Wednesday cadence
- **THEN** the agent consults current reservations and the Show timezone before suggesting a concrete date, flags conflicts or missing information and makes no reservation from guidance alone

#### Scenario: Changing the cadence
- **WHEN** the administrator changes the regular day with existing reservations
- **THEN** the agent preserves those reservations and asks separately about any affected dates
