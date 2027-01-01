**What this proposes**

Starting with v0.9.0, administrators uninstall `podaerie` and install `@podaerie/cli` once, keeping both commands, workspace data, credentials and deployed Workers. The release workflow checks both scoped manifests before publishing either package, then skips versions already on npm independently. Transcription remains optional, and legacy deprecation requires separate authorization after verification.

**How the existing system works, per this document**

The private CLI workspace already uses `@podaerie/cli`, while staging produces the public `podaerie` package with bundled Workers. The release workflow checks the unscoped package to decide whether to publish the CLI. Both `podaerie` and `podae` invoke the same executable.

**Nit** — `openspec/changes/scope-cli-package/specs/cli-distribution/spec.md` (lines 17–19, Unexpected package identity blocks publication). The scenario compares a manifest version to the release tag without explaining that `0.9.0` matches `v0.9.0`. An example would clarify the intended comparison.

**Nit** — `openspec/changes/scope-cli-package/specs/local-transcription-cli/spec.md` (lines 14–16, Core PodAerie remains independent). “Installs and runs `podaerie`” can be read as installing the legacy package. Distinguish installing `@podaerie/cli` from running `podaerie` so the scenario tests the intended artifact.
