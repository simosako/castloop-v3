# cli-workspace-and-profiles Specification

## Purpose

Defines CLI workspace configuration for delivery origins and ready-to-subscribe feed URLs, per-profile credential isolation in `credentials.toml`, and automatic single-Show ID resolution when `<show>` is omitted.

## Requirements

### Requirement: Delivery base configuration and ready-to-subscribe feed URLs
The CLI SHALL support an optional `delivery_base` origin in `.castloop/config.toml` (falling back to `.castloop/installation.json`), SHALL prefer authoritative server `delivery_base` values when available, and SHALL output ready-to-subscribe `<delivery_base>/<show-id>/feed.xml` URLs in human and `--json` outputs.

#### Scenario: Check displays authoritative per-Show feed URL
- **WHEN** the administrator runs `castloop check` (or `castloop check --json`) for a Show whose check response reports `delivery_base`
- **THEN** the output includes `<delivery_base>/<show-id>/feed.xml` from the server response even if `.castloop/config.toml` has a different or absent `delivery_base`

#### Scenario: Show info, publish, list, and delivery commands display feed URL
- **WHEN** `.castloop/config.toml` (or `.castloop/installation.json`) defines `delivery_base` and the administrator runs `show info`, `show publish`, `show list`, or `delivery migrate`/`rollback`
- **THEN** human output prints the ready-to-subscribe `Feed URL` and `--json` output includes `feed_url`

#### Scenario: Invalid delivery_base is rejected
- **WHEN** the administrator runs `castloop config set delivery_base` with a non-HTTPS remote URL or a URL containing path segments, query parameters, fragments, or credentials
- **THEN** the CLI rejects the value with exit code 2 without modifying `.castloop/config.toml`

### Requirement: Per-profile credential storage and isolation
The CLI SHALL support named `[profiles.<name>]` tables in `credentials.toml` alongside top-level legacy keys, selected via `--profile`, `CASTLOOP_PROFILE`, or `.castloop/config.toml` `profile`, SHALL isolate active profiles from legacy keys while preserving `CASTLOOP_*` environment overrides, and SHALL provide non-secret `castloop auth list`.

#### Scenario: Workspaces with distinct profiles do not collide
- **WHEN** workspace A sets `profile = "prod"` and workspace B sets `profile = "staging"` and credentials are saved for each profile in `credentials.toml`
- **THEN** `credentials.toml` retains mode `0600` with separate `[profiles.prod]` and `[profiles.staging]` tables, and each workspace reads only its own profile's credentials

#### Scenario: Active profile does not leak legacy or other profile credentials
- **WHEN** a workspace specifies `profile = "staging"` whose `[profiles.staging]` table is missing `r2_secret_access_key` while top-level legacy credentials define `r2_secret_access_key`
- **THEN** reading secrets for `"staging"` returns `undefined` for `r2_secret_access_key` rather than falling back to the legacy top-level value

#### Scenario: Legacy workspaces without profile continue working unchanged
- **WHEN** a workspace has no `profile` in `.castloop/config.toml` and `CASTLOOP_PROFILE` is unset
- **THEN** the CLI reads and writes top-level keys in `credentials.toml` identically to prior versions

#### Scenario: Auth list reports profiles without exposing secrets
- **WHEN** the administrator runs `castloop auth list` (or `castloop auth list --json`)
- **THEN** the CLI lists configured profile names (including legacy default if present) and which credential keys are set without printing any secret value

### Requirement: Single-Show ID omission
When `<show>` is omitted on Show, Episode, recovery, redirect, or delivery commands, the CLI SHALL resolve `<show>` automatically if the local workspace contains exactly one Show (across local `<show-id>/show.toml` directories and non-deleted `.castloop/state.json` entries) and SHALL exit with code 2 when zero or multiple Shows exist.

#### Scenario: Single-Show workspace omits show ID across commands
- **WHEN** a workspace contains exactly one Show `s-aaaaaaaa` and the administrator runs `show info`, `episode list`, `episode info e-bbbbbbbb`, `episode upload-audio e-bbbbbbbb audio.mp3`, or `show upload-cover cover.jpg`
- **THEN** the CLI resolves the Show ID to `s-aaaaaaaa` and executes the command identically to passing `s-aaaaaaaa` explicitly

