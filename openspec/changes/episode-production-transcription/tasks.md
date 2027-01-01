# Tasks

## 1. Standalone `@podaerie/transcribe` Package Scaffold and Model Manager

- [x] 1.1 Create `packages/transcribe/` (`package.json`, `tsconfig.json`, `README.md`, `THIRD_PARTY_NOTICES.md`) with `"name": "@podaerie/transcribe"`, single binary `"podaerie-transcribe"`, `engines.node >=22.23.0`, and `sherpa-onnx-node` scoped solely to `packages/transcribe/package.json`; verify `npm install` resolves workspaces cleanly and `packages/cli/package.json` and `packages/domain/package.json` remain free of `sherpa-onnx-node`.
- [x] 1.2 Implement pinned model manifest, local cache resolution (`PODAERIE_TRANSCRIBE_CACHE_DIR` / `~/.cache/podaerie/transcribe/models/`), consent gate (`--accept-download` and interactive TTY prompt), SHA-256 checksum verification, safe `.tar.bz2` extraction without path traversal, and `THIRD_PARTY_NOTICES.md` generation in `packages/transcribe/src/models.ts`; verify unit tests cover unconsented non-interactive exit code 2, checksum mismatch rejection, offline cache hit, and license notice emission.
- [x] 1.3 Implement `podaerie-transcribe models status [--json]` and `podaerie-transcribe models download --accept-download` subcommands and verify unit tests confirm `--json` stdout stays clean and `models status` causes zero network or filesystem writes.

## 2. Process-Isolated Audio Conversion, Diarization, and SenseVoice Pipeline

- [x] 2.1 Implement system `ffmpeg` detection and 16 kHz mono PCM WAV conversion (`packages/transcribe/src/ffmpeg.ts`) plus streaming WAV chunk reader (`packages/transcribe/src/wav.ts`) without bundling `ffmpeg`; verify unit tests confirm missing-`ffmpeg` guidance, WAV header/slice reads, and cleanup of temporary WAV files on both success and failure unless `--keep-temp` is passed.
- [x] 2.2 Implement isolated child-process stage entrypoints (`packages/transcribe/src/stage-diarize.ts` using `pyannote-segmentation-3-0` + `wespeaker_en_voxceleb_resnet34_LM` with `--speakers <n>`, and `packages/transcribe/src/stage-transcribe.ts` using `SenseVoiceSmall 2024-07-17 int8` with `--language` and `--no-diarize` chunking); verify unit tests validate argument parsing, speaker clustering options, `--no-diarize` bypass, and clean error reporting when native `sherpa-onnx-node` fails to load.
- [x] 2.3 Implement CLI orchestration (`packages/transcribe/src/main.ts`) and output formatters (`packages/transcribe/src/format.ts`) emitting version 1 `transcript.json` and unproofread `transcript.md`, protecting existing outputs unless `--force` is set, supporting `--dry-run` and `--json` (progress to stderr, one JSON document to stdout), and validating bad inputs with exit code 2; verify unit tests cover all CLI flags, overwrite protection, JSON schema, and dry-run side-effect freedom.

## 3. Build, Staging, Smoke Testing, and Release Packaging

- [x] 3.1 Add `scripts/build-transcribe.mjs`, `scripts/stage-transcribe-package.mjs`, and root `package.json` scripts (`build:transcribe`, `test:transcribe`, `stage:transcribe`, updated `typecheck`) to bundle `dist/podaerie-transcribe.mjs` and stage entrypoints into `dist/npm-transcribe/` with `sherpa-onnx-node` externalized and zero bundled ONNX models; verify `npm run build:transcribe && npm run stage:transcribe && npm run typecheck` succeeds.
- [x] 3.2 Extend `scripts/smoke-pack.mjs` (or add `scripts/smoke-pack-transcribe.mjs`) to pack and install `@podaerie/transcribe` in an isolated temp directory with empty `NODE_PATH`, verifying `podaerie-transcribe --version`, `--help`, `models status --json`, absence of any generic `transcribe` binary, absence of bundled ONNX weights, and verifying `dist/npm/package.json` (`podaerie` core) contains neither `sherpa-onnx-node` nor `@podaerie/transcribe`; run the smoke script to confirm pass.
- [x] 3.3 Update `.github/workflows/ci.yml` to run `npm run test:transcribe` and `npm run build:transcribe`, and update `.github/workflows/release.yml` to build, stage, smoke-test, and publish `@podaerie/transcribe` alongside `podaerie` with `--provenance --access public` (skipping already-published versions); verify workflow YAML syntax and script targets match `package.json`.

## 4. `podaerie-produce` Skill, Production Workspace Convention, and Workspace Guide

- [x] 4.1 Create self-contained `skills/podaerie-produce/SKILL.md` defining the `production/<show-id>/episodes/<episode-key>/` layout, BYO transcript discovery and reuse without unauthorized re-transcription, consented optional invocation of `podaerie-transcribe` / `npx @podaerie/transcribe` with speaker/language hints, `production/<show-id>/GUIDE.md`-informed drafting of titles, summaries, show notes, and chapter candidates into `draft.md`, explicit exclusion of verbatim transcript publishing, untrusted-input handling, secret hygiene, and read-only handoff to `podaerie` and `podaerie-editorial`; verify frontmatter and self-containment checks pass.
- [x] 4.2 Update sibling skills (`skills/podaerie/SKILL.md`, `skills/podaerie-editorial/SKILL.md`, `skills/podaerie-onboarding/SKILL.md`, `skills/podaerie-migrate/SKILL.md`, `skills/podaerie-setup/SKILL.md`) to cross-reference `podaerie-produce` by name, update `packages/cli/src/agents.ts` and `packages/cli/test/agents.test.ts` to include `podaerie-produce` and `production/<show-id>/episodes/<episode-key>/`, and update `packages/cli/test/skills.test.ts` and `scripts/smoke-pack.mjs` for all six skills; verify `npm run test:cli` passes.
- [x] 4.3 Update user-facing and repository documentation (`README.md`, `README_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/getting-started.md`, `docs/operations.md`, `docs/backlog.md`, and `AGENTS.md`) to document `podaerie-produce`, `@podaerie/transcribe` (`podaerie-transcribe`), BYO transcripts, third-party model licenses, and `production/<show-id>/episodes/<episode-key>/` `.gitignore` guidance; verify all relative and canonical links resolve cleanly and `packages/cli/test/skills.test.ts` passes.

## 5. End-to-End Integration Verification

- [x] 5.1 Run full repository checks (`npm run test:domain`, `npm run test:cli`, `npm run test:transcribe`, `npm run test:setup`, `npm run test:workers`, `npm run typecheck`, `npm run stage:npm`, `npm run stage:transcribe`, and isolated pack smoke tests) and confirm zero failures.
- [x] 5.2 Run an end-to-end local verification with `podaerie-transcribe` on a short real audio sample using cached models offline (both with `--speakers` and `--no-diarize`) and verify `transcript.json`, `transcript.md`, `--json` output, and temporary WAV cleanup behave per spec.
- [x] 5.3 Verify `npx skills` discovers all six skills (including `podaerie-produce`) from the local checkout in an isolated temporary directory without cloning PodAerie as a dependency.

## Workflow follow-up

- Confirm `@podaerie` npm organization and OIDC Trusted Publishing for `@podaerie/transcribe` are configured on npmjs.com before pushing the v0.9.0 release tag.
- After implementation and verification pass, sync and archive `episode-production-transcription` via OpenSpec.
