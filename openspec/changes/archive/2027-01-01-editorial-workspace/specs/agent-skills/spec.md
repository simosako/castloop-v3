## MODIFIED Requirements

### Requirement: Lifecycle skill coverage and discoverability
The repository SHALL provide five standalone agent skills—`skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie/SKILL.md`, and `skills/podaerie-editorial/SKILL.md`—each containing valid YAML frontmatter (`name`, `description`) and clear scope boundaries relative to one another, and SHALL cross-link them from repository documentation.

#### Scenario: Each lifecycle stage maps to a distinct skill
- **WHEN** an agent inspects `skills/` to handle initial Cloudflare deployment, first-podcast creation, existing RSS migration, ongoing show operations, or editorial guidance
- **THEN** it finds a dedicated `SKILL.md` with matching `name` and `description` frontmatter for `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, and `podaerie-editorial`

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

## ADDED Requirements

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
