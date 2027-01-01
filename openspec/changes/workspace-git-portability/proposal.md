# Proposal

## Why

Administrators running PodAerie across multiple machines (such as a laptop and a Linux VPS) or backing up editorial guides (`production/<show-id>/GUIDE.md`), Episode drafts, transcripts, and metadata in Git currently receive no workspace `.gitignore` template and hit an `ENOENT` failure on `podaerie pull` when `.podaerie/state.json` is excluded from Git and cloned onto a fresh machine. Solving workspace Git hygiene and fresh-clone baseline hydration before real-world v0.9.x dogfooding prevents accidental commits of secrets, machine-local recovery state, or large media files and makes multi-machine operation work reliably out of the box.

## What Changes

- **Workspace `.gitignore` generation**: Generate a portable `.gitignore` in the selected workspace root alongside `AGENTS.md` after explicit workspace initialization (`podaerie init` and create-mode `podaerie setup`), never overwriting an existing `.gitignore` file or symlink and warning on write failure without failing initialization.
- **Private-repo-friendly default ignore rules**: Exclude machine-local `.podaerie/` state (`state.json`, `pending/`, `abandoned/`, `reidentify.json`, `import/`), accidentally placed credentials/secrets (`credentials.toml`, `.env`, `.env.*`, `*.pem`, `*.key`), CLI backup/temporary files (`*.bak`, `*.bak.*`, `*.tmp`), transcription temp directories (`podaerie-transcribe-*`), large audio/image/original media files, and local model archives/weights (`*.onnx`, `*.tar.bz2`), while keeping `AGENTS.md`, `.gitignore`, `.podaerie/config.toml`, `.podaerie/installation.json`, `<show-id>/**/*.toml`, `production/<show-id>/GUIDE.md`, and `production/<show-id>/episodes/<episode-key>/{draft.md,transcript.*}` trackable by default.
- **Fresh-clone baseline hydration (`podaerie pull`)**: When `.podaerie/config.toml` exists and `.podaerie/state.json` is absent (`ENOENT`), allow `podaerie pull` (both full discovery, including 0 remote Shows, and `--show <show>`) to initialize `.podaerie/state.json` atomically while preserving existing Git-tracked TOML reconciliation (`keep` when matching remote, `.bak` backup when divergent). Continue failing on corrupt or unreadable `state.json`.
- **Actionable missing-baseline guidance**: Keep `podaerie status` read-only with its existing `baseline_unavailable` JSON code while giving a clearer missing-baseline hint pointing to `podaerie pull`, and replace raw `ENOENT` errors in baseline-dependent write/mutation paths (`push`, draft ID allocation, local observation, accepted-operation recording, import baseline save) with a clear error instructing the administrator to run `podaerie pull` first.
- **Documentation and skill alignment**: Document the private-repository Git backup and second-machine workflow (`git clone` → credentials setup → `podaerie doctor` → `podaerie pull`) and synchronized `.gitignore` template in `docs/operations.md`, `docs/getting-started.md`, `docs/getting-started_ja.md`, and `skills/podaerie-produce/SKILL.md`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `cli-workspace-and-profiles`: Add workspace `.gitignore` creation, portable default ignore rules, and fresh-clone `.podaerie/state.json` hydration and missing-baseline safety behavior.

## Impact

- **CLI code**: `packages/cli/src/` (`agents.ts` or new `gitignore.ts`, `main.ts`, `setup/index.ts`, `metadata.ts`, `workspace.ts`, `status-local.ts`)
- **CLI tests**: `packages/cli/test/` (`agents.test.ts` / gitignore tests, `workspace.test.ts`, `commands.test.ts`, `status-local.test.ts`, `setup.test.ts`)
- **Skills & docs**: `skills/podaerie-produce/SKILL.md`, `docs/operations.md`, `docs/getting-started.md`, `docs/getting-started_ja.md`
- **Protocol / Workers / Dependencies**: No Worker, management protocol, storage schema, or package dependency changes.
