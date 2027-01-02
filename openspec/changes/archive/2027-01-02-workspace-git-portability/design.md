# Design

## Context

See [proposal.md](proposal.md) for motivation and scope. Currently:

- Explicit workspace initialization (`podaerie init` in `packages/cli/src/main.ts` and create-mode `podaerie setup` in `packages/cli/src/setup/index.ts`) creates `.podaerie/config.toml`, `.podaerie/state.json`, and `AGENTS.md` (via `writeWorkspaceGuide` in `packages/cli/src/agents.ts`), but does not create `.gitignore`.
- `docs/operations.md` already instructs administrators migrating to a second computer to copy `.podaerie/config.toml` and run `podaerie pull --show <show>`, yet `pullShow` (`packages/cli/src/metadata.ts`) performs an unguarded `readFile(join(root, ".podaerie", "state.json"), "utf8")` and fails with `ENOENT`.
- `planMetadataPush`, `localObservation`, `recordAcceptedOperation`, `saveImportBaseline` (`packages/cli/src/metadata.ts`), and `reservedDraftIds` (`packages/cli/src/workspace.ts`) also read `.podaerie/state.json` directly and surface raw `ENOENT` errors when absent.
- `inspectLocalShows` (`packages/cli/src/status-local.ts`) already handles missing `.podaerie/state.json` read-only with `code: "baseline_unavailable"`, `severity: "error"`, `path: ".podaerie/state.json"`. `inspectDoctorLocal` (`packages/cli/src/doctor-local.ts`) checks `.podaerie/config.toml` and credentials without requiring `state.json`, so `podaerie doctor` already succeeds on a fresh clone.

## Goals / Non-Goals

**Goals:**
- Generate a safe, portable `.gitignore` template during explicit workspace initialization (`init` and create-mode `setup`) using the same non-destructive `flag: "wx"` pattern as `AGENTS.md`.
- Keep all portable text assets (`AGENTS.md`, `.gitignore`, `.podaerie/config.toml`, `.podaerie/installation.json`, `<show-id>/**/*.toml`, `production/<show-id>/GUIDE.md`, `production/<show-id>/episodes/<key>/{draft.md,transcript.*}`) trackable in a private Git repository while ignoring machine-local `.podaerie/` state, secrets, backups, temp files, media binaries, and ONNX caches.
- Make `git clone` → credentials setup → `podaerie doctor` → `podaerie pull` work seamlessly on a second machine when `.podaerie/state.json` is excluded from Git.
- Prevent accidental writes or unhydrated pushes against a fresh clone before `podaerie pull` runs, without silently overwriting corrupt `state.json` files.

**Non-Goals:**
- Automatically running `git init`, committing, or pushing on behalf of the administrator.
- Redesigning `state.json` format, the Cloudflare management protocol, Worker code, or credential storage (`~/.config/podaerie/credentials.toml`).
- Supporting public Git repositories as the default template (`.podaerie/config.toml` and `.podaerie/installation.json` carry non-secret Cloudflare account/URL metadata that is appropriate for private repositories, not public ones; docs will call this out explicitly).

## Decisions

### 1. Workspace `.gitignore` generation mirrors `writeWorkspaceGuide`
- **Decision**: Export `workspaceGitignore` and `writeWorkspaceGitignore(workspace, warn)` (either in a dedicated `packages/cli/src/gitignore.ts` or alongside `packages/cli/src/agents.ts` — dedicated `gitignore.ts` keeps responsibilities clean and small) using `writeFile(join(workspace, ".gitignore"), workspaceGitignore, { flag: "wx" })`.
- **Rationale**: Using `flag: "wx"` guarantees existing `.gitignore` files and live or dangling symlinks are never overwritten or followed, matching the already-tested safety contract of `AGENTS.md`. Warning on unexpected filesystem errors preserves successful `init`/`setup` exit codes and structured output.
- **Alternatives considered**:
  - Appending missing rules to an existing `.gitignore`: rejected because mutating user-owned `.gitignore` files is intrusive and error-prone.
  - Writing `.gitignore` inside `initWorkspace`: rejected because implicit initialization during `podaerie import --workspace` must not create workspace scaffolding files outside `.podaerie/` (same boundary as `AGENTS.md`).

### 2. Template rules (Private-repository Plan A)
- **Decision**: Ship the following default `.gitignore` content:
  ```gitignore
  # PodAerie workspace .gitignore
  # Recommended for a PRIVATE Git repository (.podaerie/config.toml and installation.json
  # contain non-secret Cloudflare account/URL identifiers; drafts and transcripts may be unpublished).

  # Machine-local PodAerie state, sync baseline, recovery journals, and import staging
  .podaerie/state.json
  .podaerie/pending/
  .podaerie/abandoned/
  .podaerie/reidentify.json
  .podaerie/import/

  # Defense-in-depth against accidentally placed credentials or secrets
  # (PodAerie stores credentials outside the workspace in ~/.config/podaerie/credentials.toml)
  credentials.toml
  .env
  .env.*
  *.pem
  *.key

  # CLI backup and temporary files
  *.bak
  *.bak.*
  *.tmp

  # Local transcription temporary working directories (from --keep-temp)
  podaerie-transcribe-*

  # Large audio and artwork binaries (Cloudflare R2 stores published media; keep originals backed up separately)
  *.mp3
  *.m4a
  *.wav
  *.aac
  *.ogg
  *.opus
  *.flac
  *.aif
  *.aiff
  *.jpg
  *.jpeg
  *.png
  *.webp
  *.original

  # Local ONNX model cache if placed inside the workspace
  *.onnx
  *.tar.bz2

  # OS metadata
  .DS_Store
  Thumbs.db
  ```
