# installation-setup Specification Delta

## ADDED Requirements

### Requirement: Backward-compatible Worker version header and deployment metadata
Prebuilt Worker bundles SHALL embed the PodAerie release version at build time, and the management Worker's `GET /v1/capabilities` response SHALL emit that version in the `PodAerie-Worker-Version` HTTP header while keeping the JSON response body (`{ "protocol_version": 4 }`) unchanged. Successful `podaerie setup` create and `--update` runs SHALL also record non-secret `deployed_version` and ISO 8601 UTC `deployed_at` fields in `.podaerie/installation.json`.

#### Scenario: Capabilities response exposes Worker version without breaking strict v4 clients
- **WHEN** an authenticated client sends `GET /v1/capabilities` to a management Worker built from this release
- **THEN** the response returns HTTP 200 with JSON body `{"protocol_version":4}` (accepted by existing strict v4 parsers), `Cache-Control: no-store`, and header `PodAerie-Worker-Version: <version>`

#### Scenario: Setup create and update record deployed version in installation manifest
- **WHEN** `podaerie setup` succeeds in create or `--update` mode
- **THEN** `.podaerie/installation.json` records `deployed_version` matching the bundled Worker manifest version and `deployed_at` as an ISO 8601 UTC timestamp without writing any secret values, while older manifests without those optional fields remain readable
