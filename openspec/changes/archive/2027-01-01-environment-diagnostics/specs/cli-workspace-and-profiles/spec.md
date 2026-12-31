# Spec Delta

## ADDED Requirements

### Requirement: Read-only workspace environment diagnosis

`podaerie doctor` SHALL report the running CLI and Node versions, workspace configuration readiness, effective profile and required credential presence, management connectivity, authentication and Worker protocol compatibility, and management bucket listing access. It SHALL require no Show, deployment CLI or write probes. It SHALL skip checks with missing prerequisites, explain why and continue independent checks within finite timeouts.

#### Scenario: Healthy second machine
- **WHEN** a configured administrator runs doctor without cf, with no Shows and an empty accessible management bucket
- **THEN** required checks pass, the report explains that cf is for deployment and updates, and the command exits 0 without claiming upload permission

#### Scenario: Missing workspace
- **WHEN** doctor runs outside an initialized workspace
- **THEN** it identifies missing configuration, skips dependent checks without remote requests, suggests checking the workspace directory and exits 1 without creating files

#### Scenario: Wrong profile
- **WHEN** the selected named profile lacks R2 credentials but another profile has them and management credentials are available
- **THEN** doctor identifies the missing fields without borrowing credentials, skips R2 and still checks management

#### Scenario: Independent remote failures
- **WHEN** the management API rejects a token, times out or returns an incompatible protocol
- **THEN** the report distinguishes authentication rejection, network failure and incompatibility, avoids inferring compatibility from a failed login and retains the independent R2 result

#### Scenario: Restricted bucket
- **WHEN** management succeeds and R2 denies listing
- **THEN** doctor preserves management success, identifies the R2 permission failure and suggests checking bucket scope without uploading, downloading or deleting objects

#### Scenario: Interrupted operation
- **WHEN** local ID recovery or a pending request exists
- **THEN** doctor remains usable without modifying workspace files, retrying mutations, changing credentials or deploying resources

### Requirement: Actionable and safe diagnostic output

Doctor SHALL provide equivalent text and version 1 JSON results with passed, failed or skipped checks. Each finding SHALL include a stable code, affected target, likely cause and safe next check. Diagnostics SHALL exclude credential values, object keys, raw exceptions, configuration contents and request or response bodies from both output streams.

#### Scenario: Machine-readable incomplete diagnosis
- **WHEN** any required check fails or cannot run and the user specifies `--json`
- **THEN** stdout contains one document with version, command, data, issues, next_action and exit_code matching process exit 1, including successful checks and reasons for skips

#### Scenario: Invalid invocation
- **WHEN** doctor receives an invalid option
- **THEN** it exits 2 before attempting remote checks

#### Scenario: Consistent guidance across inspection commands
- **WHEN** status or check encounters a recognized environment failure
- **THEN** it gives compatible troubleshooting guidance in text and JSON while retaining existing fields, codes and exit semantics

#### Scenario: Publication findings remain distinct
- **WHEN** status completes with an overdue Episode and no inspection failures
- **THEN** it retains exit 0 and directs the administrator to inspect the Show and delivery before taking action
