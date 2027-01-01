## MODIFIED Requirements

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