#### Scenario: Zero or multiple Shows require explicit show ID
- **WHEN** a workspace contains zero Shows or two or more Shows and the administrator omits `<show>` on a Show-scoped command
- **THEN** the CLI exits with code 2 without sending remote mutations and instructs the administrator to specify `<show>`

### Requirement: Workspace agent guide creation

After successful explicit workspace initialization, PodAerie SHALL create AGENTS.md in the selected workspace root if absent. It SHALL preserve existing entries without following symbolic links. A failure writing this optional guide SHALL produce a warning without invalidating successful initialization or changing structured stdout.

#### Scenario: Local initialization
- **WHEN** an administrator runs `podaerie init` in a fresh directory
- **THEN** AGENTS.md appears alongside .podaerie in that directory

#### Scenario: Deployment from another directory
- **WHEN** create-mode setup succeeds with a different directory selected by `--workspace` and no existing guide
- **THEN** the selected directory receives the same guide as init and the invocation directory remains unchanged

#### Scenario: Existing instructions
- **WHEN** either command encounters an existing AGENTS.md file or symbolic link
- **THEN** it leaves the entry and any link target untouched and continues normally

#### Scenario: Ineligible operations
- **WHEN** setup runs with `--dry-run` or `--update`, initialization is rejected, or RSS import initializes a workspace implicitly
- **THEN** the operation neither creates nor changes AGENTS.md

#### Scenario: Guide write fails
- **WHEN** a filesystem error prevents creating the guide after otherwise successful initialization
- **THEN** stderr identifies AGENTS.md without exposing secrets and the command retains its successful result

### Requirement: Portable podcast administration instructions

The guide SHALL identify the PodAerie workspace, describe basic CLI use and map all six optional skills to their workflows. It SHALL contain no installation-specific values or source checkout paths.

#### Scenario: Agent starts without installed skills
- **WHEN** an agent reads the generated guide
- **THEN** it can find `podaerie --help`, a read-only example and `npx skills add simosako/podaerie` without any automatic installation
- **AND** it can identify `podaerie-setup` for deployment and updates, `podaerie-onboarding` for the first Show and Episode, `podaerie-migrate` for RSS transfer, `podaerie` for routine operations and recovery, `podaerie-editorial` for Show editorial guidance, and `podaerie-produce` for Episode production drafts and optional local transcription

#### Scenario: Agent prepares a consequential action
- **WHEN** an agent consults the guide before changing a podcast
- **THEN** it is instructed to preview where supported, obtain explicit approval before publication, scheduling or deletion, keep credentials out of chat, logs and version control, and use the CLI instead of editing .podaerie internals

#### Scenario: Agent begins editorial work
- **WHEN** an agent reads a newly generated AGENTS.md
- **THEN** it finds a concise pointer to `production/<show-id>/GUIDE.md` and the optional `podaerie-editorial` skill for creating or updating it, with interview details left to the skill

#### Scenario: Agent begins Episode drafting or transcription
- **WHEN** an agent reads a newly generated AGENTS.md
- **THEN** it finds a concise pointer to `production/<show-id>/episodes/<episode-key>/` and the optional `podaerie-produce` skill for BYO or optional local transcription and Episode drafting, with workflow details left to the skill

### Requirement: Workspace publication summary

`podaerie status` SHALL summarize all locally known and remotely discovered Shows once each. `--show <id>` SHALL restrict results and remote queries to that Show. Status SHALL distinguish recorded publication from live delivery.

#### Scenario: Multiple Shows and scheduled releases
- **WHEN** a workspace includes multiple Shows with past and future scheduled Episodes across pages
- **THEN** each Show reports counts by recorded Episode status, overdue and failed Episode IDs, and its earliest upcoming release with ID and time zone, or no upcoming release
- **AND** stopped publication, restore holds and incomplete withdrawal are visible independently of Episode counts

