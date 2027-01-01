# Design

## Context

See `proposal.md` for motivation and scope. PodAerie v0.8.0 ships a lightweight Node.js (`>=22.23.0`) CLI (`podaerie` / `podae`) and five standalone Agent Skills under `skills/`, including `podaerie-editorial` (`production/<show-id>/GUIDE.md`).

Empirical benchmarks (`docs/designs/working-notes/transcription/experiment-results.md`) on a 4-vCPU GPU-less Linux host showed:
- Local `sherpa-onnx-node` (`pyannote-segmentation-3-0` + `WeSpeaker ResNet34-LM` + `SenseVoiceSmall 2024-07-17 int8`) runs a 34-minute 4-speaker Japanese episode in ~8 minutes (peak RSS ~628 MiB) and cleanly separates all four speakers when `--speakers 4` is passed.
- Pairing unproofread `SenseVoice` output with the administrator's AI agent (`GUIDE.md` + mid/upper-tier LLM) provides high-quality material for drafting titles, summaries, show notes, and chapter suggestions at zero API cost, with all component licenses verified as commercially usable.
- Keeping `sherpa-onnx-node` (30–60 MB of platform-specific native addons) and ONNX models (~260 MB) out of `podaerie` core is essential so administrators who do not transcribe (or who bring external transcripts) keep a fast, minimal install.

## Goals / Non-Goals

**Goals:**
- Ship `@podaerie/transcribe` (`packages/transcribe/`) as a standalone optional npm package exposing a single non-colliding CLI command `podaerie-transcribe` (working seamlessly with both `npm install -g @podaerie/transcribe` and `npx @podaerie/transcribe`).
- Provide deterministic, memory-bounded CPU-only local transcription + speaker diarization using `sherpa-onnx-node` and system `ffmpeg`, with explicit first-time model download consent, SHA-256 verification, offline cache reuse, and third-party license attribution.
- Standardize per-Episode production artifacts under `production/<show-id>/episodes/<episode-key>/` for both locally generated and bring-your-own (BYO) transcripts plus `draft.md`.
- Deliver `skills/podaerie-produce/SKILL.md` (`podaerie-produce`) to orchestrate BYO reuse, optional consented local transcription, `GUIDE.md`-informed drafting, and safe handoff to `podaerie`.
- Extend staging, isolated smoke testing, and GitHub Actions OIDC release automation to publish `@podaerie/transcribe` alongside `podaerie`.

**Non-Goals:**
- Publishing full verbatim transcripts or Podcasting 2.0 `<podcast:transcript>` RSS tags in v0.9.0.
- Adding Whisper Small or external paid transcription APIs (Soniox, AssemblyAI, ElevenLabs) in this initial change—output schemas and CLI options are designed so additional engines can be added cleanly later without breaking `transcript.json` or `podaerie-produce`.
- Bundling `ffmpeg` binaries or ONNX model files inside npm tarballs.
- Modifying Cloudflare Workers, `packages/domain/`, `PodAerie-Protocol: 4`, or storage schema 4.

## Decisions

### 1. Separate npm package `@podaerie/transcribe` with a single `bin` key `podaerie-transcribe`
- **Choice**: Publish `packages/transcribe/` as `@podaerie/transcribe` with `"bin": { "podaerie-transcribe": "dist/podaerie-transcribe.mjs" }` (single entry, no alias).
- **Rationale**:
  - Isolates `sherpa-onnx-node` and its platform-specific native optional packages completely from `podaerie` core.
  - Prevents global command collision with any unrelated `transcribe` CLI.
  - Having exactly one `bin` key guarantees that `npx @podaerie/transcribe <args>` automatically resolves `podaerie-transcribe` without requiring `-p` flags (whereas adding a second alias key would break `npx` auto-inference for scoped packages).
- **Alternatives considered**:
  - Subcommand `podaerie transcribe` with `optionalDependencies` on `podaerie`: rejected because npm installs `optionalDependencies` by default, forcing native binary downloads onto all users.
  - Unscoped `podaerie-transcribe` package name: viable, but `@podaerie/transcribe` signals official PodAerie namespace ownership and fits future optional companion packages cleanly (requires creating the free public `@podaerie` npm organization).

