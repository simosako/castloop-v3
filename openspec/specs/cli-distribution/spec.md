# cli-distribution Specification

## Purpose

Defines the published PodAerie npm package (`@podaerie/cli`, exposing `podaerie` and `podae`), PodAerie internal identifier consistency, exclusion of `cf` and `wrangler` from runtime install dependencies, and the provenance-backed npm release workflow replacing OS-specific Bun binaries.

## Requirements

### Requirement: Cross-platform PodAerie npm package artifact without `cf` dependency
PodAerie SHALL be published as the public npm package `@podaerie/cli` exposing `podaerie` and `podae` (`dist/podaerie.mjs`), prebuilt Workers (`dist/workers/`), `README.md`, and `LICENSE`, with `engines.node >=22.23.0` and a single version source. It SHALL exclude `cf`, `wrangler`, `workspace:*` references, and dev files from published dependencies and files.

#### Scenario: Packed tarball installs and runs cleanly in isolation
- **WHEN** `npm pack` produces the release tarball from the staged npm package and it is installed into a clean temporary directory outside the repository without `cf` installed and with empty `NODE_PATH`
- **THEN** `podaerie --version` and `podae --version` both print the repository release version, `podaerie setup --help` exits 0, `podaerie setup --prefix test-show --dry-run` fails cleanly with `cf` install guidance (not a module resolution error), `dist/workers/` artifacts are present in the installed package, and `cf` is not installed by npm

#### Scenario: Package manifest excludes `cf` and `wrangler` from all npm install dependency fields
- **WHEN** the published package's `package.json` is inspected
- **THEN** `name` is `"@podaerie/cli"`, `bin` maps both `"podaerie"` and `"podae"` to `"dist/podaerie.mjs"`, `cf` and `wrangler` are absent from `dependencies`, `optionalDependencies`, and `peerDependencies`, no `workspace:*` or `"latest"` dependency specs exist, and `files` excludes tests, `.local-test/`, `openspec/`, and credential files

### Requirement: Consistent PodAerie internal identifiers
The CLI, setup tooling, Workers, and domain package SHALL use PodAerie-branded internal identifiers for the wire protocol header (`PodAerie-Protocol`), workspace and credentials directories (`.podaerie/`, `~/.config/podaerie/`), environment variables and secrets (`PODAERIE_*`), Cloudflare rules (`podaerie_*`), RSS `<generator>PodAerie</generator>`, and `@podaerie/*` workspace packages.

#### Scenario: CLI and Workers communicate using PodAerie identifiers
- **WHEN** the CLI and Workers execute management, delivery, setup, and RSS rendering workflows
- **THEN** management requests require `PodAerie-Protocol: 4`, workspace metadata is stored under `.podaerie/`, credentials resolve from `PODAERIE_*` env vars or `~/.config/podaerie/credentials.toml`, generated RSS includes `<generator>PodAerie</generator>`, and Cloudflare rules use `podaerie_*` references

### Requirement: Automated npm release workflow replacing OS binaries
The release workflow triggered by `v*` tags SHALL build the CLI, prebuilt Workers, and staged npm package on Node.js, verify the packed tarball via an isolated smoke install test, publish the package to npm using Trusted Publishing (OIDC) with provenance enabled, and create or update the GitHub Release without building or uploading OS-specific Bun binaries or `SHA256SUMS`.

#### Scenario: Unexpected package identity blocks publication
- **WHEN** either staged package has a name other than its expected scoped name or a version different from the release tag after removing its leading `v`
- **THEN** the workflow fails before publishing either artifact

#### Scenario: Retry after one package was published
- **WHEN** only one of the two scoped versions already exists on npm
- **THEN** the workflow skips that version and publishes the missing one without querying or publishing the legacy unscoped package

#### Scenario: Tag release publishes provenance-backed npm package
- **WHEN** a `v0.9.0` (or later) tag is pushed
- **THEN** `.github/workflows/release.yml` runs tests/typecheck/build/pack verification on Node.js, publishes `@podaerie/cli` to npm with provenance, and creates the GitHub Release notes without requiring Bun or OS-specific binary artifacts

### Requirement: Separate optional transcription package distribution
The repository SHALL build, stage, smoke-test, and publish `@podaerie/transcribe` separately from `@podaerie/cli` with provenance and a single `"podaerie-transcribe"` binary on Node.js `>=22.23.0`, without bundling ONNX weights or adding `cf` or `wrangler` to install dependencies. The core `@podaerie/cli` package SHALL exclude `sherpa-onnx-node` and `@podaerie/transcribe` from all install dependency fields.

#### Scenario: Staged @podaerie/transcribe tarball installs and runs offline checks in isolation
- **WHEN** the staging script produces the `@podaerie/transcribe` tarball and it is installed into a clean temporary directory outside the repository with empty `NODE_PATH`
- **THEN** `podaerie-transcribe --version` matches the repository version, `podaerie-transcribe --help` and `podaerie-transcribe models status --json` exit 0, no generic `transcribe` binary is created, and the tarball contains no ONNX model weights or repository test files

#### Scenario: Core podaerie manifest stays isolated from transcription runtime dependencies
- **WHEN** the staged core `@podaerie/cli` package manifest (`dist/npm/package.json`) is inspected
- **THEN** `sherpa-onnx-node` and `@podaerie/transcribe` are absent from `dependencies`, `optionalDependencies`, and `peerDependencies`

#### Scenario: Tag release publishes both packages with provenance when configured
- **WHEN** a `v*` release tag is pushed to GitHub
- **THEN** `.github/workflows/release.yml` builds, stages, and smoke-tests both `@podaerie/cli` and `@podaerie/transcribe` and publishes each package version to npm with `--provenance --access public` (skipping any package version already present on npm)

### Requirement: Scoped CLI installation and migration guidance
PodAerie SHALL direct administrators to install and update `@podaerie/cli` and preserve both command names and existing workspace compatibility.

#### Scenario: Global installation replaces the legacy package
- **WHEN** an administrator follows the migration instructions from v0.8.0
- **THEN** they run `npm uninstall -g podaerie` before `npm install -g @podaerie/cli` and can use both commands without reinitializing the workspace, replacing credentials or deploying Workers

#### Scenario: CLI recommends an update
- **WHEN** diagnostics suggest upgrading the CLI
- **THEN** they recommend `npm install -g @podaerie/cli@latest` and retain `podaerie` as the command name
