# cli-workspace-and-profiles Specification Delta

## ADDED Requirements

### Requirement: CLI and Worker version drift warning in doctor
During its existing `GET /v1/capabilities` check (without extra network calls or npm registry lookups), `podaerie doctor` SHALL read the `PodAerie-Worker-Version` response header and include `worker_version` in `management_api` check details. When protocol compatibility holds but the Worker version differs from the running CLI or is absent, `doctor` SHALL emit a `warning` issue with actionable upgrade guidance while preserving exit code `0`.

#### Scenario: Older or pre-header Worker emits warning and preserves exit 0
- **WHEN** `podaerie doctor` (or `--json`) connects to a protocol-compatible management Worker whose `PodAerie-Worker-Version` is older than the running CLI or absent
- **THEN** the `management_api` check remains `pass` with `worker_version` recorded (or `null` when absent), an issue with `severity: "warning"` and code `worker_version_outdated` or `worker_version_unknown` advises running `podaerie upgrade` (or `podaerie setup --update`), and `doctor` exits 0 when no error issues exist

#### Scenario: Newer Worker advises updating the local CLI
- **WHEN** `podaerie doctor` connects to a protocol-compatible management Worker whose `PodAerie-Worker-Version` is newer than the running CLI
- **THEN** `doctor` emits a `warning` issue (`cli_version_outdated`) advising `npm install -g @podaerie/cli@latest` and exits 0 when no error issues exist

#### Scenario: Matching CLI and Worker versions produce no version warning
- **WHEN** `podaerie doctor` connects to a management Worker whose `PodAerie-Worker-Version` matches the running CLI version
- **THEN** `management_api` reports `worker_version` matching the CLI version and emits no version-drift warning
