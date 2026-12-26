# Castloop

[日本語](README_ja.md)

**Serverless podcast hosting on Cloudflare.** Castloop lets independent podcasters host a public podcast in their own Cloudflare account and publish it to podcast apps with RSS and audio delivery.

You manage Shows and Episodes from a standalone command-line tool. Edit metadata in TOML or with CLI commands. Each Show stores its metadata in SQLite on a Cloudflare Durable Object. Private R2 storage holds the original media. Castloop publishes the feed, cover art and audio through Cloudflare. Start with a `workers.dev` URL; a custom domain is optional.

**v0.5.0 requires a fresh installation.** Keep older deployments separate and use the v0.5.0 CLI and Workers together. See the [release notes](docs/release-notes.md) before deploying.

## What Castloop provides

- A self-hosted setup deployed to your Cloudflare account.
- A standalone CLI for managing Show and Episode metadata and audio.
- Optional Episode credits and cover images that default to the Show settings.
- MP3, AAC in M4A and ADTS AAC delivery without transcoding.
- [Import an existing podcast or forward your feed to another host](docs/migration-and-restore.md).
- Automatic RSS feed generation and scheduled Episode publication.
- Private R2 source storage, separate from public delivery.
- No Castloop-hosted account or application server.

Castloop is an early-stage project. It has been exercised in a Cloudflare Free-plan test account, including listening to a published feed in a podcast app. Some deployment, permissions, and recovery paths still need broader verification. See [verification notes](docs/verification.md) before relying on it for an existing show.

## Get started

1. Follow the [installation guide](docs/installation.md) to build the CLI and deploy Castloop to Cloudflare. The initial setup uses `workers.dev` and does not require a custom domain.
2. After installation, follow the [first Show and Episode guide](docs/getting-started.md) to create a Show, upload its cover, publish an Episode, and add the feed to a podcast app.

The Japanese versions are available: [インストール手順](docs/installation_ja.md) and [ShowとEpisodeを公開する](docs/getting-started_ja.md).

## Manage a release

After [uploading audio](docs/getting-started.md), substitute your IDs and a future release time.

```sh
castloop show list
castloop episode list <show-id> --status scheduled --sort oldest
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

Remove `--dry-run` to save. For automation see the [agent guide](skills/castloop/SKILL.md).

## Documentation

- [Installation](docs/installation.md) — Cloudflare setup, deployment, and CLI configuration.
- [Getting started](docs/getting-started.md) — create and publish your first Show and Episode.
- [Deployment and permissions](docs/deployment.md) — configuration, credentials, and optional services.
- [Operations](docs/operations.md) — updates, withdrawals, troubleshooting, recovery, and backups.
- [Custom-domain migration and restore](docs/migration-and-restore.md).
- [Verification notes](docs/verification.md) — what has been tested and known limitations.
- [MVP design](docs/designs/castloop-mvp.md) — architecture and product decisions.

## Releases

Download the standalone CLI for Linux x86-64, Windows x86-64, or macOS arm64 from [GitHub Releases](https://github.com/simosako/castloop-v3/releases). The project is under active development; review the documentation and verification notes before deploying.

## License

Castloop is licensed under the [MIT License](LICENSE).

## Development

Install [Bun](https://bun.sh/) and run:

```sh
bun install --frozen-lockfile
bun run build:cli
bun run test:domain
bun run test:cli
bun run test:workers
bun run typecheck
```

Pushing a `v*` tag builds release binaries for Linux x86-64, Windows x86-64, and macOS arm64 and publishes them with `SHA256SUMS`.
