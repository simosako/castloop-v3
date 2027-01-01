# Spec Delta

## ADDED Requirements

### Requirement: Separate optional transcription package distribution
The repository SHALL build, stage, smoke-test, and publish `@podaerie/transcribe` separately from `podaerie` with provenance and a single `"podaerie-transcribe"` binary on Node.js `>=22.23.0`, without bundling ONNX weights or adding `cf` or `wrangler` to install dependencies. The core `podaerie` package SHALL exclude `sherpa-onnx-node` and `@podaerie/transcribe` from all install dependency fields.

#### Scenario: Staged @podaerie/transcribe tarball installs and runs offline checks in isolation
- **WHEN** the staging script produces the `@podaerie/transcribe` tarball and it is installed into a clean temporary directory outside the repository with empty `NODE_PATH`
- **THEN** `podaerie-transcribe --version` matches the repository version, `podaerie-transcribe --help` and `podaerie-transcribe models status --json` exit 0, no generic `transcribe` binary is created, and the tarball contains no ONNX model weights or repository test files

#### Scenario: Core podaerie manifest stays isolated from transcription runtime dependencies
- **WHEN** the staged core `podaerie` package manifest (`dist/npm/package.json`) is inspected
- **THEN** `sherpa-onnx-node` and `@podaerie/transcribe` are absent from `dependencies`, `optionalDependencies`, and `peerDependencies`

#### Scenario: Tag release publishes both packages with provenance when configured
- **WHEN** a `v*` release tag is pushed to GitHub
- **THEN** `.github/workflows/release.yml` builds, stages, and smoke-tests both `podaerie` and `@podaerie/transcribe` and publishes each package version to npm with `--provenance --access public` (skipping any package version already present on npm)
