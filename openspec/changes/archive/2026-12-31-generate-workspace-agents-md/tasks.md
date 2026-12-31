# Tasks

## 1. Workspace guide and explicit init

- [x] 1.1 Review the design against current skills and record the outcome in docs/designs/reviews/ before implementation.
- [x] 1.2 Add the shared guide and exclusive writer. Test all four skill mappings, CLI examples, approval and credential guidance, existing files, symlinks and sanitized write warnings.
- [x] 1.3 Integrate explicit init in main.ts. Run npm run test:cli with cases for fresh init, preserved content, rejected repeat init, unchanged import behavior and clean structured output.
- [x] 1.4 Add copyable examples and customization instructions to both getting-started guides. Check the examples against the template and CLI help.

## 2. Setup integration

- [x] 2.1 Invoke the writer after successful create-mode setup. Run npm run test:setup covering a separate workspace, identical guide content, credential exclusion, existing instructions, dry runs, updates and warning-only failures.
- [x] 2.2 Update both READMEs to explain automatic creation and separate optional skill installation. Check links to the matching language guides.

## 3. End-to-end verification

- [x] 3.1 Extend scripts/smoke-pack.mjs to check installed CLI init outside the checkout. Run npm run typecheck, npm run stage:npm and node scripts/smoke-pack.mjs.
- [x] 3.2 Run npm run test:live per docs/verification.md and verify workspace creation and cleanup. Record the EGM drift report and retest any P0 or P1 fixes.