#### Scenario: Selected Show
- **WHEN** the administrator specifies a valid Show ID
- **THEN** only that Show and its associated changes and receipts are reported, without querying unrelated Shows

#### Scenario: Empty workspace
- **WHEN** discovery succeeds with no Shows and there are no local Shows
- **THEN** the report explicitly indicates an empty workspace and exits successfully

### Requirement: Offline changes and interrupted operations

Status SHALL be read-only and SHALL report local metadata changes and pending operations separately from remote data. With `--local` it SHALL skip credentials and network access.

#### Scenario: Offline inspection after interruption
- **WHEN** an initialized workspace has new and modified TOML files, a pending receipt and interrupted local ID recovery
- **THEN** `status --local` shows the changed relative paths, available operation and Show IDs, and separate local recovery guidance with remote inspection marked skipped
- **AND** it leaves files untouched, makes no requests and does not infer acceptance or rejection from receipt presence

#### Scenario: Unreadable receipt
- **WHEN** a pending record cannot be parsed safely
- **THEN** status reports an incomplete inspection and retains other valid entries without exposing receipt contents

### Requirement: Reliable status reporting

Status SHALL provide equivalent text and version 1 JSON reports with sanitized issues and actionable next checks. It SHALL exclude credentials, raw request bodies and private metadata contents.

#### Scenario: Remote failure
- **WHEN** credentials are missing, discovery fails or one Show cannot be read
- **THEN** available local and successful remote results remain visible, unavailable counts are unknown and the command exits 1
- **AND** `--json` produces one JSON document with version, data, issues and matching exit_code

#### Scenario: Findings versus command failures
- **WHEN** all requested sources were inspected successfully but overdue releases or pending receipts exist
- **THEN** status reports these findings and exits 0

#### Scenario: Invalid selector
- **WHEN** the Show ID is malformed
- **THEN** status exits 2 without querying any Show

### Requirement: Read-only workspace environment diagnosis

`podaerie doctor` SHALL report the running CLI and Node versions, workspace configuration readiness, effective profile and required credential presence, management connectivity, authentication and Worker protocol compatibility, and management bucket listing access. It SHALL require no Show, deployment CLI or write probes. It SHALL skip checks with missing prerequisites, explain why and continue independent checks within finite timeouts.

#### Scenario: Healthy second machine
- **WHEN** a configured administrator runs doctor without cf, with no Shows and an empty accessible management bucket
- **THEN** required checks pass, the report explains that cf is for deployment and updates, and the command exits 0 without claiming upload permission

#### Scenario: Missing workspace
- **WHEN** doctor runs outside an initialized workspace
- **THEN** it identifies missing configuration, skips dependent checks without remote requests, suggests checking the workspace directory and exits 1 without creating files

#### Scenario: Wrong profile
- **WHEN** the selected named profile lacks R2 credentials but another profile has them and management credentials are available
- **THEN** doctor identifies the missing fields without borrowing credentials, skips R2 and still checks management

#### Scenario: Independent remote failures
- **WHEN** the management API rejects a token, times out or returns an incompatible protocol
- **THEN** the report distinguishes authentication rejection, network failure and incompatibility, avoids inferring compatibility from a failed login and retains the independent R2 result

#### Scenario: Restricted bucket
- **WHEN** management succeeds and R2 denies listing
- **THEN** doctor preserves management success, identifies the R2 permission failure and suggests checking bucket scope without uploading, downloading or deleting objects

#### Scenario: Interrupted operation
- **WHEN** local ID recovery or a pending request exists
- **THEN** doctor remains usable without modifying workspace files, retrying mutations, changing credentials or deploying resources

### Requirement: Actionable and safe diagnostic output

Doctor SHALL provide equivalent text and version 1 JSON results with passed, failed or skipped checks. Each finding SHALL include a stable code, affected target, likely cause and safe next check. Diagnostics SHALL exclude credential values, object keys, raw exceptions, configuration contents and request or response bodies from both output streams.

