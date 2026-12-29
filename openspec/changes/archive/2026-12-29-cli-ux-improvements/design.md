# Design

## Context

Castloop v0.5.0 uses protocol 4 and storage schema 4 across three Cloudflare Workers (`management`, `delivery`, `copier`) and a standalone Bun CLI (`packages/cli`). Phase 1 added one-command Cloudflare deployment (`bun run setup`) and lifecycle agent skills. See `proposal.md` for motivation and `specs/` for normative requirements.

All Phase 2 improvements are strictly client-side (CLI + domain parsing helper + setup workspace config + skills/docs) with zero changes to the Worker HTTP protocol, R2 object layout, or SQLite schema.

## Goals / Non-Goals

**Goals:**
- Display ready-to-subscribe feed URLs (`<delivery_base>/<show-id>/feed.xml`) consistently across CLI inspection and publication commands without adding extra network round-trips to read commands.
- Isolate multi-environment credentials via `[profiles.<name>]` in `credentials.toml` with full backward compatibility for existing flat `credentials.toml` files and `CASTLOOP_*` environment variable overrides.
- Support omitting `<show>` whenever a local workspace unambiguously contains a single Show.
- Provide `show create` and `episode create` for one-shot (flag/`--json`) and interactive (TTY) creation that validate everything locally up front, absorb expected intermediate exit-code-2 steps, and keep `publish = false`.
- Support RSS import both directly within an existing configured workspace (with push-guard protection) and linked via `--workspace <path>`, plus automated old-vs-new parity checks in `castloop import verify`.
- Provide shell-safe, copy-pasteable `ffmpeg` / `magick` conversion hints on local media validation failures.

**Non-Goals:**
- Changing Worker endpoints, protocol version (remains 4), storage schema (remains 4), or breaking existing `show new` / `episode new` / `push` / `import` commands or exit codes.
- Auto-publishing Shows or Episodes during `show create` or `episode create` (publication stays an explicit human-approved step).
- Custom domain automation (`--custom-domain`, Cache Rules, `ZONE_PURGE_TOKEN` — Phase 3) or eliminating CLI R2 S3 keys (Phase 4).

## Decisions

### 1. Delivery Base Storage and Feed URL Resolution
- **Decision**: Add optional `delivery_base` to `configKeys` in `packages/cli/src/config.ts` (validated with the exact same origin rules as `management_url`). Add `resolveDeliveryBase(root, config?)` that reads `config.delivery_base`, falling back to `.castloop/installation.json` (`delivery_base`) when present. Add `feedUrlFor(deliveryBase, showId)` returning `${new URL(deliveryBase).origin}/${showId}/feed.xml`.
  - Authoritative per-Show commands (`check`, `delivery migrate`, `delivery rollback`, `import verify`) use the server's `delivery_base` / target origin directly so Shows migrated to a custom domain always display their active custom-domain feed URL.
  - Local/management commands (`show info`, `show publish`, `show create`, `show list`) resolve `delivery_base` locally via `resolveDeliveryBase(root)` to avoid extra `/check` calls (which scan R2 and paginate).
- **Rationale**: Zero protocol change, zero extra subrequests on `show info` / `show publish`, and immediate ready-to-subscribe feed URLs for every installation set up with `bun run setup` or `castloop config set delivery_base <origin>`.
- **Alternatives considered**: Calling `GET /v1/shows/<id>/check` inside `show info`. Rejected because `/check` verifies R2 media and adds latency/subrequests and could break mocked CLI unit tests.

### 2. Per-Profile `credentials.toml` Schema & Strict Isolation
- **Decision**: Add optional `profile` (`^[a-z0-9][a-z0-9._-]{0,63}$`) to `configKeys` in `.castloop/config.toml`. Extend `credentials.toml` to allow top-level legacy secret keys (`admin_token`, `r2_access_key_id`, `r2_secret_access_key`) AND an optional `[profiles.<name>]` nested table where each profile contains only those same three string keys.
  - Active profile resolution: explicit `--profile` (where supported) -> `environment.CASTLOOP_PROFILE` -> `config.profile` -> `undefined` (legacy top-level).
  - Secret lookup precedence: `CASTLOOP_ADMIN_TOKEN` / `CASTLOOP_CLI_R2_*` env vars ALWAYS override file values. When an active profile is resolved, read ONLY `profiles[profile]` (never fall back to legacy top-level keys). When no profile is active, read ONLY top-level keys.
  - `setSecret(directory, key, value, profile?)` performs an atomic read-modify-write preserving all other profiles and legacy keys, always enforcing mode `0600`.
  - Add `castloop auth list [--json]` reporting profile names (`default` if top-level keys exist, plus sorted named profiles) and boolean key presence (`admin_token`, `r2_access_key_id`, `r2_secret_access_key`) — never values.
  - `scripts/setup/workspace.ts` writes `delivery_base` and `profile = "<prefix>"` to `.castloop/config.toml` and stores credentials under `[profiles.<prefix>]`, checking overwrites strictly against `[profiles.<prefix>]`.
