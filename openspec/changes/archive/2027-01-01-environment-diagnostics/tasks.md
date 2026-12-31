# Tasks

## 1. Diagnostic model and local checks

- [x] 1.1 Review credential handling, endpoint selection and redaction with EGM before implementation. Record decisions in docs/designs/reviews/environment-diagnostics/ and resolve release blockers.
- [x] 1.2 Implement typed findings and local configuration checks using existing profile resolution. Test missing and malformed files, legacy credentials, environment precedence and isolated named profiles with sentinel values.
- [x] 1.3 Document local prerequisites and startup troubleshooting in both installation guides. Verify the Node check and clarify when cf is needed.

## 2. Remote checks and command output

- [x] 2.1 Implement bounded management capability checks. Test valid, rejected and expired tokens, forbidden requests, incompatible versions, malformed responses, redirects and timeouts without changing existing guard behavior.
- [x] 2.2 Add the management bucket listing probe. Assert bounded requests, empty bucket success, denied access, missing bucket, timeout and no object downloads or writes using mocked SDK calls.
- [x] 2.3 Wire doctor and --json through main.ts. Test partial results, skipped dependencies, no Shows, missing cf, interrupted local recovery, unchanged files, exits 0/1/2 and secret-free stdout and stderr.
- [x] 2.4 Document text and JSON examples, exit codes, permission limits and safe remedies in English and Japanese installation guides. Compare samples with CLI fixtures.

## 3. Consistent troubleshooting

- [x] 3.1 Share safe environment guidance with status and check. Regression-test their existing JSON fields, codes, exit semantics, partial failures and overdue release guidance.
- [x] 3.2 Update docs/operations.md and both READMEs with command selection examples. Verify links and examples against CLI help.

## 4. Integrated verification

- [x] 4.1 Run npm run test:cli and npm run typecheck. Extend the isolated package smoke test to verify doctor without cf and run npm run stage:npm followed by node scripts/smoke-pack.mjs.
- [x] 4.2 Exercise doctor in the disposable Cloudflare test before Show creation. Run npm run test:live per docs/verification.md and confirm management compatibility, R2 access and cleanup.
- [x] 4.3 Record an EGM drift report against the accepted scenarios, resolve P0/P1 findings and rerun affected tests before archive.