#### Scenario: Machine-readable incomplete diagnosis
- **WHEN** any required check fails or cannot run and the user specifies `--json`
- **THEN** stdout contains one document with version, command, data, issues, next_action and exit_code matching process exit 1, including successful checks and reasons for skips

#### Scenario: Invalid invocation
- **WHEN** doctor receives an invalid option
- **THEN** it exits 2 before attempting remote checks

#### Scenario: Consistent guidance across inspection commands
- **WHEN** status or check encounters a recognized environment failure
- **THEN** it gives compatible troubleshooting guidance in text and JSON while retaining existing fields, codes and exit semantics

#### Scenario: Publication findings remain distinct
- **WHEN** status completes with an overdue Episode and no inspection failures
- **THEN** it retains exit 0 and directs the administrator to inspect the Show and delivery before taking action

### Requirement: Targeted Episode delivery verification

The CLI SHALL support read-only `podaerie check --delivery --episode <id>` with optional `--show <id>` and `--json`. It SHALL verify the selected Episode by its authoritative GUID and advertised enclosure URL and SHALL never substitute another Episode or send management credentials to public endpoints.

#### Scenario: Selected Episode is not the first sample
- **WHEN** the selected Show has multiple Episodes and its feed contains the target GUID and matching enclosure
- **THEN** check verifies only the selected audio via HEAD and bytes=0-0, requires HTTP 206 with matching Content-Range and positive total length, and reports target IDs and outcomes

#### Scenario: Feed or enclosure fails
- **WHEN** the feed is unavailable or invalid, the target is absent, the GUID has a different enclosure, or no target path is advertised
- **THEN** the report identifies the failing condition and exits nonzero without requesting unverified audio

#### Scenario: Audio failure
- **WHEN** the target matches but HEAD or the range probe fails
- **THEN** the report preserves feed success, identifies the failed audio stage and exits nonzero

#### Scenario: Selector and compatibility
- **WHEN** an Episode selector is malformed, used without delivery, combined with local mode, or lacks an explicit Show when exactly one local Show cannot be resolved
- **THEN** check exits 2 before probing delivery

#### Scenario: Single Show and structured output
- **WHEN** exactly one local Show exists and the administrator omits --show with --json
- **THEN** check selects that Show and emits one versioned JSON report with stable issue codes on failure and matching exit_code

#### Scenario: No Episode selector
- **WHEN** check runs without --episode
- **THEN** existing sampling, local checks, JSON fields and exit semantics are preserved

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

### Requirement: CLI and Worker version drift warning in doctor
During its existing `GET /v1/capabilities` check (without extra network calls or npm registry lookups), `podaerie doctor` SHALL read the `PodAerie-Worker-Version` response header and include `worker_version` in `management_api` check details. When protocol compatibility holds but the Worker version differs from the running CLI or is absent, `doctor` SHALL emit a `warning` issue with actionable upgrade guidance while preserving exit code `0`.

#### Scenario: Older or pre-header Worker emits warning and preserves exit 0
- **WHEN** `podaerie doctor` (or `--json`) connects to a protocol-compatible management Worker whose `PodAerie-Worker-Version` is older than the running CLI or absent
- **THEN** the `management_api` check remains `pass` with `worker_version` recorded (or `null` when absent), an issue with `severity: "warning"` and code `worker_version_outdated` or `worker_version_unknown` advises running `podaerie upgrade` (or `podaerie setup --update`), and `doctor` exits 0 when no error issues exist

#### Scenario: Newer Worker advises updating the local CLI
- **WHEN** `podaerie doctor` connects to a protocol-compatible management Worker whose `PodAerie-Worker-Version` is newer than the running CLI
- **THEN** `doctor` emits a `warning` issue (`cli_version_outdated`) advising `npm install -g @podaerie/cli@latest` and exits 0 when no error issues exist

#### Scenario: Matching CLI and Worker versions produce no version warning
- **WHEN** `podaerie doctor` connects to a management Worker whose `PodAerie-Worker-Version` matches the running CLI version
- **THEN** `management_api` reports `worker_version` matching the CLI version and emits no version-drift warning
