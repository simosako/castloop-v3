# Tasks

## 1. Workspace `.gitignore` generation and docs synchronization

- [x] 1.1 Create `packages/cli/src/gitignore.ts` exporting `workspaceGitignore` and `writeWorkspaceGitignore` (using `flag: "wx"` to preserve existing files and live/dangling symlinks, warning on unexpected write errors without leaking paths or secrets) and add unit tests in `packages/cli/test/gitignore.test.ts` verifying both `git check-ignore` coverage (ignored vs. trackable paths) and symlink/warning behavior (`npx vitest run packages/cli/test/gitignore.test.ts`)
- [x] 1.2 Wire `writeWorkspaceGitignore` into `podaerie init` (`packages/cli/src/main.ts`) and create-mode `podaerie setup` (`packages/cli/src/setup/index.ts`) while leaving `--dry-run`, `--update`, rejected `init`, and implicit `import` initialization untouched, and verify with CLI and setup tests (`npx vitest run packages/cli/test/commands.test.ts packages/cli/test/setup.test.ts`)
- [x] 1.3 Document the private-repository Git backup and second-machine setup workflow (`git clone` -> credentials setup -> `podaerie doctor` -> `podaerie pull`) and the synchronized `.gitignore` template in `docs/operations.md`, `docs/getting-started.md`, `docs/getting-started_ja.md`, and `skills/podaerie-produce/SKILL.md`, and assert template synchronization in `packages/cli/test/gitignore.test.ts` and skill integrity in `packages/cli/test/skills.test.ts` (`npx vitest run packages/cli/test/gitignore.test.ts packages/cli/test/skills.test.ts`)

## 2. Fresh-clone local baseline hydration and safety

- [x] 2.1 Update `.podaerie/state.json` reads in `packages/cli/src/metadata.ts` (`pullShow`, `planMetadataPush`, `localObservation`, `recordAcceptedOperation`, `saveImportBaseline`), `packages/cli/src/workspace.ts` (`reservedDraftIds`), and `packages/cli/src/main.ts` (`podaerie pull` zero-Show hydration) so `podaerie pull` atomically initializes an absent `state.json` without overwriting corrupt state, while baseline-dependent write commands fail before mutating with actionable guidance to run `podaerie pull` first, and verify with unit/command tests covering fresh clone with matching TOMLs, divergent TOMLs (`.bak`), zero remote Shows, corrupt `state.json`, `push`, and draft creation (`npx vitest run packages/cli/test/workspace.test.ts packages/cli/test/commands.test.ts`)
- [x] 2.2 Distinguish absent vs. unreadable `.podaerie/state.json` in `packages/cli/src/status-local.ts` (keeping `code: "baseline_unavailable"`, `severity: "error"`, `path: ".podaerie/state.json"` while clarifying that `podaerie pull` initializes the local baseline without mutating files), and verify with `packages/cli/test/status-local.test.ts` and `packages/cli/test/status.test.ts` (`npx vitest run packages/cli/test/status-local.test.ts packages/cli/test/status.test.ts`)

## 3. End-to-end verification

- [x] 3.1 Run the full CLI, setup, domain, and typecheck suites (`npm run test:domain && npm run test:cli && npm run test:setup && npm run typecheck`), verify relative Markdown links across edited docs, and confirm no secrets or unintended files appear in `git status` / `git diff`

## Workflow follow-up

- Sync delta specs into `openspec/specs/cli-workspace-and-profiles/spec.md`, validate with `openspec validate --specs`, and archive `workspace-git-portability` after verification passes.
- Bump versions to `v0.9.1`, update `docs/release-notes.md` and `docs/backlog.md`, merge via PR, and tag `v0.9.1` (after maintainer confirmation) to also verify GitHub Actions OIDC Trusted Publishing end to end.
