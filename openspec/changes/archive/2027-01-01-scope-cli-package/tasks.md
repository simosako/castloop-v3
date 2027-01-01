## 1. Release safety

- [x] 1.1 Run an EGM design review against this change before modifying publication targets. Resolve release-blocking findings.
- [x] 1.2 Update release and CI references, verify both names and versions before publication and check scoped retries using mocked registry responses. Cover both retry directions. Assert name and version mismatches on each artifact and inconclusive registry lookups cause zero publishes. Ship with 2.1.

## 2. CLI and migration

- [x] 2.1 Stage the scoped CLI and update smoke checks for both platform layouts, executable names, bundled Workers, version and dependency separation.
- [x] 2.2 Update CLI diagnostic guidance and its tests. Update current English and Japanese docs, workspace and skill instructions, AGENTS.md and v0.9.0 notes with migration and rollback instructions.
- [x] 2.3 Exercise the legacy-to-scoped global install in a temporary prefix with a disposable workspace. Verify both commands, local configuration preservation and independent transcription installation.

## 3. Verification

- [x] 3.1 Run release checks including tests, typecheck, Worker bundle verification and both isolated pack smoke tests. Check active documentation for stale commands.
- [x] 3.2 Run an EGM drift report against this change and retest fixes. Sync the specs including the distribution purpose, validate strictly and archive after verification.

## Release follow-up

Confirm both scoped npm package setups before tagging. Keep actual publishing and legacy deprecation separate from these tasks.
