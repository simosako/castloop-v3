# Castloop v0.5.0

**Breaking change — v0.5.0 requires a fresh installation.** Protocol 4 requires SQLite schema 4. Castloop cannot upgrade or restore older databases. Keep your existing deployment, credentials and workspace separate. Follow the [installation guide](installation.md) with a new Durable Object namespace, two new R2 buckets and a fresh workspace.

Use the v0.5.0 source tag for the management, delivery and copier Workers. Verify the standalone CLI against `SHA256SUMS` and check that `castloop --version` prints `0.5.0`.

See the [operational verification and release assessment](verification.md#v050-operational-verification-on-2026-12-27) for tested workflows, cache delays and remaining limits.

## What's new

- **Episode credits and artwork.** Set an Episode author with `episode update --author` or upload a cover with `episode upload-cover`. Each omitted value inherits its Show default. RSS includes explicit credits as `dc:creator` and custom images as `itunes:image`. See [examples](operations.md#episode-credits-and-images).
- **RSS import.** Castloop preserves individual credits and distinct covers. Episodes that share the Show image need no extra copy. Start older imports again in a new directory because inventory version 2 tracks Episode covers. See the [migration guide](migration-and-restore.md).
- **Import diagnostics.** Review individual errors and grouped warnings and notices before uploading. Use `--verbose` for individual messages or `--json` for structured issues and counts.

# Castloop v0.4.0

Castloop can now [move a podcast between hosts](migration-and-restore.md) and serve AAC audio alongside existing MP3 episodes.

## What's new

- **Import from RSS.** Run `castloop import <rss-url> --timezone <zone>` in a fresh directory. Review the generated TOML and media with `castloop check --local`. Existing Episode GUIDs are preserved. If the source changes during import, start again in a fresh directory.
- **Publish after verification.** Configure the workspace and run `castloop import upload` to register the archive privately. Retry in the same directory after an interruption. Use `castloop show publish <show-id>` only after verification succeeds. For more than 101 media copies including artwork, confirm a full rebuild and keep the CLI connected.
- **Serve original audio.** MP3, AAC in M4A and ADTS AAC are delivered without transcoding.
- **Move to another host.** Use `castloop show redirect` to forward the feed with HTTP 301 while keeping existing media available. The Show becomes read-only. Forwarding continues until you cancel it or retire the old URLs. Custom domains require [zone permissions](deployment.md#optional-outgoing-feed-redirects).

## Upgrade from v0.3.0

**Protocol 3 requires matching CLI and Worker versions.** Each Show upgrades from database schema 2 to schema 3 on first access. Do not roll an older Worker back onto upgraded data. Keep schema 1 installations separate.

1. Pause edits and resolve pending operations. Keep the existing Show namespace, R2 buckets and workspace.
2. Use the v0.4.0 source tag to [deploy](deployment.md) the private copier, delivery Worker and management Worker in that order.
3. Switch to the v0.4.0 CLI and verify that `castloop --version` prints `0.4.0`. For a prebuilt CLI, verify the download against the release's `SHA256SUMS`.
4. Run `castloop show list` and `castloop check --show <show-id> --delivery` for each Show before resuming edits.

Existing MP3 URLs, Episode GUIDs and editable TOML schema version 1 stay unchanged. For a new installation, follow the [installation guide](installation.md). See [migration verification](verification.md#podcast-migration) for tested workloads and limitations.

# Castloop v0.3.0

**Breaking change — v0.3.0 requires a fresh installation.** Install the matching protocol 2 CLI and Workers on new Cloudflare resources with a fresh workspace. Keep v0.2.0 deployments on their original CLI and Workers. There is no in-place upgrade or import from old JSON backups. The TOML field `schema_version = 1` still describes the editable file format.

## What's new

- Each Show keeps metadata and version history in SQLite. Pull regenerates TOML, so keep separately any comments you want to preserve. Audio and artwork stay in private R2.
- Ordinary publication rebuilds RSS from SQLite. If more than 101 media copies are needed, including the cover, check the accepted changes and run `castloop recover <show-id> --rebuild`. Plan for temporary downtime.
- Use `castloop restore` and `castloop restore-resume` for per-Show point-in-time recovery. A rewind can bring back withdrawn Episodes. Archive private media separately. Castloop cannot import a downloaded SQLite file.

On Cloudflare Free, a test Show grew from 999 to 1,000 Episodes. The feed contained all 1,000 distinct GUIDs, and the new MP3 matched its source. A separate rewind and rebuild restored all 1,000 entries after a withdrawal. The test used short synthetic audio files.

## Installation

Download the standalone CLI for Linux x86-64, Windows x86-64 or macOS arm64 and verify it against `SHA256SUMS`. Use the v0.3.0 source tag for the Workers.

Read the [installation guide](installation.md), [operations guide](operations.md) and [recovery procedure](migration-and-restore.md) before switching. See [verification](verification.md) for tested workloads.