- **Rationale**: Covers every machine-local artifact created by `@podaerie/cli` and `@podaerie/transcribe` while preserving all human/AI text assets (including Show/Episode TOML files and transcripts) for easy cross-machine sync and review.
- **Alternatives considered**:
  - Ignoring `<show-id>/**/*.toml` or `production/**/transcript.*` by default: rejected by the maintainer in favor of preserving full text history and cross-machine resume in private repos (administrators who prefer lighter repos can add `production/**/transcript.*` themselves).
  - Ignoring `.podaerie/` wholesale: rejected because `.podaerie/config.toml` and `.podaerie/installation.json` are explicitly non-secret and enable immediate `podaerie doctor`, `podaerie pull`, and `podaerie setup --update` after cloning.

### 3. Explicit `ENOENT`-only hydration in `podaerie pull`
- **Decision**: Introduce a small shared helper (e.g., `readWorkspaceState(root, { allowMissing?: boolean, missingMessage?: string })` in `packages/cli/src/metadata.ts` or `workspace.ts`):
  - Only when `error.code === "ENOENT"` and `allowMissing: true` (used exclusively by `pullShow` after `readConfig(root)` has verified `.podaerie/config.toml`), return `{ version: 1, shows: {} }`.
  - In `podaerie pull` (`packages/cli/src/main.ts`), when `discoverShows` returns `0` Shows (and `!options.show`), call `ensureEmptyStateFile(root)` (`writeFile(statePath, '{"version":1,"shows":{}}\n', { flag: "wx", mode: 0o600 })`, ignoring `EEXIST`) so an empty remote installation also ends up hydrated.
  - When `state.json` exists but cannot be parsed or fails `parseState`, throw an error as before (never overwrite corrupt state).
  - In `planMetadataPush`, `reservedDraftIds`, `localObservation`, `recordAcceptedOperation`, and `saveImportBaseline`, pass `allowMissing: false` and convert `ENOENT` into a clear error message (`"Local baseline (.podaerie/state.json) is missing; run podaerie pull first."`, or `"Local baseline (.podaerie/state.json) is missing; run podaerie pull before pushing."` for push).
  - Note: `packages/cli/src/import.ts` already catches errors around `reservedDraftIds` for offline directories without `state.json`, so that existing behavior remains intact.
- **Rationale**: Keeps `podaerie pull` as the single explicit hydration step on a fresh clone. Existing `decidePull` logic already handles `prior = undefined` safely: identical local Git-tracked TOML files are kept cleanly (`"keep"`), while divergent local TOML files are backed up to `.bak` before installing the remote copy (`"backup-and-install"`). Blocking `push` and direct mutations when `state.json` is absent prevents false `create` operations or post-acceptance `local_refresh_failed` receipt retention.
- **Alternatives considered**:
  - Auto-creating `state.json` inside `planMetadataPush` or `localObservation`: rejected because an empty baseline on a clone with committed TOML files would misclassify existing remote Shows as new creates (`push`) or leave unverified baselines during direct mutations.

### 4. Status reporting preserves existing contract
- **Decision**: In `packages/cli/src/status-local.ts`, distinguish `file.status === "missing"` from `file.status === "error"` when building the `baseline_unavailable` issue: keep `code: "baseline_unavailable"`, `severity: "error"`, and `path: ".podaerie/state.json"`, and emit a targeted missing-file message and `next_action: "Run podaerie pull to initialize the local baseline."` (while unreadable/corrupt files continue pointing to inspect `.podaerie/state.json`).
- **Rationale**: Zero breaking changes to the version 1 `status --json` schema or existing tests, while making a freshly cloned workspace immediately self-explanatory.

## Risks / Trade-offs

- **[Accidental use of a public Git repository]** → Mitigate with an explicit comment at the top of the generated `.gitignore` and clear warnings in `docs/operations.md`, `docs/getting-started.md`, and `docs/getting-started_ja.md` stating that `.podaerie/config.toml`, `.podaerie/installation.json`, drafts, and transcripts should only be committed to a **private** repository.
- **[Divergent local TOML in Git vs newer remote state on Cloudflare]** → Mitigate via `pullShow`'s existing `decidePull` behavior: matching TOMLs are kept with zero diff, and divergent TOMLs are saved as `.bak` (ignored by `.gitignore`) before installing the authoritative remote TOML, preventing silent data loss.
- **[Existing workspaces created before v0.9.1 do not automatically receive `.gitignore`]** → Acceptable for a non-intrusive CLI; document the exact template in `docs/getting-started.md`, `docs/getting-started_ja.md`, and `docs/operations.md` (with a unit test verifying doc/code sync, just like `AGENTS.md`) so existing users can copy it in one step.
- **[`podaerie pull` failing mid-way across multiple Shows on a fresh clone]** → Each Show in `pullShow` writes `state.json` atomically after succeeding, so already-pulled Shows persist their baseline and retrying `podaerie pull` picks up cleanly.
