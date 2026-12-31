# Spec Delta

## ADDED Requirements

### Requirement: Workspace publication summary

`podaerie status` SHALL summarize all locally known and remotely discovered Shows once each. `--show <id>` SHALL restrict results and remote queries to that Show. Status SHALL distinguish recorded publication from live delivery.

#### Scenario: Multiple Shows and scheduled releases
- **WHEN** a workspace includes multiple Shows with past and future scheduled Episodes across pages
- **THEN** each Show reports counts by recorded Episode status, overdue and failed Episode IDs, and its earliest upcoming release with ID and time zone, or no upcoming release
- **AND** stopped publication, restore holds and incomplete withdrawal are visible independently of Episode counts

#### Scenario: Selected Show
- **WHEN** the administrator specifies a valid Show ID
- **THEN** only that Show and its associated changes and receipts are reported, without querying unrelated Shows

#### Scenario: Empty workspace
- **WHEN** discovery succeeds with no Shows and there are no local Shows
- **THEN** the report explicitly indicates an empty workspace and exits successfully

### Requirement: Offline changes and interrupted operations

Status SHALL be read-only and SHALL report local metadata changes and pending operations separately from remote data. With `--local` it SHALL skip credentials and network access.

#### Scenario: Offline inspection after interruption
- **WHEN** an initialized workspace has new and modified TOML files, a pending receipt and interrupted local ID recovery
- **THEN** `status --local` shows the changed relative paths, available operation and Show IDs, and separate local recovery guidance with remote inspection marked skipped
- **AND** it leaves files untouched, makes no requests and does not infer acceptance or rejection from receipt presence

#### Scenario: Unreadable receipt
- **WHEN** a pending record cannot be parsed safely
- **THEN** status reports an incomplete inspection and retains other valid entries without exposing receipt contents

### Requirement: Reliable status reporting

Status SHALL provide equivalent text and version 1 JSON reports with sanitized issues and actionable next checks. It SHALL exclude credentials, raw request bodies and private metadata contents.

#### Scenario: Remote failure
- **WHEN** credentials are missing, discovery fails or one Show cannot be read
- **THEN** available local and successful remote results remain visible, unavailable counts are unknown and the command exits 1
- **AND** `--json` produces one JSON document with version, data, issues and matching exit_code

#### Scenario: Findings versus command failures
- **WHEN** all requested sources were inspected successfully but overdue releases or pending receipts exist
- **THEN** status reports these findings and exits 0

#### Scenario: Invalid selector
- **WHEN** the Show ID is malformed
- **THEN** status exits 2 without querying any Show
