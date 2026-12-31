# Tasks

## 1. Local inspection

- [x] 1.1 Add a CLI-only status reader for workspace Shows and TOML baselines. Test new, edited, missing and unchanged files and unavailable baselines against temporary workspaces.
- [x] 1.2 List pending IDs and interrupted ID recovery separately. Test valid, abandoned and corrupt receipts, ensure no payload leakage and compare workspace snapshots before and after inspection.
- [x] 1.3 Document local findings and the limits of receipt evidence in docs/operations.md. Check guidance against existing retry, abandon and recover-local behavior.

## 2. Workspace summary and CLI

- [x] 2.1 Share management pagination and add discovery and aggregation. Test empty, local-only and multiple Shows, filtering, more than 100 Episodes, mixed revisions, overdue times, next release, errors, holds and withdrawal.
- [x] 2.2 Wire status, --show, --local and --json into main.ts with read-only access during ID recovery. Verify no network or credential reads offline, no mutation calls online and unchanged guards for writes.
- [x] 2.3 Render text and versioned JSON with safe issues. Test partial results, unavailable counts, missing credentials, invalid IDs, exit codes and absence of sentinel secrets on stdout and stderr.
- [x] 2.4 Add examples to both READMEs and docs/operations.md. Verify help, UTC examples and the distinction between recorded publication and live delivery against CLI output.

## 3. Integrated verification

- [x] 3.1 Run npm run test:cli and npm run typecheck. Exercise status --local --json from an isolated npm package and verify a single parseable result.
- [x] 3.2 Extend the disposable live test with status assertions against known Shows and Episodes. Run npm run test:live per docs/verification.md and verify cleanup and scenario coverage before archive.
