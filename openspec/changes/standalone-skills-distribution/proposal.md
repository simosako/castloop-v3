# Proposal

## Why

PodAerie v0.7.0 removed the need to clone the repository by shipping the CLI and prebuilt Workers through npm (`npm install -g cf podaerie`), yet the four lifecycle agent skills under `skills/podaerie*` still contain repository-relative links (`../../docs/...`, `../../packages/domain/src/apple-categories.json`, `../<sibling>/SKILL.md`) and lack documented one-command installation instructions. Making each skill self-contained and documenting distribution via `npx skills add simosako/podaerie` lets users install and update PodAerie's skills across major AI coding tools (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, etc.) without cloning the repo.

## What Changes

- Make all four lifecycle skills (`skills/podaerie-setup`, `skills/podaerie-onboarding`, `skills/podaerie-migrate`, `skills/podaerie`) fully standalone when installed outside a repository checkout:
  - Replace repository-escaping documentation links (`../../docs/...`) with canonical GitHub URLs (`https://github.com/simosako/podaerie/blob/main/docs/...`).
  - Replace sibling-skill relative file links (`../<skill>/SKILL.md`) with plain skill-name references (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`) so single-skill installs and non-adjacent layouts do not break.
  - Bundle `references/apple-categories.json` inside `skills/podaerie-onboarding/` and `skills/podaerie-migrate/` and reference it locally (`references/apple-categories.json`) instead of `../../packages/domain/src/apple-categories.json`.
- Add automated skill-packaging tests (run under `npm run test:cli` and CI) that validate YAML frontmatter, forbid directory-escaping relative Markdown links (`../`), verify in-skill relative links resolve, and enforce exact parity between bundled `references/apple-categories.json` files and `packages/domain/src/apple-categories.json`.
- Document one-command cross-agent skill installation and updates via `npx skills add simosako/podaerie` (including `-g` global install, `--skill` selection, and `npx skills update`) in `README.md`, `README_ja.md`, `docs/installation.md`, and `docs/installation_ja.md`, and verify skill discovery and installation with `npx skills` in an isolated test environment.

## Capabilities

### New Capabilities

(None — extends the existing `agent-skills` capability.)

### Modified Capabilities

- `agent-skills`: Require all four lifecycle skills to be self-contained (no directory-escaping relative links, bundled local `references/apple-categories.json` synced with domain data, canonical public documentation URLs, and skill-name cross-references) and discoverable/installable via `npx skills add simosako/podaerie` with user-facing documentation in English and Japanese.

## Impact

- **Skills**: `skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie/SKILL.md`, plus new `skills/podaerie-onboarding/references/apple-categories.json` and `skills/podaerie-migrate/references/apple-categories.json`.
- **Tests**: New Vitest suite in `packages/cli/test/skills.test.ts` (picked up automatically by `npm run test:cli` and `.github/workflows/ci.yml`).
- **Docs**: `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`.
- **Runtime / npm package**: No changes to CLI runtime behavior, management protocol, Worker bundles, or `package.json` dependencies (`cf` and `wrangler` remain excluded; npm tarball contents stay unchanged).
