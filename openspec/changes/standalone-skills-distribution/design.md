# Design

## Context

See `proposal.md` for motivation. PodAerie already stores its four lifecycle agent skills at `skills/<skill-name>/SKILL.md`, matching the Agent Skills (`agentskills.io`) and `npx skills` (`vercel-labs/skills`) multi-skill repository convention. However, a link audit of `skills/` found 16 repository-relative Markdown links (`../../docs/...`, `../../packages/domain/src/apple-categories.json`, and `../<sibling>/SKILL.md`) that break when skills are installed standalone into user or project agent directories (such as `~/.claude/skills/`, `~/.codex/skills/`, `~/.gemini/skills/`, or `.agents/skills/`).

## Goals / Non-Goals

**Goals:**
- Make each skill directory under `skills/` completely self-contained when copied or installed individually outside the repository.
- Prevent drift between `packages/domain/src/apple-categories.json` and the skill-local copies via automated tests running in CI.
- Document and verify `npx skills add simosako/podaerie` as the primary cross-agent installation and update workflow.

**Non-Goals:**
- Adding a CLI subcommand (`podaerie skills install`) or bundling `skills/` into the published npm tarball (`dist/npm/`).
- Adding Claude Code plugin manifests (`.claude-plugin/`), MCP servers, or third-party skill registries beyond the existing public GitHub repository.
- Rewriting historical Castloop specs, archived changes, or design docs.

## Decisions

### 1. Bundle `references/apple-categories.json` per skill and verify parity in tests
- **Decision**: Copy `packages/domain/src/apple-categories.json` (~2 KB, 23 lines) into `skills/podaerie-onboarding/references/apple-categories.json` and `skills/podaerie-migrate/references/apple-categories.json`, and reference it as `references/apple-categories.json` inside those two `SKILL.md` files. Add a Vitest assertion comparing both copies against `packages/domain/src/apple-categories.json`.
- **Rationale**: Follows the standard Agent Skills `references/` directory convention so `npx skills add` copies the reference alongside `SKILL.md`, keeping both skills offline-capable and self-contained even when installed individually via `--skill`.
- **Alternatives considered**:
  - *Symlinks to `../../packages/domain/src/apple-categories.json`*: Fragile on Windows and broken when `npx skills` fetches or copies individual skill folders from GitHub.
  - *Linking to GitHub raw URL*: Requires network access just to inspect Apple's static category list.
  - *Adding a new CLI subcommand (`podaerie categories`)*: Unnecessary CLI surface expansion for a static 2 KB JSON file when the CLI already validates categories during `show create` and `check --local`.

### 2. Replace `../../docs/...` links with canonical GitHub URLs and sibling paths with skill names
- **Decision**: Replace all `../../docs/<file>` links in `skills/*/SKILL.md` with `https://github.com/simosako/podaerie/blob/main/docs/<file>` (preserving anchor fragments), and replace `../<sibling>/SKILL.md` links with inline code skill names (e.g., `` `podaerie-setup` ``, `` `podaerie-onboarding` ``, `` `podaerie-migrate` ``, `` `podaerie` ``).
- **Rationale**: Public GitHub URLs remain valid from any machine without duplicating full administrator guides into every skill. Referring to sibling skills by name works whether the user installed all four skills or a single skill, and regardless of whether a tool stores skills via symlinks or tool-specific directories.
- **Alternatives considered**:
  - *Inlining full docs into `references/`*: Bloats skill context and creates ongoing doc-duplication maintenance burden.
  - *Keeping `../<sibling>/SKILL.md`*: Breaks on single-skill installs (`--skill podaerie-setup`) and non-adjacent layouts.

### 3. Automated skill packaging validation inside `packages/cli/test/skills.test.ts`
- **Decision**: Add `packages/cli/test/skills.test.ts` so it automatically executes under `npm run test:cli` and `.github/workflows/ci.yml` without modifying `package.json`, `vitest.config.ts`, or CI workflows.
- **Checks**:
  1. Exactly the four expected skill directories (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`) exist under `skills/`, each with `SKILL.md` and valid YAML frontmatter (`name` equals directory name; non-empty `description`).
  2. No Markdown link target inside `skills/**` contains `../` or escapes the skill directory.
  3. Every local relative Markdown link target resolves to an existing file inside the same skill directory.
  4. `skills/podaerie-onboarding/references/apple-categories.json` and `skills/podaerie-migrate/references/apple-categories.json` match `packages/domain/src/apple-categories.json` byte-for-byte.
  5. Guard against legacy branding regressions (`castloop` / `bun run setup`) in `skills/`.
- **Rationale**: Zero extra CI configuration; fast (<100 ms) offline test that guarantees standalone integrity on every PR and release.

### 4. Documentation and `npx skills` verification
- **Decision**: Add concise "Agent skills" sections to `README.md`, `README_ja.md`, `docs/installation.md`, and `docs/installation_ja.md` showing:
  - `npx skills add simosako/podaerie` (project-local) and `npx skills add simosako/podaerie -g` (global across workspaces)
  - Single-skill selection (`--skill podaerie-setup`, etc.) and updates (`npx skills update`)
  - Clear list of all four skills and their lifecycle roles.
- **Verification**: During implementation, run `npx skills add` against the local repository path into an isolated temporary directory (non-interactive flags) to verify that `vercel-labs/skills` detects all four skills and copies `SKILL.md` plus `references/apple-categories.json`. Keep `npx skills` out of unit tests so CI remains offline and deterministic.

## Risks / Trade-offs

- **[Risk] `apple-categories.json` updated in `packages/domain/` without updating skill copies** → **Mitigation**: `packages/cli/test/skills.test.ts` fails immediately in `npm run test:cli` and CI with a clear sync message.
- **[Risk] `npx skills add simosako/podaerie` tracks `main` rather than a specific npm CLI version** → **Mitigation**: PodAerie keeps protocol 4 and backward-compatible CLI flags across v0.7.x; document `npx skills update` alongside `npm install -g podaerie@latest`. If strict version coupling ever becomes necessary, bundling skills into the npm package (`podaerie skills install`) remains a clean future enhancement.
- **[Risk] GitHub doc anchor links drift if doc headings are renamed** → **Mitigation**: Keep `skills.test.ts` verifying that every `https://github.com/simosako/podaerie/blob/main/docs/<path>` URL points to an existing `docs/<path>` file in the repository.
