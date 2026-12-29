# cli-import-workflow Specification

## Purpose

Defines workspace-integrated and workspace-linked RSS import workflows (including accidental-push protection for in-progress imports) and automated old-vs-new RSS feed parity verification (`castloop import verify`).

## Requirements

### Requirement: RSS import within or linked to an existing configured workspace
The CLI SHALL allow `castloop import <rss-url>` to run directly inside an existing configured workspace without Show ID collisions, SHALL protect unuploaded imported Shows from accidental `castloop push`, and SHALL support `--workspace <path>` on `import` and `import upload` to link an offline import directory to an existing workspace's non-secret configuration.

#### Scenario: Running import directly inside a configured workspace avoids Show ID collisions and uploads cleanly
- **WHEN** the administrator runs `castloop import <rss-url> --timezone <zone>` inside an existing workspace that already has `.castloop/config.toml`, `.castloop/state.json`, and an existing Show
- **THEN** the CLI allocates a non-colliding Show ID, prepares the import locally, and allows `castloop import upload` to upload and record the imported Show's baseline in `.castloop/state.json` without reconfiguring installation settings

#### Scenario: Ordinary push refuses or skips an unuploaded imported Show
- **WHEN** a configured workspace contains an in-progress import in `.castloop/import/inventory.json` whose Show ID is not yet recorded in `.castloop/state.json`
- **THEN** running `castloop push --show <imported-show>` fails with exit code 2 directing the administrator to run `castloop import upload`, and running `castloop push` without `--show` skips the unuploaded imported Show rather than pushing it as an ordinary Show

#### Scenario: Linking an offline import directory via --workspace copies non-secret installation settings
- **WHEN** an offline import directory lacks `.castloop/config.toml` and the administrator runs `castloop import upload --workspace <configured-workspace>` (or `castloop import <rss-url> --timezone <zone> --workspace <configured-workspace>`)
- **THEN** the CLI copies the non-secret installation settings (`management_url`, `account_id`, `management_bucket`, `delivery_bucket`, optional `r2_endpoint`, `delivery_base`, `profile`) from `<configured-workspace>` without copying secrets and refuses to overwrite conflicting existing settings

### Requirement: Old-versus-new RSS feed parity verification
The CLI SHALL provide `castloop import verify [show]` to compare an old RSS feed (`.castloop/import/source.xml` or `--old`) against the new Castloop feed (authoritative `delivery_base` or `--new`), verifying counts, GUIDs/isPermaLink, `<pubDate>` instants, enclosure MIME/sizes, and sampled HTTP `206` Range probes in human and `--json` formats.

#### Scenario: Matching live Castloop feed passes parity and 206 Range verification
- **WHEN** the administrator runs `castloop import verify` (or `castloop import verify --json`) after publishing an imported Show whose live feed preserves all Episodes, GUIDs, dates, enclosure sizes/types, and supports HTTP `206` Range requests
- **THEN** the CLI checks episode counts, GUIDs, publication instants, enclosure lengths/types, and sampled `HEAD` + `Range: bytes=0-0` (`206`) responses, prints a passing summary, and exits with code 0

#### Scenario: Missing GUID, date drift, or failed 206 Range probe fails verification
- **WHEN** the new RSS feed is missing a GUID from the old feed, alters an Episode publication instant, disagrees on enclosure length/type, or returns a non-206 status for a Range probe
- **THEN** `castloop import verify` reports each specific mismatch in human and `--json` outputs and exits non-zero (exit code 2 for feed parity mismatches, exit code 1 for network/probe failures)
