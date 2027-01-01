## ADDED Requirements

### Requirement: Workspace Git ignore creation

After successful explicit workspace initialization, PodAerie SHALL create `.gitignore` in the selected workspace root if absent. It SHALL preserve existing entries without following symbolic links. A failure writing this optional file SHALL emit a warning on stderr without invalidating initialization or altering structured stdout.

#### Scenario: Local initialization creates workspace `.gitignore`
- **WHEN** an administrator runs `podaerie init` in a fresh directory
- **THEN** `.gitignore` appears alongside `.podaerie` and `AGENTS.md` in that directory

#### Scenario: Create-mode setup writes `.gitignore` to the target workspace
- **WHEN** create-mode `podaerie setup` succeeds with a target directory selected by `--workspace` and no existing `.gitignore`
- **THEN** the selected workspace directory receives the same `.gitignore` as `podaerie init` and the invocation directory remains unchanged

#### Scenario: Existing `.gitignore` file or symbolic link is preserved
- **WHEN** `podaerie init` or create-mode `podaerie setup` encounters an existing `.gitignore` file or live or dangling symbolic link
- **THEN** it leaves the entry and any link target untouched and continues normally

#### Scenario: Ineligible operations do not touch `.gitignore`
- **WHEN** `podaerie setup` runs with `--dry-run` or `--update`, initialization fails, or RSS import initializes a workspace implicitly
- **THEN** the operation neither creates nor modifies `.gitignore`

#### Scenario: Write failure warns without failing initialization
- **WHEN** a filesystem error prevents creating `.gitignore` after otherwise successful initialization
- **THEN** stderr identifies `.gitignore` without exposing secrets or raw paths and the command retains its successful result

### Requirement: Portable workspace Git ignore defaults

The generated `.gitignore` SHALL target private Git repository backup and multi-machine portability. It SHALL exclude machine-local `.podaerie/` state, accidentally placed credentials, CLI backups and temporary files, transcription temp directories, large media binaries, and local model caches while leaving portable configuration, Show and Episode TOML metadata, `AGENTS.md`, `GUIDE.md`, `draft.md`, and transcripts trackable.

#### Scenario: Machine-local state, secrets, backups, and media are ignored
- **WHEN** `git check-ignore` evaluates `.podaerie/state.json`, `.podaerie/pending/op.json`, `.podaerie/abandoned/op.json`, `.podaerie/reidentify.json`, `.podaerie/import/inventory.json`, `credentials.toml`, `.env`, `.env.local`, `s-aaaaaaaa/show.toml.bak`, `s-aaaaaaaa/show.toml.tmp`, `s-aaaaaaaa/cover.jpg`, `s-aaaaaaaa/cover.original`, `production/s-aaaaaaaa/episodes/ep01/episode.mp3`, `podaerie-transcribe-abc/audio.wav`, and `model.onnx` against the generated `.gitignore`
- **THEN** every one of those paths is ignored

#### Scenario: Portable workspace config, metadata, editorial guides, drafts, and transcripts remain trackable
- **WHEN** `git check-ignore` evaluates `AGENTS.md`, `.gitignore`, `.podaerie/config.toml`, `.podaerie/installation.json`, `s-aaaaaaaa/show.toml`, `s-aaaaaaaa/e-bbbbbbbb/episode.toml`, `production/s-aaaaaaaa/GUIDE.md`, `production/s-aaaaaaaa/glossary.md`, `production/s-aaaaaaaa/episodes/ep01/draft.md`, `production/s-aaaaaaaa/episodes/ep01/transcript.md`, and `production/s-aaaaaaaa/episodes/ep01/transcript.json` against the generated `.gitignore`
- **THEN** none of those paths are ignored

#### Scenario: Documentation stays synchronized with the generated `.gitignore`
- **WHEN** an administrator consults `docs/getting-started.md`, `docs/getting-started_ja.md`, or `docs/operations.md` for Git workspace backup and second-machine setup
- **THEN** the documented `.gitignore` template matches the CLI-generated content and advises using a private repository

### Requirement: Fresh-clone local baseline hydration and safety

When `.podaerie/config.toml` exists and `.podaerie/state.json` is absent, `podaerie pull` SHALL initialize `.podaerie/state.json` atomically from remote snapshots without clobbering divergent local TOML files. Corrupt or invalid `.podaerie/state.json` SHALL continue to fail. Baseline-dependent write commands SHALL reject an absent baseline with actionable guidance to run `podaerie pull`.

#### Scenario: Full pull hydrates a freshly cloned workspace with Shows
- **WHEN** an administrator clones a workspace containing `.podaerie/config.toml` and committed `<show-id>/show.toml` without `.podaerie/state.json` and runs `podaerie pull`
- **THEN** `podaerie pull` creates `.podaerie/state.json` atomically, keeps matching local TOML files without creating `.bak` files, backs up divergent local TOML files to `.bak` before installing remote copies, and exits 0

#### Scenario: Full pull hydrates an empty cloned workspace
- **WHEN** `.podaerie/config.toml` exists without `.podaerie/state.json` and remote Show discovery returns zero Shows
- **THEN** `podaerie pull` initializes `.podaerie/state.json` as an empty version 1 baseline (`{"version":1,"shows":{}}`) and exits 0

#### Scenario: Corrupt `state.json` is never silently overwritten by pull
- **WHEN** `.podaerie/state.json` exists with invalid JSON or an invalid schema and the administrator runs `podaerie pull`
- **THEN** `podaerie pull` fails without overwriting `.podaerie/state.json`

#### Scenario: Push and baseline-dependent mutations fail clearly before pull
- **WHEN** `.podaerie/config.toml` exists without `.podaerie/state.json` and the administrator runs `podaerie push`, `podaerie show new`, `podaerie episode new`, or a direct Show or Episode mutation
- **THEN** the command aborts before sending remote mutations with an actionable message instructing the administrator to run `podaerie pull` first

#### Scenario: Status remains read-only with clear missing-baseline guidance
- **WHEN** `.podaerie/config.toml` exists without `.podaerie/state.json` and the administrator runs `podaerie status` or `podaerie status --local`
- **THEN** status does not create `.podaerie/state.json`, retains `code: "baseline_unavailable"` for `.podaerie/state.json`, and points the administrator to run `podaerie pull` to initialize the local baseline
