# Spec Delta

## MODIFIED Requirements

### Requirement: Lifecycle skill coverage and discoverability
The repository SHALL provide six standalone agent skills—`skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie/SKILL.md`, `skills/podaerie-editorial/SKILL.md`, and `skills/podaerie-produce/SKILL.md`—each containing valid YAML frontmatter (`name`, `description`) and clear scope boundaries relative to one another, and SHALL cross-link them from repository documentation.

#### Scenario: Each lifecycle stage maps to a distinct skill
- **WHEN** an agent inspects `skills/` to handle initial Cloudflare deployment, first-podcast creation, existing RSS migration, ongoing show operations, editorial guidance, or episode production drafting and optional transcription
- **THEN** it finds a dedicated `SKILL.md` with matching `name` and `description` frontmatter for `podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`, `podaerie-editorial`, and `podaerie-produce`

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

## ADDED Requirements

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
