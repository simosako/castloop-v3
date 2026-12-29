# cli-guided-creation Specification

## Purpose

Defines guided one-shot and interactive `show create` and `episode create` workflows that validate inputs upfront and absorb expected intermediate exit-code-2 readiness states without auto-publishing, as well as actionable `ffmpeg` and `magick` conversion hints when media validation fails.

## Requirements

### Requirement: Guided one-shot and interactive Show creation
The CLI SHALL provide `castloop show create` supporting non-interactive flags (`--json`) and interactive TTY prompts, SHALL validate metadata and cover artwork locally before any writes, SHALL push `publish = false` metadata absorbing expected `show_cover_missing` diagnostics and upload the cover in one exit-0 workflow, and SHALL never auto-publish.

#### Scenario: One-shot show create completes with exit code 0 and stays unpublished
- **WHEN** the administrator runs `castloop show create` with valid Show metadata flags and a valid `--cover <path>` in a configured workspace
- **THEN** the CLI writes `<show-id>/show.toml` with `publish = false` and matching `artwork` filename, submits metadata absorbing intermediate `show_cover_missing`, uploads the cover, updates local state, outputs the Show ID and feed URL, and exits with code 0

#### Scenario: Invalid cover or metadata fails before any remote mutation
- **WHEN** the administrator runs `castloop show create` with an invalid cover image, missing required field in non-interactive mode, or invalid Apple Podcast category
- **THEN** the CLI exits with code 2 with actionable diagnostics (including a `magick` hint for invalid cover media) without creating a local Show directory or calling the management API

#### Scenario: Interactive show create prompts for missing required fields in a TTY
- **WHEN** the administrator runs `castloop show create` in an interactive TTY omitting required fields
- **THEN** the CLI prompts for each missing required field before performing local validation, creation, and cover upload

### Requirement: Guided one-shot and interactive Episode creation
The CLI SHALL provide `castloop episode create [show]` supporting single-Show omission, flags (`--json`), and TTY prompts, SHALL validate metadata, audio, and optional cover locally before writes, SHALL upload metadata (`publish = false`), audio, and optional cover while absorbing expected intermediate missing-audio and missing-`published_at` diagnostics, and SHALL exit 0 without publishing.

#### Scenario: One-shot episode create uploads audio and optional cover with exit code 0
- **WHEN** the administrator runs `castloop episode create` with valid `--title`, `--description`, `--audio <path>` (and optional `--cover <path>`) in a configured workspace
- **THEN** the CLI creates `<show-id>/<episode-id>/episode.toml` with `publish = false`, absorbs intermediate `episode_audio_missing` and missing-`published_at` diagnostics, uploads the audio and optional cover, updates local state, and exits with code 0 while leaving the Episode unpublished

#### Scenario: Invalid audio fails locally before creating draft or remote state
- **WHEN** the administrator runs `castloop episode create` with an unsupported or corrupt audio file
- **THEN** the CLI exits with code 2 with a copy-pasteable `ffmpeg` conversion hint without creating a local Episode directory or mutating remote state

### Requirement: Actionable ffmpeg and magick conversion hints on media validation failures
When local audio or cover artwork inspection fails for a convertible defect, the CLI SHALL append a shell-safe, copy-pasteable `ffmpeg` or `magick` conversion command tailored to the failure while preserving the underlying error message, and SHALL reference the saved `.original` path during RSS import.

#### Scenario: Unsupported or corrupt audio includes copy-pasteable ffmpeg hint
- **WHEN** audio inspection rejects a file with video tracks, an unsupported container/codec (such as WAV or FLAC), corrupt frames, or size over 1 GiB
- **THEN** the `UsageError` message preserves the failure reason and appends a shell-quoted `ffmpeg` conversion command producing a compatible `.m4a` output file without overwriting the input path

#### Scenario: Invalid cover image includes copy-pasteable magick hint
- **WHEN** cover inspection rejects an image with wrong format, non-square or out-of-range dimensions, PNG alpha/transparency, non-RGB JPEG colorspace, or size over 20 MiB
- **THEN** the `UsageError` message preserves the failure reason and appends a shell-quoted `magick` conversion command targeting square RGB output without transparency

#### Scenario: Import failure hints reference saved original path
- **WHEN** `castloop import` downloads an incompatible cover or audio file and saves it as `cover.original` or `audio.original`
- **THEN** the conversion hint references the saved `.original` file path rather than an internal temporary filename
