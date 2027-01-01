# Proposal

## Why

Podcast administrators using PodAerie still spend significant manual effort turning an edited recording into an Episode title, summary, show notes (`description`), and chapter timestamps. Our v0.9.0 benchmark and license study (`docs/designs/working-notes/transcription/experiment-results.md`) confirmed that CPU-only local speaker diarization (`sherpa-onnx` with explicit speaker-count support) paired with `SenseVoiceSmall` (`2024-07-17 int8`, commercially permitted under FunASR Model License v1.1) and the administrator's own AI agent produces practical drafting material at zero API cost without Python or Hugging Face accounts—while keeping full verbatim transcript publication out of scope for v0.9.0 and allowing administrators who already have external transcripts to bring their own files.

## What Changes

- Add an optional, standalone npm package **`@podaerie/transcribe`** (workspace package `packages/transcribe/`) exposing a single CLI command **`podaerie-transcribe`** (so both `npm install -g @podaerie/transcribe` and `npx @podaerie/transcribe` work cleanly without colliding with any generic `transcribe` binary).
- Implement CPU-only local transcription and speaker diarization in `@podaerie/transcribe` using `sherpa-onnx-node` (`pyannote-segmentation-3-0`, `wespeaker_en_voxceleb_resnet34_LM.onnx`, and `SenseVoiceSmall 2024-07-17 int8`) plus system-installed `ffmpeg`, using isolated child processes per stage to bound memory, explicit first-time model download consent with third-party license attribution notices, local model caching, and structured JSON (`transcript.json`) + Markdown (`transcript.md`) outputs.
- Keep PodAerie core (`podaerie`) completely free of `sherpa-onnx-node`, native binaries, and model weights so administrators who do not use transcription incur zero extra install size or dependencies.
- Define a per-Episode production workspace layout under `production/<show-id>/episodes/<episode-key>/` (`transcript.md` / BYO transcript formats, optional `transcript.json`, and `draft.md`) that works both before and after `podaerie episode create` and lets work resume across agents.
- Add a sixth standalone lifecycle agent skill **`skills/podaerie-produce/SKILL.md`** (`podaerie-produce`) that reads `production/<show-id>/GUIDE.md` (and optional glossary/templates), checks for and reuses existing/BYO transcripts without unauthorized re-transcription, optionally runs `podaerie-transcribe` with user consent, and drafts titles, summaries, show notes, and chapter candidates while handing remote mutations off to `podaerie` and keeping verbatim transcript publishing out of scope.
- Update the workspace `AGENTS.md` generator (`packages/cli/src/agents.ts`), sibling skill cross-references, `npx skills` tests, npm staging/release automation (supporting OIDC Trusted Publishing for `@podaerie/transcribe` under the `@podaerie` npm organization), and English/Japanese user documentation.

## Capabilities

### New Capabilities
- `local-transcription-cli`: Standalone optional `@podaerie/transcribe` package (`podaerie-transcribe` CLI) for CPU-only local audio conversion via system `ffmpeg`, speaker-count-aware diarization and SenseVoice ASR via `sherpa-onnx-node`, consented model caching with license notices, and reusable JSON/Markdown transcript output.

### Modified Capabilities
- `agent-skills`: Expand standalone lifecycle skills from five to six by adding `podaerie-produce` for per-Episode production workspaces (`production/<show-id>/episodes/<episode-key>/`), bring-your-own (BYO) transcript reuse, optional consented local transcription, and drafting titles/summaries/show notes/chapters without verbatim transcript publishing or remote writes.
- `cli-workspace-and-profiles`: Update the generated workspace `AGENTS.md` template (`Portable podcast administration instructions`) to include `podaerie-produce` and a concise pointer to `production/<show-id>/episodes/<episode-key>/`.
- `cli-distribution`: Extend staging, isolated pack smoke testing, and provenance-backed npm release workflow to optionally publish `@podaerie/transcribe` alongside `podaerie` while keeping `podaerie` core free of native transcription dependencies.

## Impact

- **New workspace package**: `packages/transcribe/` (published separately as `@podaerie/transcribe`, with `sherpa-onnx-node` scoped solely to this package; system `ffmpeg` invoked externally and never bundled).
- **CLI & skills**: `packages/cli/src/agents.ts`, `packages/cli/test/agents.test.ts`, `packages/cli/test/skills.test.ts`, `skills/podaerie-produce/SKILL.md`, and sibling skill cross-references under `skills/podaerie*/SKILL.md`.
- **Packaging & CI/Release**: `package.json`, `scripts/build-transcribe.mjs`, `scripts/stage-transcribe-package.mjs`, `scripts/smoke-pack.mjs`, `.github/workflows/ci.yml`, `.github/workflows/release.yml` (requires creating the public `@podaerie` npm organization and configuring OIDC Trusted Publishing for `@podaerie/transcribe` before publishing).
- **Documentation**: `README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/getting-started.md`, `docs/operations.md`, `docs/backlog.md`, and `AGENTS.md`.
- **Unaffected**: Cloudflare Workers (`packages/worker/`, `packages/delivery/`), `packages/domain/`, management wire protocol (`PodAerie-Protocol: 4`), storage schema 4, RSS feed rendering, and core publishing workflows remain completely unchanged and independent of transcription.
