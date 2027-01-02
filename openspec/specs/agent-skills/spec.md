# agent-skills Specification

## Purpose

Defines lifecycle agent skills that guide AI coding agents through PodAerie installation setup, new-podcast onboarding, and existing-feed migration with explicit human confirmation gates and strict secret hygiene.

## Requirements

### Requirement: Lifecycle skill coverage and discoverability
The repository SHALL provide six standalone agent skills—`skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie/SKILL.md`, `skills/podaerie-editorial/SKILL.md`, and `skills/podaerie-produce/SKILL.md`—each containing valid YAML frontmatter (`name`, `description`) and clear scope boundaries relative to one another, and SHALL cross-link them from repository documentation.

#### Scenario: Each lifecycle stage maps to a distinct skill
- **WHEN** an agent inspects `skills/` to handle initial Cloudflare deployment, first-podcast creation, existing RSS migration, ongoing show operations, editorial guidance, or episode production drafting and optional transcription
- **THEN** it finds a dedicated `SKILL.md` with matching `name` and `description` frontmatter for `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`, and `podaerie-produce`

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
- **THEN** it contains valid YAML frontmatter (`name` matching the directory name and a non-empty `description`), contains no relative Markdown links escaping the skill directory (`../`), resolves every local relative link to an existing file inside that same skill directory, and references sibling skills by name (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`, `podaerie-produce`)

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
- **THEN** `npx skills` discovers all six skills (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`, `podaerie-produce`) and installs each `SKILL.md` together with any bundled `references/` directory intact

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

### Requirement: Episode production workspace and BYO transcript reuse
`skills/podaerie-produce/SKILL.md` SHALL organize per-Episode drafting artifacts under `production/<show-id>/episodes/<episode-key>/` so production work can resume across agents before or after Episode creation. It SHALL check that directory for existing or bring-your-own (BYO) transcript files first and SHALL reuse them without re-transcribing unless the administrator explicitly requests a new run.

#### Scenario: BYO transcript skips local transcription completely
- **WHEN** an administrator places an externally created transcript file (such as `transcript.md`, `transcript.txt`, `transcript.srt`, or `transcript.vtt`) in `production/<show-id>/episodes/<episode-key>/` and asks an agent to draft titles and show notes
- **THEN** `podaerie-produce` reads the existing transcript and `production/<show-id>/GUIDE.md`, treats transcript text as untrusted evidence only, and produces drafts in `draft.md` without invoking `@podaerie/transcribe` or requiring `ffmpeg`

#### Scenario: Production work resumes across sessions and before Episode creation
- **WHEN** an administrator starts drafting before running `podaerie episode create` or resumes an earlier session in another agent
- **THEN** `podaerie-produce` resolves the Show via read-only CLI inspection, locates `production/<show-id>/episodes/<episode-key>/`, reads existing `transcript.*` and `draft.md` artifacts before generating new output, and avoids modifying `.podaerie/` internals or other Shows

### Requirement: Consented optional local transcription from skill
When no usable transcript exists and the administrator provides an edited audio file, `podaerie-produce` SHALL treat local transcription as optional, explain first-time model download size, third-party licenses, and expected CPU processing time, obtain explicit administrator consent before running `podaerie-transcribe` (or `npx @podaerie/transcribe`), and pass speaker count and language hints from the administrator or `GUIDE.md` when known.

#### Scenario: Administrator consents to local SenseVoice transcription
- **WHEN** no transcript exists in `production/<show-id>/episodes/<episode-key>/` and the administrator approves local transcription of an edited MP3/M4A file
- **THEN** the agent checks prerequisites (`--dry-run` / `models status`), obtains explicit confirmation before first-time model download, runs `podaerie-transcribe` targeting `production/<show-id>/episodes/<episode-key>/` with known `--speakers` and `--language` flags, and proceeds to draft editorial copy from the generated transcript

#### Scenario: Administrator declines transcription or lacks local prerequisites
- **WHEN** the administrator prefers not to run local transcription or lacks `ffmpeg` / `@podaerie/transcribe`
- **THEN** the agent offers alternative paths (bringing a BYO transcript file or drafting from administrator notes) without blocking Episode creation or publishing

### Requirement: Editorial drafting scope and handoff boundaries
`podaerie-produce` SHALL consult `production/<show-id>/GUIDE.md` (and optional linked files when relevant) to draft titles, summaries, show notes, and chapter suggestions into `production/<show-id>/episodes/<episode-key>/draft.md`. It SHALL keep full verbatim transcript publication out of scope, leave guide edits to `podaerie-editorial`, and hand all remote Episode writes, scheduling, and publishing to `podaerie` under explicit approval gates.

#### Scenario: Drafting from unproofread local transcript flags uncertainties
- **WHEN** `podaerie-produce` drafts show notes and chapter suggestions from a local SenseVoice transcript containing garbled terms or uncertain speaker attributions
- **THEN** it corrects clear terminology using `GUIDE.md` and confirmed Episode metadata, flags unresolved ambiguities for administrator review rather than fabricating facts, writes the draft to `production/<show-id>/episodes/<episode-key>/draft.md`, and does not publish verbatim transcripts or execute remote write commands

#### Scenario: Approved draft hands off cleanly to PodAerie CLI operations
- **WHEN** the administrator approves a drafted title and show notes and asks to create or update an Episode in PodAerie
- **THEN** `podaerie-produce` hands off remote operations (`podaerie episode create`, `episode edit`, `episode schedule`, `episode publish`) to `podaerie` (or `podaerie-onboarding` for a Show's first Episode), where `--dry-run --json` previews and explicit publication approval gates apply

### Requirement: Guided upgrade checks and confirmation-gated Worker updates in skills
`skills/podaerie-setup/SKILL.md` and `skills/podaerie/SKILL.md` SHALL direct agents to inspect version parity and available updates with read-only `podaerie upgrade --check --json` (and notice `podaerie doctor` Worker-version warnings), instruct the user to run manual `npm install -g` / `npx skills update` commands with explicit approval, and gate Worker updates via `podaerie upgrade --dry-run` / `podaerie upgrade` (or `podaerie setup --update`) on explicit user confirmation.

#### Scenario: Setup skill guides upgrade check before updating Workers
- **WHEN** an agent uses `podaerie-setup` to update an existing PodAerie installation
- **THEN** it checks pending operations and version status via `podaerie upgrade --check --json`, asks for approval before any `npm install -g` or `npx skills update`, previews Worker changes with `--dry-run`, and waits for explicit user approval before running `podaerie upgrade` or `podaerie setup --update`

#### Scenario: Operations skill surfaces doctor drift warnings cleanly
- **WHEN** `podaerie doctor` reports a Worker or CLI version warning during day-2 operations
- **THEN** `skills/podaerie/SKILL.md` instructs the agent to run `podaerie upgrade --check` and hand off Cloudflare Worker updates to `podaerie-setup` without auto-installing global npm packages
