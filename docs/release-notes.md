# SQLite metadata release notes

**Breaking change for existing installations.** Install the matching protocol 2 CLI and Workers on new Cloudflare resources with a fresh workspace. Leave schema 1 on its previous deployment with its original CLI. There is no in-place upgrade or import from old JSON backups. The TOML field `schema_version = 1` still describes the editable file format.

- Each Show keeps metadata and version history in SQLite. Pull regenerates TOML, so keep separately any comments you want to preserve. Audio and artwork stay in private R2.
- Ordinary publication rebuilds RSS from SQLite. If more than 101 media copies are needed, including the cover, check the accepted changes and explicitly run a full rebuild. Plan for temporary downtime.
- Recent database changes can be rewound per Show. A rewind can bring back withdrawn Episodes. Archive private media separately. Castloop cannot import a downloaded SQLite file.

Read the [installation guide](installation.md), [operations guide](operations.md) and [recovery procedure](migration-and-restore.md) before switching. See [verification](verification.md) for tested workloads.
