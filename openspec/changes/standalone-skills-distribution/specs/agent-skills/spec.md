# Spec Delta

## ADDED Requirements

### Requirement: Self-contained skill directories
Each skill directory under `skills/` (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`) SHALL be self-contained so it operates cleanly when installed outside a repository checkout, without directory-escaping relative links (`../`), using canonical public repository URLs for documentation references, plain skill names for sibling-skill references, and bundled local `references/apple-categories.json` files kept in sync with `packages/domain/src/apple-categories.json`.

#### Scenario: Skill files contain no directory-escaping relative links
- **WHEN** any `SKILL.md` or bundled reference file under `skills/podaerie*/` is inspected
- **THEN** it contains valid YAML frontmatter (`name` matching the directory name and a non-empty `description`), contains no relative Markdown links escaping the skill directory (`../`), resolves every local relative link to an existing file inside that same skill directory, and references sibling skills by name (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`)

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
- **THEN** `npx skills` discovers all four skills (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`) and installs each `SKILL.md` together with its bundled `references/` directory intact

#### Scenario: User-facing documentation explains one-command skill installation
- **WHEN** a user reads `README.md`, `README_ja.md`, `docs/installation.md`, or `docs/installation_ja.md`
- **THEN** the document provides the `npx skills add simosako/podaerie` command (along with `-g`, `--skill`, and `npx skills update` guidance) so users of Claude Code, Codex, Gemini CLI, Cursor, and other Agent Skills-compatible tools can install and update the skills without cloning the repository
