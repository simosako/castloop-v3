# local-transcription-cli Specification

## Purpose

Defines the standalone optional `@podaerie/transcribe` npm package (`podaerie-transcribe` CLI) that performs CPU-only local audio transcription and speaker diarization for podcast drafting without adding native dependencies to PodAerie core.

## Requirements

### Requirement: Standalone optional CLI package and non-colliding command
PodAerie SHALL provide local transcription through a separate optional npm package named `@podaerie/transcribe` that exposes a single CLI executable named `podaerie-transcribe` on Node.js `>=22.23.0`. It SHALL NOT require Python, `uv`, a GPU, or a Hugging Face account, and it SHALL NOT add native transcription binaries or model weights to the core `@podaerie/cli` package.

#### Scenario: Global installation registers non-colliding command
- **WHEN** an administrator installs `@podaerie/transcribe` globally via npm
- **THEN** the `podaerie-transcribe` executable is available on `PATH`, no generic `transcribe` binary is registered, and `podaerie-transcribe --version` and `podaerie-transcribe --help` exit 0

#### Scenario: On-demand execution via npx resolves single binary
- **WHEN** an administrator invokes `npx @podaerie/transcribe --help` without a prior global install
- **THEN** npm resolves the single `podaerie-transcribe` binary automatically and prints CLI usage with exit code 0

#### Scenario: Core PodAerie remains independent of transcription package
- **WHEN** an administrator installs `@podaerie/cli` and runs `podaerie` without installing `@podaerie/transcribe`
- **THEN** all Show and Episode management, scheduling, publishing, and diagnostics workflows operate unchanged without downloading or requiring `sherpa-onnx-node` or speech models

### Requirement: Consented model download, caching, and license notices
`@podaerie/transcribe` SHALL NOT bundle ONNX model weights in the npm tarball. Before downloading missing models into the local cache (`PODAERIE_TRANSCRIBE_CACHE_DIR` or `~/.cache/podaerie/transcribe/models/`), it SHALL display download size, source URLs, and third-party license notices for all model and runtime components and require explicit consent (`--accept-download` or interactive confirmation).

#### Scenario: First run without consent refuses download and explains terms
- **WHEN** an administrator runs `podaerie-transcribe` on an audio file with missing cached models in a non-interactive shell without `--accept-download`
- **THEN** the CLI downloads nothing, reports the required model sizes, cache path, and license attribution summary, instructs the user to re-run interactively or pass `--accept-download`, and exits with code 2

#### Scenario: Consented download caches models and verifies integrity
- **WHEN** the administrator grants consent (interactively or via `--accept-download`) or runs `podaerie-transcribe models download --accept-download`
- **THEN** the CLI downloads the required ONNX model archives from official release URLs, verifies SHA-256 checksums before activating them in the local cache, and writes a third-party license notice file alongside the cached models

#### Scenario: Cached models run fully offline
- **WHEN** all required models are present in the local cache and the administrator runs `podaerie-transcribe <audio> --out-dir <dir>` without network access
- **THEN** the CLI performs zero network requests and completes transcription using the cached models

#### Scenario: Dry-run and model status inspect prerequisites without side effects
- **WHEN** the administrator runs `podaerie-transcribe <audio> --dry-run` or `podaerie-transcribe models status --json`
- **THEN** the CLI reports `ffmpeg` availability, cache status, planned model downloads, and target output paths without downloading files or modifying output directories

### Requirement: Audio preprocessing and speaker-count-aware local transcription
`podaerie-transcribe` SHALL accept one edited audio file (such as MP3, M4A, or WAV), convert it to 16 kHz mono PCM WAV via system-installed `ffmpeg` without bundling `ffmpeg`, and run CPU-only local speaker diarization and `SenseVoice` speech recognition (`2024-07-17 int8`) with bounded memory via stage isolation. It SHALL support `--speakers <n>` for explicit speaker counts, `--no-diarize` to skip speaker clustering, `--language <ja|en|zh|ko|yue|auto>`, and `--threads <n>`.

#### Scenario: Missing ffmpeg fails with actionable guidance
- **WHEN** `ffmpeg` is not available on `PATH` and the administrator invokes `podaerie-transcribe <audio>`
- **THEN** the CLI exits non-zero before downloading models or running inference and prints clear instructions to install `ffmpeg`

#### Scenario: Explicit speaker count separates multi-speaker episodes
- **WHEN** the administrator runs `podaerie-transcribe episode.mp3 --out-dir <dir> --speakers 4 --language ja` with cached models
- **THEN** the CLI runs audio conversion, speaker diarization configured for 4 clusters, and SenseVoice recognition in isolated stages, producing anonymous speaker labels (`SPEAKER_00` through `SPEAKER_03`) ordered by timestamp

#### Scenario: Diarization can be skipped for single-speaker or fast runs
- **WHEN** the administrator passes `--no-diarize`
- **THEN** the CLI skips speaker diarization (without requiring diarization models to be downloaded) and transcribes segmented audio chunks using SenseVoice with speaker set to `null`

#### Scenario: Invalid CLI options fail fast
- **WHEN** the administrator passes a non-existent input file, an invalid `--speakers` value (such as `0` or non-integer), or an unsupported `--language` value
- **THEN** the CLI exits with code 2 before converting audio or downloading models

### Requirement: Structured and readable transcript outputs
`podaerie-transcribe` SHALL write both a versioned structured JSON artifact (`transcript.json`) and a human/LLM-readable Markdown artifact (`transcript.md`) into the target output directory, preserving existing files unless `--force` is specified. When `--json` is passed, stdout SHALL contain one valid JSON summary document while progress messages go strictly to stderr.

#### Scenario: Output artifacts contain timestamps, anonymous speakers, and metadata
- **WHEN** transcription completes into `<out-dir>`
- **THEN** `<out-dir>/transcript.json` contains `version: 1`, input audio metadata (duration, filename, SHA-256), engine/model metadata, speaker summary statistics, and `segments: [{ start_ms, end_ms, speaker, text }]`, and `<out-dir>/transcript.md` contains the formatted unproofread transcript with timestamps and anonymous speaker IDs

#### Scenario: Existing output files are protected by default
- **WHEN** `<out-dir>/transcript.md` or `<out-dir>/transcript.json` already exists and `--force` is not specified
- **THEN** the CLI refuses to overwrite the existing files, explains how to reuse them or pass `--force`, and exits with code 2

#### Scenario: Structured stdout stays clean under --json
- **WHEN** the administrator runs `podaerie-transcribe <audio> --out-dir <dir> --json`
- **THEN** progress logs are emitted only to stderr, and stdout contains a single valid JSON document reporting output paths, audio duration, elapsed stage timings, and detected speaker counts

### Requirement: Local privacy and temporary file hygiene
`podaerie-transcribe` SHALL process audio entirely locally without uploading audio or transcript text to any third-party service, and SHALL remove temporary intermediate WAV and working files upon completion unless `--keep-temp` is explicitly specified.

#### Scenario: Temporary WAV artifacts are cleaned up after completion
- **WHEN** transcription finishes normally (or fails after creating temporary files) without `--keep-temp`
- **THEN** temporary 16 kHz WAV and intermediate diarization files are removed while the requested output artifacts remain intact
