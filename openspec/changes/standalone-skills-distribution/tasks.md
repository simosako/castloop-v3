# Tasks

## 1. Self-contained skill packaging and validation

- [x] 1.1 Bundle `packages/domain/src/apple-categories.json` into `skills/podaerie-onboarding/references/apple-categories.json` and `skills/podaerie-migrate/references/apple-categories.json`, and verify byte-for-byte identity with `cmp`.
- [x] 1.2 Update `skills/podaerie-setup/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, and `skills/podaerie/SKILL.md` so `../../docs/...` links use canonical `https://github.com/simosako/podaerie/blob/main/docs/...` URLs, `../../packages/domain/src/apple-categories.json` links use `references/apple-categories.json`, and `../<sibling>/SKILL.md` links use plain skill-name references; verify `grep -rn '\.\./' skills/` produces zero matches.
- [x] 1.3 Add `packages/cli/test/skills.test.ts` validating all four skill directories, YAML frontmatter (`name` and `description`), absence of directory-escaping relative links (`../`), resolution of local relative links within each skill directory, existence of target files for GitHub `docs/` URLs, byte-for-byte parity of bundled `references/apple-categories.json` with `packages/domain/src/apple-categories.json`, and absence of legacy `castloop` / `bun run setup` wording; verify `npx vitest run --config vitest.config.ts packages/cli/test/skills.test.ts` passes.

## 2. Cross-agent distribution documentation (`npx skills`)

- [x] 2.1 Add concise AI agent skills installation and update instructions (`npx skills add simosako/podaerie`, `-g`, `--skill`, `npx skills update`) to `README.md` and `README_ja.md`, and verify all four skill names and links match `skills/podaerie*/SKILL.md`.
- [x] 2.2 Add cross-agent skill installation and update guidance (`npx skills add simosako/podaerie`, `-g`, `--skill`, `npx skills update`) to `docs/installation.md` and `docs/installation_ja.md`, and verify consistency with `README.md` and `README_ja.md`.

## 3. End-to-end verification

- [x] 3.1 Run `npx skills add` against the local repository in an isolated temporary directory (outside the repo, without modifying the user's global agent directories) and verify that `npx skills` discovers all four skills (`podaerie-setup`, `podaerie-onboarding`, `podaerie-migrate`, `podaerie`) and installs each `SKILL.md` together with `references/apple-categories.json` where present, then remove the temporary directory.
- [x] 3.2 Run `npm run test:cli` and `openspec validate --strict` and verify both pass with zero errors.

## Workflow follow-up

- Archive `standalone-skills-distribution` after implementation and verification complete, syncing the delta spec into `openspec/specs/agent-skills/spec.md`.
- Update `docs/backlog.md` to mark simplified AI agent skills distribution completed when shipping.