- **Rationale**: Eliminates cross-environment overwrite hazards between test/staging/production while keeping 100% backward compatibility with existing flat `credentials.toml` files and preventing silent fallback from a test profile to production credentials.
- **Alternatives considered**: Separate credential files per profile (`credentials-<profile>.toml`). Rejected because the backlog specifically calls for per-profile storage in `credentials.toml` and a single `0600` TOML file is simpler to back up and inspect with `auth list`.

### 3. Single-Show Workspace Resolution
- **Decision**: Add `resolveWorkspaceShows(root)` and `resolveShowId(root, explicitShow?)` in `packages/cli/src/workspace.ts`.
  - Collect candidate Show IDs from the union of: (a) directories directly under `root` matching `showIdPattern` containing `show.toml`, and (b) Shows in `.castloop/state.json` whose `files["show.toml"]?.deleted !== true`.
  - If `explicitShow` is provided, validate and return it immediately.
  - If omitted and exactly 1 candidate exists, return it. If 0 or 2+ exist, throw `UsageError` listing the ambiguity (or instructing `show new` / `show create` / `pull`).
  - For commands with trailing positional arguments (`show upload-cover [show] <path>`, `show redirect [show] <destination>`, `episode info/update/publish/unpublish/schedule/delete [show] <episode>`, `episode upload-audio/upload-cover [show] <episode> <path>`), register optional trailing args in Commander (e.g. `<arg1> [arg2]`, `<arg1> <arg2> [arg3]`) and dispatch by argument count, rejecting a lone show-ID argument without its required second argument as a clear `UsageError`.
- **Rationale**: Deterministic, works offline, never hits the network unexpectedly, and prevents accidentally mutating the wrong Show when another Show exists in workspace state.
- **Alternatives considered**: Querying remote `discoverShows()` when local workspace is empty. Rejected because offline commands (`episode new`) and ambiguous remote states shouldn't trigger hidden network calls.

### 4. One-Shot & Interactive `show create` and `episode create`
- **Decision**: Implement `packages/cli/src/create.ts` registering `castloop show create` and `castloop episode create [show]`, reusing existing operation receipts (`savePendingOperation`, `submitOperation`, `finishSubmission` / `recordAcceptedOperation`), R2 upload helpers (`putR2Cover`, `stageAudio`), and domain validators (`showSchema`, `episodeSchema`, `checkShowReadiness`, `checkEpisodeReadiness`).
  - **Fail-fast local preflight**: Collect all inputs (flags, plus interactive TTY prompts via `readline/promises` when `!opts.json && stdin.isTTY && stdout.isTTY`), inspect `--cover` / `--audio` locally, and run `showSchema`/`checkShowReadiness` (or `episodeSchema`/`checkEpisodeReadiness`) BEFORE creating any directory or sending any HTTP request.
  - **Absorbing expected intermediate exit-code-2 states**:
    - `show create`: pushes `show.toml` (`publish = false`, `artwork` auto-derived from inspected cover MIME as `cover.jpg` or `cover.png`), ignores only `{ code: "show_cover_missing", path: "show.artwork" }` during that intermediate step, then immediately submits `cover.set` at the accepted revision.
    - `episode create`: pushes `episode.toml` (`publish = false`, `timezone` defaulted from remote Show, `artwork` omitted until optional cover upload), ignores only `episode_audio_missing` (for the created Episode) and—when `--at` was not supplied—`required` on `episodes.<id>.published_at`, then immediately submits `audio.set` (and optional `cover.set`), absorbing missing-`published_at` if `--at` was omitted.
  - **Never auto-publish**: Both commands always write `publish = false` and print the next publication/preview command.
- **Rationale**: Eliminates the confusing multi-step exit-code-2 friction while preserving full receipt safety, idempotency, and human publication gates without touching the Worker protocol.