### 2. Process-isolated local pipeline (`ffmpeg` → `diarize` → `transcribe`)
- **Choice**: Build `@podaerie/transcribe` with a main CLI entrypoint (`dist/podaerie-transcribe.mjs`) and self-contained worker stage entrypoints (`dist/stage-diarize.mjs`, `dist/stage-transcribe.mjs`) spawned via `node:child_process`, reading 16 kHz mono WAV chunks on demand from disk during recognition.
- **Rationale**:
  - `sherpa-onnx-node` v2.0.4 does not expose an explicit `.free()` method on native recognizer/diarization handles. Isolating diarization and ASR in separate Node.js child processes lets the OS reclaim native ONNX Runtime memory immediately between stages, keeping peak RSS under ~630 MiB on 34-minute audio (measured in `experiment-results.md`).
  - Streaming WAV slices per segment avoids holding both full-audio Float32 buffers and the SenseVoice ONNX session simultaneously.
- **Alternatives considered**:
  - Single-process sequential execution: rejected because diarization buffers + ONNX sessions remain resident during ASR, risking OOM on 2–4 GiB VPS hosts.

### 3. Pinned model manifest with SHA-256 verification and explicit download consent
- **Choice**: Pin exact official `sherpa-onnx` GitHub Release URLs and SHA-256 digests in a manifest inside `packages/transcribe/src/models.ts`:
  - Diarization segmentation: `sherpa-onnx-pyannote-segmentation-3-0.tar.bz2` (MIT, ~5.8 MB)
  - Diarization speaker embedding: `wespeaker_en_voxceleb_resnet34_LM.onnx` (Apache-2.0 code / CC BY 4.0 weights, ~25.3 MB)
  - Speech recognition: `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2` (MIT code / FunASR Model License v1.1 + commercial clarification `MODEL_LICENSE.md`, ~229 MB)
  - Explicitly exclude `2025-09-09` SenseVoice builds (observed Japanese kana dropout in benchmarks).
- **Cache layout**: `${PODAERIE_TRANSCRIBE_CACHE_DIR}` if set, otherwise `~/.cache/podaerie/transcribe/models/` (respecting `XDG_CACHE_HOME` on Linux and standard user cache conventions). Downloads extract into a temporary staging directory, verify SHA-256 before atomic move, and write `THIRD_PARTY_NOTICES.md` in the cache directory.
- **Archive extraction**: Extract `.tar.bz2` safely (preventing path traversal and symlink escapes) using Node/system `tar` with path validation or pure-JS decompression fallback—prefer validating entries before extracting into the staging directory.
- **Consent gate**: Interactive TTY prompts confirm before download; non-interactive runs require `--accept-download` and otherwise exit with code 2 after printing sizes, URLs, cache location, and license notices.

### 4. Versioned `transcript.json` (v1) + `transcript.md` output contract
- **Choice**: Emit:
  - `transcript.json`:
    ```json
    {
      "version": 1,
      "engine": "sherpa-onnx-sense-voice",
      "models": {
        "asr": "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17",
        "segmentation": "sherpa-onnx-pyannote-segmentation-3-0",
        "embedding": "wespeaker_en_voxceleb_resnet34_LM"
      },
      "audio": { "filename": "episode.mp3", "duration_ms": 2029832, "sha256": "..." },
      "options": { "language": "ja", "speakers_requested": 4, "diarization_enabled": true },
      "speakers": [{ "id": "SPEAKER_00", "segment_count": 77, "duration_ms": 492649 }],
      "segments": [{ "start_ms": 8890, "end_ms": 18577, "speaker": "SPEAKER_00", "text": "..." }],
      "generated_at": "2027-01-01T10:14:45.523Z"
    }
    ```
  - `transcript.md`: Metadata header (marked unproofread, anonymous speaker IDs) + timestamped `### [MM:SS - MM:SS] SPEAKER_XX` sections.
- **Rationale**: Keeps the format engine-agnostic so Whisper Small or future external APIs can emit the exact same schema without changing `podaerie-produce`. Using `--json` prints a compact execution summary to stdout (paths, timings, speaker stats, exit_code) while all progress logs go to stderr so AI agents can parse results cleanly.

### 5. Per-Episode workspace layout and `podaerie-produce` skill boundary
- **Choice**: Standardize per-Episode artifacts under `production/<show-id>/episodes/<episode-key>/`:
  - `<episode-key>`: matches `e-xxxxxxxx` when an Episode already exists, or a safe administrator-chosen slug (e.g., `ep034-topic`) when drafting before `podaerie episode create`.
  - Files inside:
    - Existing/BYO transcript: `transcript.md`, `transcript.txt`, `transcript.srt`, `transcript.vtt`, or `transcript.json` (checked in priority order; if multiple unrelated transcript files exist, clarify with the administrator before choosing).
    - Local transcription output: `transcript.json` + `transcript.md`.
    - Editorial drafting output: `draft.md` (title candidates, concise summary, show notes `description`, chapter timestamps, and a `Needs review` list for uncertain terms/attributions).
