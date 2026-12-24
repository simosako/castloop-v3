# Podcast migration (development branch)

Use protocol 3 builds from the same checkout. Pause edits and resolve pending operations before upgrading from v0.3.0. Preserve the Show namespace, R2 buckets and workspace. Deploy the private copier, delivery Worker and management Worker, then switch the CLI. The Show database upgrades from schema 2 to schema 3 on access. Keep schema 1 installations separate. Do not roll an old Worker back onto upgraded data.

Run `castloop show list` and `castloop check --show <show-id> --delivery` before resuming edits. Existing MP3 paths, GUIDs and editable TOML schema version 1 stay unchanged. Use [host migration](migration-and-restore.md) for an external podcast.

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
