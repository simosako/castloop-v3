# Install PodAerie on Cloudflare

[日本語](installation_ja.md)

This guide installs PodAerie from npm, deploys it to your Cloudflare account using a `workers.dev` URL (or an optional custom delivery domain), and configures your local CLI workspace. [Compare the two delivery options](delivery-domains.md) to decide when to switch. After setup, follow the [getting-started guide](getting-started.md) to publish a Show and Episode.

PodAerie (formerly Castloop) is under active development. The deployment and publishing flow has been exercised in an isolated Cloudflare account; see [verification](verification.md) for tested workflows and caveats. Try a test installation before relying on it for an existing podcast.

`podaerie setup` deploys three small programs called Workers from pre-bundled artifacts shipped inside the npm package. The management Worker accepts authenticated changes, the private copier transfers media, and the delivery Worker serves listeners. **Only share the delivery URL with listeners.**

## Before you begin

You need:

- A Cloudflare account with Workers, a registered `workers.dev` subdomain, R2 enabled, and permission to create Workers and R2 buckets. The account owner must enable any required billing or service terms. Usage beyond applicable free allowances may incur charges.
- [Node.js](https://nodejs.org/) `>=22.23.0` (Node 22 LTS or Node 24 LTS) with `npm`. No Git checkout, Bun, Wrangler, Python, or curl is required.
- When you are ready to publish a Show: an MP3, M4A (AAC) or ADTS AAC file and a square RGB JPEG or PNG cover, 1400–3000 pixels per side, without transparency. Use material you are allowed to publish.

Keep credentials out of Git, command arguments, and shared terminals. Back up the administrator token and R2 credentials securely.

## 1. Install `cf` and `podaerie`

Install the official Cloudflare CLI (`cf`) and PodAerie globally via npm:

```sh
npm install -g cf podaerie
podaerie --version
```

`podae` is installed as a shorthand alias for `podaerie` (for example, `podae show list` is equivalent to `podaerie show list`).

Authenticate with Cloudflare in your terminal:

```sh
cf auth login
```

Alternatively, export `CLOUDFLARE_API_TOKEN` (see [required Cloudflare permissions](deployment.md#cloudflare-api-tokens)).

## AI agent skills

From your project directory, install skills for Claude Code, Codex, Gemini CLI, Cursor, or another compatible agent without cloning PodAerie.

```sh
npx skills add simosako/podaerie
```

Append `-g` to install across projects or `--skill podaerie-setup` to install only the setup skill.

- [`podaerie-setup`](../skills/podaerie-setup/SKILL.md) — Deploy or update Workers
- [`podaerie-onboarding`](../skills/podaerie-onboarding/SKILL.md) — Create a Show and publish its first Episode
- [`podaerie-migrate`](../skills/podaerie-migrate/SKILL.md) — Import an RSS feed and transfer hosting
- [`podaerie`](../skills/podaerie/SKILL.md) — Manage Episodes, schedules, and recovery

Update skills with `npx skills update` and the CLI with `npm install -g podaerie@latest`.

## 2. Preview and run `podaerie setup`

`podaerie setup` provisions private R2 buckets (`r2.dev` verified disabled + 7-day incomplete-multipart lifecycle rule), creates least-privilege R2 S3 credentials, deploys the three Workers in dependency order (`placeholder -> copier -> management -> delivery`), verifies `401`/`200` authentication, and initializes your local CLI workspace and credential profile in one command.

Preview the plan without making changes:

```sh
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace --dry-run
```

If your Cloudflare login can access multiple accounts, also pass `--account-id <32-char-id>`. Once the plan looks right, run setup:

```sh
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace
```

- **Custom delivery domain (optional)**: add `--custom-domain <host>` (plus optional `--zone-id <id>`) during initial setup or later with `--update` to check DNS collisions (`DNS:Read`), attach the R2 Custom Domain (min TLS 1.2), manage a single PodAerie-owned Cache Rule (`podaerie_cache_<prefix>`), provision a zone-scoped `ZONE_PURGE_TOKEN` on the management Worker only, and deploy both public Workers. See [required Cloudflare permissions](deployment.md#cloudflare-api-tokens) and [delivery domains](delivery-domains.md):
  ```sh
  podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com --dry-run
  podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com
  ```
  Shows remain on `workers.dev` until you publish at least one Episode and run `podaerie delivery migrate --to https://podcasts.example.com` followed by `podaerie check --delivery`.
- **Manual R2 key fallback**: if your Cloudflare token does not include Account API Tokens permissions (or you prefer creating R2 S3 tokens in the dashboard), pass `--manual-r2-keys` (setup also falls back automatically on token-creation permission errors for `workers.dev`-only setup) and supply the keys via environment variables (`PODAERIE_CLI_R2_*`, `PODAERIE_WORKER_R2_*`) or the no-echo terminal prompt.
- **Credential safety**: setup saves `admin_token` and the CLI R2 key to `~/.config/podaerie/credentials.toml` (or `$XDG_CONFIG_HOME/podaerie/credentials.toml`) under `[profiles.<prefix>]` with mode `0600` and refuses to silently overwrite credentials for the same profile unless you confirm or pass `--force`.

## 3. Verify the connection

Move into your workspace and check connectivity:

```sh
cd ~/podaerie-workspace
podaerie auth list --json
podaerie show list --json
```

On a new installation expect `"shows":[]`, `"issues":[]`, and `"exit_code":0`. Brand-new `workers.dev` routes can briefly return HTTP `404` for up to ~30–60 seconds while Cloudflare propagates the initial Worker deployment; if an immediate `podaerie show list` or `podaerie check --delivery` returns `404`, wait briefly and retry.

## Updating PodAerie and Workers

To update the CLI across all operating systems:

```sh
npm install -g podaerie@latest
podaerie --version
```

To redeploy the matching pre-bundled Workers in place without touching R2 buckets or rotating credentials:

```sh
podaerie setup --update --workspace ~/podaerie-workspace --dry-run
podaerie setup --update --workspace ~/podaerie-workspace
```

## Managing from another computer

Day-to-day CLI operations (`show`, `episode`, `pull`, `push`, `check`, `import`, etc.) do **not** require `cf`. On a second computer:

1. Install Node.js `>=22.23.0` and run `npm install -g podaerie`.
2. Copy your non-secret workspace config (`.podaerie/config.toml`) into a workspace directory and configure the matching credentials in `~/.config/podaerie/credentials.toml` (or via `podaerie auth set` / `PODAERIE_*` environment variables; see [workspace and credentials](operations.md#workspace-and-credentials)).
3. Run `podaerie pull` inside that workspace to download editable TOML metadata.

## Next steps

- Already have a podcast? [Import the existing feed](migration-and-restore.md#prepare-a-podcast-from-another-host) or use the [migration skill](../skills/podaerie-migrate/SKILL.md).
- Starting a new podcast? Continue with the [getting-started guide](getting-started.md) or use the [onboarding skill](../skills/podaerie-onboarding/SKILL.md).
- Need architecture, Worker binding, permission, or optional service reference (such as Email Routing notifications or outgoing feed redirects)? See [deployment and permissions](deployment.md).
- For updates, troubleshooting, recovery, and backups, see the [operations guide](operations.md).
