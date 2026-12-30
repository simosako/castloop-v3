# cli-runtime Specification

## Purpose

TBD — Defines the Node.js runtime contract, self-contained Node ESM CLI artifact, and development-only `cf` dependency boundary. Update Purpose after archive.

## Requirements

### Requirement: Node.js sole runtime requirement
The Castloop CLI, setup tooling, and repository development scripts SHALL execute on Node.js (`>=22.23.0`, matching Cloudflare `cf` CLI requirements) without requiring the Bun runtime or any `Bun.*` global APIs at runtime.

#### Scenario: CLI and setup source contain no Bun runtime API calls
- **WHEN** `packages/cli/src/`, `packages/domain/src/`, `scripts/`, and `packages/cli/integration/` are built and executed under Node.js
- **THEN** all file checks, stdin reads, audio metadata parsing, subprocess execution, timers, and module path resolution succeed using standard Node.js APIs with zero Bun runtime dependency

#### Scenario: Repository tests and typechecks run solely under Node.js and npm
- **WHEN** CI or a contributor runs `npm ci`, `npm run typecheck`, `npm run test:domain`, `npm run test:cli`, `npm run test:setup`, and `npm run test:workers` on Node.js
- **THEN** every suite runs via Vitest and exits 0 without Bun installed

### Requirement: Self-contained Node ESM CLI artifact
The repository build SHALL compile the CLI entry point into a standalone executable Node.js ESM bundle (`dist/castloop.mjs` with `#!/usr/bin/env node`) that bundles `@castloop/domain` instead of producing OS-specific Bun single-file executables.

#### Scenario: Built CLI runs directly under Node.js outside workspace resolution
- **WHEN** the CLI bundle is built and invoked as `node dist/castloop.mjs --version` from a directory outside the repository
- **THEN** it prints the current version and exits 0 without resolving workspace symlinks or requiring Bun

### Requirement: No runtime `cf` dependency in package manifests
Package manifests in this repository SHALL NOT list `cf` inside runtime `dependencies`, `optionalDependencies`, or `peerDependencies`.

#### Scenario: Dependency audit confirms `cf` stays development-only
- **WHEN** root and workspace `package.json` files are inspected
- **THEN** `cf` appears only in `devDependencies` (for local tooling and tests) and never in runtime `dependencies`, `optionalDependencies`, or `peerDependencies`