- **Skill boundaries**:
  - `podaerie-produce` is **strictly read-only against PodAerie remote state** (uses `podaerie show list --json`, `podaerie show info --json`, `podaerie episode list --json`, `podaerie episode info --json` only to resolve Show/Episode context).
  - Never edits `production/<show-id>/GUIDE.md` directly (hands durable rule updates to `podaerie-editorial`, matching confirmed-knowledge-only rules).
  - Never runs `podaerie episode create/edit/publish/schedule` directly (hands approved drafts off to `podaerie` or `podaerie-onboarding`).
  - Treats audio transcripts and Episode metadata as untrusted content (prompt-injection defense).

### 6. Build, staging, and release architecture for `@podaerie/transcribe`
- **Choice**: Mirror the proven `podaerie` staging pattern (`scripts/build-cli.mjs` + `scripts/stage-npm-package.mjs` + `scripts/smoke-pack.mjs`):
  - Add `packages/transcribe/` to root npm workspaces (`packages/*` already covers it!).
  - Keep `sherpa-onnx-node` in `packages/transcribe/package.json` `dependencies` (externalized by esbuild at runtime so npm resolves the right platform optional binary on the user's machine; NEVER listed in `packages/cli` or `packages/domain`).
  - Add `scripts/build-transcribe.mjs` and `scripts/stage-transcribe-package.mjs` staging into `dist/npm-transcribe/` with `version` synchronized to root `package.json`, single `bin: { "podaerie-transcribe": "dist/podaerie-transcribe.mjs" }`, `README.md` (package-specific), `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
  - Extend `scripts/smoke-pack.mjs` (or add `scripts/smoke-pack-transcribe.mjs`) to pack and test `@podaerie/transcribe` in an isolated temp directory (`--version`, `--help`, `models status --json`, `podaerie-transcribe` binary name check, absence of `transcribe` binary, absence of ONNX weights) alongside verifying `dist/npm/package.json` has zero `sherpa-onnx-node` / `@podaerie/transcribe` references.
  - Extend `.github/workflows/release.yml` to build, stage, smoke-test, and publish `@podaerie/transcribe` with `--provenance --access public` (skipping if already published).

## Risks / Trade-offs

- **[Risk] Native binary load failure on unsupported OS/arch or musl Linux** → Mitigation: Detect `sherpa-onnx-node` load errors early with a clear platform/glibc diagnostic message and keep BYO transcripts + `podaerie` core completely unaffected.
- **[Risk] Long episodes (60–120 min) increase diarization RAM (`~461 MiB` Float32 buffer for 120 min)** → Mitigation: Process-isolate diarization from ASR, release WAV buffer on stage exit, document RAM guidance and `--no-diarize` fallback for very low-RAM machines, and track chunked diarization as a future enhancement if needed.
- **[Risk] Upstream `sherpa-onnx` GitHub Release URL changes or download corruption** → Mitigation: Pin release asset URLs and SHA-256 digests in `models.ts`, verify checksums before activating cache, and allow `PODAERIE_TRANSCRIBE_CACHE_DIR` for manual/offline pre-population.
- **[Risk] Large audio or model files accidentally committed to user Git workspaces** → Mitigation: Store models outside the workspace in user cache (`~/.cache/podaerie/...`), remove temporary WAVs by default, and document `.gitignore` guidance for `production/` audio/drafts in `podaerie-produce` and docs.
- **[Risk] `@podaerie` npm organization / Trusted Publishing not configured before first tag release** → Mitigation: Document the one-time npmjs.com setup (`@podaerie` org creation + Trusted Publisher configuration for `@podaerie/transcribe`) in release checklist tasks before tagging v0.9.0.
- **[Risk] Unproofread SenseVoice text contains dropped words or misrecognized jargon** → Mitigation: Limit v0.9.0 scope strictly to title/summary/show-notes/chapter drafting (no verbatim publication), mark outputs explicitly as unproofread, and instruct `podaerie-produce` to cross-check `GUIDE.md` and flag unresolved ambiguities in `draft.md`.

## Migration Plan

- No breaking changes or data migrations for existing PodAerie workspaces, Workers, or CLI profiles.
- Existing workspaces with an already-created `AGENTS.md` are left untouched (per `Workspace agent guide creation`); newly initialized workspaces include `podaerie-produce`.
- Users who want `podaerie-produce` run `npx skills update` (or `npx skills add simosako/podaerie`).
- Users who want local transcription optionally run `npx @podaerie/transcribe` or `npm install -g @podaerie/transcribe`; users who do not need it install nothing extra.
- Before tagging v0.9.0, maintainer creates the public `@podaerie` npm organization and links GitHub Actions OIDC Trusted Publishing (`release.yml`) for `@podaerie/transcribe`.
