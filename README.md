# Castloop

[日本語](README_ja.md)

**Host your podcast in your own Cloudflare account.** Castloop creates a public RSS feed that listeners can add to a podcast app. One administrator manages the podcast (a *Show*) and its individual *Episodes* from a terminal. You can publish now or schedule a release and turn off your computer.

Edit titles, descriptions and other details with the standalone command-line tool (CLI) or in local text files (TOML). Castloop saves accepted metadata in SQLite on a Cloudflare Durable Object for each Show. It keeps the original audio and images in private R2 storage and serves published copies separately. Start with a `workers.dev` address. A custom domain is optional. [Compare delivery options](docs/delivery-domains.md) before sharing your feed.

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

| What do you want to do? | Start here |
| --- | --- |
| Set up hosting | Run `bun run setup` via the [installation guide](docs/installation.md) once (or use the [setup skill](skills/castloop-setup/SKILL.md)). You’ll need a Cloudflare account and a terminal. Usage beyond free allowances may incur charges. |
| Start a new podcast | [Publish your first Show and Episode](docs/getting-started.md) (or use the [onboarding skill](skills/castloop-onboarding/SKILL.md)), then listen in your app. |
| Bring an existing podcast | [Import the RSS feed](docs/migration-and-restore.md#prepare-a-podcast-from-another-host) (or use the [migration skill](skills/castloop-migrate/SKILL.md)) to preserve Episode IDs. Keep the old host active until you verify the new feed. |
| Manage an existing installation | [Check publication, edit or withdraw an Episode](docs/operations.md) (or use the [operations skill](skills/castloop/SKILL.md)). |

[日本語のインストール手順](docs/installation_ja.md) · [最初の番組とエピソードを公開する](docs/getting-started_ja.md)

## Manage a release

From your workspace, [upload audio](docs/getting-started.md) for a draft. Replace each placeholder with your ID and remove the angle brackets. Choose a future time in the Episode’s time zone.

```sh
castloop show list
castloop episode list <show-id> --status scheduled --sort oldest
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

Check the UTC time in the preview. Remove `--dry-run` to save. For AI agent workflows see the lifecycle skills: [setup](skills/castloop-setup/SKILL.md), [onboarding](skills/castloop-onboarding/SKILL.md), [migration](skills/castloop-migrate/SKILL.md), and [day-2 operations](skills/castloop/SKILL.md).

## Documentation

- [Installation](docs/installation.md) — Cloudflare setup, deployment, and CLI configuration.
- [Getting started](docs/getting-started.md) — create and publish your first Show and Episode.
- [Deployment and permissions](docs/deployment.md) — configuration, credentials, and optional services.
- [Operations](docs/operations.md) — updates, withdrawals, troubleshooting, recovery, and backups.
- [Migration and restore](docs/migration-and-restore.md) — switch hosts, change the delivery domain or recover a Show.
- [Verification notes](docs/verification.md) — what has been tested and known limitations.
- [Designs](docs/designs/castloop-mvp.md) — original architecture and links to later specifications.

## Releases

[Release notes](docs/release-notes.md)

Download the standalone CLI for Linux x86-64, Windows x86-64, or macOS arm64 from [GitHub Releases](https://github.com/simosako/castloop-v3/releases/tag/v0.5.0). Verify the download against `SHA256SUMS`. The prebuilt CLI can manage an existing installation. Initial deployment also needs the matching Worker source. The project is under active development; review the documentation and verification notes before deploying.

## License

Castloop is licensed under the [MIT License](LICENSE).

## Development

Install [Bun](https://bun.sh/) and Node.js (tested with 24.24.0), then run the local checks.

```sh
bun install --frozen-lockfile
bun run build:cli
bun run test:domain
bun run test:cli
bun run test:workers
bun run typecheck
```

Pushing a `v*` tag builds release binaries for Linux x86-64, Windows x86-64, and macOS arm64 and publishes them with `SHA256SUMS`.
