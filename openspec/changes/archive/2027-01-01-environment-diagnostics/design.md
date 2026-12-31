# Design

## Context

Phase 1 introduced the versioned status report and local inspection during interrupted ID changes. The management Worker authenticates GET /v1/capabilities before returning its protocol version. Existing managementRequest maps some missing or malformed capability responses to unsupported_worker. The S3 client in r2.ts supports management bucket listing.

## Goals / Non-Goals

**Goals**

Provide a bounded read-only diagnostic path before the first Show exists. Give consistent evidence and safe remedies in doctor, status and check.

**Non-Goals**

Automatic fixes, deployment preflight, credential rotation, write tests, media inspection, targeted delivery and a rewrite of unrelated commands are outside this change.

## Decisions

- Register doctor in main.ts alongside status and allow it through the interrupted-ID guard. Use config.ts resolution and profile isolation including established environment precedence. Report field presence only. Missing or malformed configuration becomes a finding. Never initialize a workspace or invoke cf.
- Build an ordered list of check results. Validate each prerequisite before issuing requests. Probe management and R2 independently with per-service abort deadlines and bounded retries. Avoid full Show discovery or media downloads.
- Reuse the authenticated capabilities GET, origin validation, redirect rejection and bounded parsing in api.ts. Preserve HTTP status before interpreting payloads. Separate 401, 403, timeout, service errors and confirmed protocol mismatch. Missing or malformed capabilities warrant checking the URL and Worker version without claiming a specific installed version. Keep existing guard behavior for other callers.
- Use one ListObjectsV2 request with MaxKeys 1 through the existing configured management bucket client. Ignore returned keys. Report only listing capability. Classify missing bucket, denied access and connectivity from trustworthy signals, with a generic fallback for ambiguous failures.
- Use a small shared mapping from trusted failure categories to code, target, likely cause and next action. Build text and JSON from allowlisted data following status.ts. Keep existing status and check exit codes and JSON shapes, adding guidance to existing messages where possible. Do not invoke doctor automatically. Preserve overdue guidance independently of environment issues.

## Risks / Trade-offs

- Authentication and SDK errors may contain secrets or user data. Use fixed messages and test both streams with sentinel strings. Include an EGM review and drift report for credential handling.
- List permission cannot establish upload capability. Name the exact operation in reports and docs. A failed prerequisite marks dependent checks skipped, with the root cause first.
- A CLI that cannot start cannot diagnose its own runtime. Document startup prerequisites and how to check Node separately in both installation guides.
