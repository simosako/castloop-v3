# cli-distribution Specification Delta

## ADDED Requirements

### Requirement: Cross-platform npm package artifact without `cf` dependency
Castloop SHALL be published as an npm package exposing `castloop` (`dist/castloop.mjs`), prebuilt Workers (`dist/workers/`), `README.md`, and `LICENSE`, declaring `engines.node >=22.23.0` with a single version source shared with `castloop --version`. The package SHALL NOT list `cf` in `dependencies`, `optionalDependencies`, or `peerDependencies`, and SHALL exclude dev files.

#### Scenario: Packed tarball installs and runs cleanly in isolation
- **WHEN** `npm pack` produces the release tarball and it is installed into a clean temporary directory outside the repository without `cf` installed
- **THEN** `castloop --version` prints `0.7.0`, `castloop setup --help` exits 0, `dist/workers/` artifacts are present in the installed package, and `cf` is not installed by npm

#### Scenario: Package manifest excludes `cf` from all npm install dependency fields
- **WHEN** the published package's `package.json` is inspected
- **THEN** `cf` is absent from `dependencies`, `optionalDependencies`, and `peerDependencies`, and `files` excludes tests, `.local-test/`, `openspec/`, and credential files

### Requirement: Automated npm release workflow replacing OS binaries
The release workflow triggered by `v*` tags SHALL build the CLI and prebuilt Workers on Node.js, verify the packed tarball via an isolated smoke install test, publish the package to npm using Trusted Publishing (OIDC) with provenance enabled, and create or update the GitHub Release without building or uploading OS-specific Bun binaries or `SHA256SUMS`.

#### Scenario: Tag release publishes provenance-backed npm package
- **WHEN** a `v0.7.0` (or later) tag is pushed
- **THEN** `.github/workflows/release.yml` runs tests/build/pack verification on Node.js, publishes the package to npm with provenance, and creates the GitHub Release notes without requiring Bun or OS-specific binary artifacts