### 5. Workspace-Integrated RSS Import & `castloop import verify`
- **Decision**:
  - **In-workspace import**: Update `inventoryFor` in `packages/cli/src/import.ts` to avoid any `show_id` already existing on disk in `root` or in `reservedDraftIds(root)` (when `.castloop/state.json` exists). Update `planMetadataPush` in `packages/cli/src/metadata.ts` to check for an active `.castloop/import/inventory.json` whose `show_id` is not yet in `.castloop/state.json`: refuse `castloop push --show <imported-id>` with `UsageError` pointing to `castloop import upload`, and skip `<imported-id>` during bare `castloop push`.
  - **Linked import (`--workspace <path>`)**: Add `linkWorkspaceConfig(targetRoot, sourceWorkspace)` called when `--workspace <path>` is passed to `castloop import` or `castloop import upload`. It reads and validates `<sourceWorkspace>/.castloop/config.toml` (plus `delivery_base` from `installation.json` if absent in `config.toml`), initializes `.castloop/config.toml` + `state.json` in `targetRoot` if absent (or verifies exact equality if already present), and refuses on conflicting configuration.
  - **`castloop import verify [show]`**: Add a pure `readVerificationFeed(xml)` helper in `packages/domain/src/feed-inspection.ts` returning channel metadata and per-item `{ position, guid, is_permalink, pub_date_raw, pub_date_ms, enclosure: { url, length, type } }`. Implement `packages/cli/src/import-verify.ts` comparing old vs. new feeds:
    - Old source: `--old <path-or-url>` or `.castloop/import/source.xml` (incorporating `.castloop/import/inventory.json` synthesized GUIDs and verified downloaded audio sizes when present).
    - New source: `--new <url>` or `${delivery_base}/${showId}/feed.xml` (resolving `delivery_base` from `fetchCheck` when configured, else `resolveDeliveryBase`).
    - Checks: item count parity, exact `<guid>` set & `isPermaLink` parity, `<pubDate>` epoch-second equality, enclosure MIME equivalence (`audio/x-m4a` -> `audio/mp4` normalized warning vs. codec mismatch error) and byte-length parity (checking against verified inventory size when available), plus deterministic sampling (default `--sample 3`: newest, middle, oldest; `--sample 0` skips; `--sample all` checks all) of `HEAD` + `GET Range: bytes=0-0` (`206`, exact `Content-Range: bytes 0-0/<length>`).
- **Rationale**: Lets users import directly in their main workspace or link a staging directory without copying 4 config commands, eliminates manual RSS diffing errors before host transfer, and keeps all existing offline import tests working unchanged.

### 6. Copy-Pasteable `ffmpeg` / `magick` Media Hints
- **Decision**: Add shell-quoting helper (`shellQuote`) and tailored hint builders in `packages/cli/src/media.ts`, accepting an optional `displayPath` argument on `inspectAudio(path, displayPath = path)` and `inspectCover(path, displayPath = path)`.
  - Preserve every existing error message prefix verbatim and append `\nHint: convert with:\n  <command>` for convertible failures (skipping 0-byte / non-file errors).
  - Derive non-clobbering output filenames (e.g. `<stem>-castloop.m4a`, `<stem>-cover.jpg` / `<stem>-cover.png`).
  - Pass `original` (`<show>/cover.original` or `<show>/<ep>/audio.original`) as `displayPath` from `packages/cli/src/import.ts` so import errors give immediately runnable commands against the preserved `.original` file.
- **Rationale**: Keeps full compatibility with existing error substring assertions in tests while giving users and agents safe, copy-pasteable conversion commands.

## Risks / Trade-offs

- **Commander positional argument ambiguity when `<show>` is optional** -> Use explicit arity dispatch (`<arg1> [arg2]`, `<arg1> <arg2> [arg3]`) and reject show-ID-shaped values passed as missing `<path>` or `<episode>` with clear `UsageError` messages; cover every command variant in unit tests.
- **Partial failure mid-`show create` or `episode create` (metadata accepted, media upload interrupted)** -> Reuse `savePendingOperation` / `recordAcceptedOperation` at each step so local `.castloop/state.json` and TOML files remain accurate; report the created Show/Episode ID and the exact resume command (`show upload-cover` or `episode upload-audio`) on mid-flow failure.
- **Old RSS feeds declaring inaccurate `<enclosure length>` vs. actual audio file bytes** -> When `.castloop/import/inventory.json` exists, distinguish between a true Castloop mismatch (new `<enclosure length>` != verified downloaded audio size -> error) and a stale old-feed attribute (new length == verified downloaded size != old RSS length -> warning), avoiding false failures on broken legacy feeds.
- **Updating `scripts/setup/workspace.ts` to write `[profiles.<prefix>]`** -> Update `scripts/setup/setup.test.ts` and verify backward compatibility when reading legacy `credentials.toml` files without `[profiles.*]`.
