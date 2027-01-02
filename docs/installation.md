# Install PodAerie on Cloudflare

[日本語](installation_ja.md)

This guide installs PodAerie from npm, deploys it to your Cloudflare account using a `workers.dev` URL (or an optional custom delivery domain), and configures your local CLI workspace. [Compare the two delivery options](delivery-domains.md) to decide when to switch. After setup, follow the [getting-started guide](getting-started.md) to publish a Show and Episode.

PodAerie (formerly Castloop) is under active development. The deployment and publishing flow has been exercised in an isolated Cloudflare account; see [verification](verification.md) for tested workflows and caveats. Try a test installation before relying on it for an existing podcast.

`podaerie setup` deploys three small programs called Workers from pre-bundled artifacts shipped inside the npm package. The management Worker accepts authenticated changes, the private copier transfers media, and the delivery Worker serves listeners. **Only share the delivery URL with listeners.**

## Before you begin

You need:

- A Cloudflare account with Workers, a registered `workers.dev` subdomain, R2 enabled, and permission to create Workers and R2 buckets. The account owner must enable any required billing or service terms. Usage beyond applicable free allowances may incur charges.
- [Node.js](https://nodejs.org/) `>=22.23.0` (Node 22 LTS or Node 24 LTS) with `npm`. No Git checkout, Bun, Wrangler, Python, or curl is required. Verify your active runtime before installing:
  ```sh
  node -v
  npm -v
  ```
- When you are ready to publish a Show: an MP3, M4A (AAC) or ADTS AAC file and a square RGB JPEG or PNG cover, 1400–3000 pixels per side, without transparency. Use material you are allowed to publish.

Keep credentials out of Git, command arguments, and shared terminals. Back up the administrator token and R2 credentials securely.

### Startup troubleshooting and when `cf` is needed

- **CLI fails to start or prints a syntax/module error**: `podaerie doctor` can only run after Node.js starts the CLI. Check `node -v` first and ensure a supported version (`>=22.23.0`) is first on `PATH`, then confirm `podaerie --version` runs cleanly. If `podaerie` is not found after `npm install -g @podaerie/cli`, check `npm prefix -g` and ensure its `bin` directory is on `PATH`.
- **When `cf` is needed**: `cf` (`npm install -g cf`) is required **only** for provisioning and redeploying Workers with `podaerie setup` (including `podaerie setup --update`) and `podaerie upgrade` (when applying Worker updates). Read-only `podaerie upgrade --check` and day-to-day commands (`doctor`, `status`, `show`, `episode`, `pull`, `push`, `check`, `import`, `recover`, `restore`, `cleanup`) never invoke `cf` and work on a second machine without `cf` installed.

## 1. Install `cf` and `@podaerie/cli`

Install the official Cloudflare CLI (`cf`) and PodAerie globally via npm:

```sh
npm install -g cf @podaerie/cli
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
- [`podaerie-editorial`](../skills/podaerie-editorial/SKILL.md) — Create, consult, and revise Show editorial guidance (`production/<show-id>/GUIDE.md`)
- [`podaerie-produce`](../skills/podaerie-produce/SKILL.md) — Manage Episode production drafts, BYO transcript reuse, and optional consented local transcription (`production/<show-id>/episodes/<episode-key>/`)

Update skills with `npx skills update` and the CLI with `npm install -g @podaerie/cli@latest`.

### Optional local transcription package (`@podaerie/transcribe`)

Core `@podaerie/cli` stays lightweight with no speech-recognition binaries or model weights. To enable CPU-only local transcription and speaker diarization (`podaerie-transcribe`), install `ffmpeg`, `tar` and `bzip2` on your system and then run:

```sh
npx @podaerie/transcribe --help
# Or install globally:
npm install -g @podaerie/transcribe
```

Models are downloaded only after explicit consent (interactive prompt or `--accept-download`) into `~/.cache/podaerie/transcribe/models/` (override with `PODAERIE_TRANSCRIBE_CACHE_DIR`), alongside `THIRD_PARTY_NOTICES.md`. See [`packages/transcribe/THIRD_PARTY_NOTICES.md`](../packages/transcribe/THIRD_PARTY_NOTICES.md) for license attribution (`sherpa-onnx` Apache-2.0, `SenseVoiceSmall 2024-07-17 int8` MIT / FunASR Model License v1.1, `pyannote-segmentation-3-0` MIT, `wespeaker_en_voxceleb_resnet34_LM` Apache-2.0 / CC BY 4.0, system `ffmpeg`).

If you version your workspace in Git, consider ignoring large local audio and working draft files under `production/<show-id>/episodes/<episode-key>/` (for example `production/*/episodes/*/*.mp3`, `*.m4a`, `*.wav`, or `production/`).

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

Move into your workspace and run the read-only environment check before creating a Show:

```sh
cd ~/podaerie-workspace
podaerie doctor
podaerie doctor --json
```

Example text output on a healthy workspace:

```text
PodAerie doctor — OK (5 passed)
Runtime: PodAerie CLI 0.7.2, Node.js v24.24.0 (requires >=22.23.0)
Profile: my-podcast (source: config)

[PASS] runtime: PodAerie CLI 0.7.2 on Node.js v24.24.0 (requires >=22.23.0).
[PASS] workspace_config: Workspace configuration is valid (profile: my-podcast).
[PASS] credentials: Required credentials are present for profile "my-podcast".
[PASS] management_api: Management API authenticated and compatible (protocol 4).
[PASS] r2_management_bucket: Management bucket listing (ListObjectsV2) succeeded (does not verify upload or write permission).

Note: cf is only required for deployment and Worker updates (podaerie setup), not day-to-day CLI operations.
Note: R2 bucket listing (ListObjectsV2) confirms read-only listing access only; it does not verify upload (PutObject), delete, or delivery-bucket permissions.
```

Example JSON output (`podaerie doctor --json`):

```json
{
  "version": 1,
  "command": "doctor",
  "data": {
    "runtime": {
      "cli_version": "0.7.2",
      "node_version": "v24.24.0",
      "required_node": ">=22.23.0",
      "supported": true
    },
    "workspace": {
      "initialized": true,
      "config_valid": true,
      "profile": "my-podcast",
      "profile_source": "config",
      "management_url_configured": true,
      "r2_configured": true
    },
    "credentials": {
      "file_status": "ok",
      "admin_token": { "present": true, "source": "profile" },
      "r2_access_key_id": { "present": true, "source": "profile" },
      "r2_secret_access_key": { "present": true, "source": "profile" }
    },
    "checks": [
      { "id": "runtime", "target": "runtime", "status": "pass", "summary": "PodAerie CLI 0.7.2 on Node.js v24.24.0 (requires >=22.23.0)." },
      { "id": "workspace_config", "target": ".podaerie/config.toml", "status": "pass", "summary": "Workspace configuration is valid (profile: my-podcast)." },
      { "id": "credentials", "target": "credentials", "status": "pass", "summary": "Required credentials are present for profile \"my-podcast\"." },
      { "id": "management_api", "target": "management_api", "status": "pass", "summary": "Management API authenticated and compatible (protocol 4)." },
      { "id": "r2_management_bucket", "target": "r2_management_bucket", "status": "pass", "summary": "Management bucket listing (ListObjectsV2) succeeded (does not verify upload or write permission)." }
    ],
    "notes": [
      "cf is only required for deployment and Worker updates (podaerie setup), not day-to-day CLI operations.",
      "R2 bucket listing (ListObjectsV2) confirms read-only listing access only; it does not verify upload (PutObject), delete, or delivery-bucket permissions."
    ]
  },
  "issues": [],
  "next_action": null,
  "exit_code": 0
}
```

### Exit codes, diagnostic limits, and safe remedies

| Exit code | Meaning |
| --- | --- |
| `0` | All required local, management API, and R2 listing checks passed. |
| `1` | One or more checks failed or were skipped due to missing prerequisites. Successful independent checks remain visible. |
| `2` | Invalid command invocation (for example an unknown option); exits before attempting remote checks. |

- **Diagnostic limits**: `podaerie doctor` is strictly read-only. It never creates or edits workspace files, never runs `cf`, never prints secrets or object keys, and probes R2 using a single `ListObjectsV2` (`MaxKeys=1`) request only—passing does **not** verify upload (`PutObject`), delete, or delivery-bucket permissions.
- **Common findings and safe next checks**:
  - `workspace_not_initialized`: change into the directory containing `.podaerie/config.toml`, or run `podaerie init` / `podaerie setup`.
  - `r2_credentials_missing` / `admin_token_missing`: run `podaerie auth list` to confirm the active profile (named profiles do not borrow keys from legacy or other profiles), check for empty `PODAERIE_*` env vars, and set missing values with `podaerie auth set <name>`.
  - `management_auth_failed` (HTTP 401): verify the active profile and update `admin_token` with `podaerie auth set admin_token`.
  - `management_capabilities_missing` (HTTP 404): verify `management_url`; brand-new `workers.dev` routes can briefly return `404` for 30–60 seconds while propagating.
  - `management_protocol_mismatch`: align CLI and Worker versions (`npm install -g @podaerie/cli@latest` and `podaerie upgrade` / `podaerie setup --update`).
  - `worker_version_outdated` / `worker_version_unknown` (non-fatal `warning`, exit `0`): run `podaerie upgrade --check` and then `podaerie upgrade` (or `podaerie setup --update`) on your deployment machine to deploy a matching Worker version (`PodAerie-Worker-Version`).
  - `cli_version_outdated` (non-fatal `warning`, exit `0`): update the local CLI with `npm install -g @podaerie/cli@latest`.
  - `r2_access_denied`: verify the R2 API token's bucket scope and read/list permission for `management_bucket`.

You can also confirm remote Show listing:

```sh
podaerie auth list --json
podaerie show list --json
```

On a new installation expect `"shows":[]`, `"issues":[]`, and `"exit_code":0`.

## Updating PodAerie and Workers

### Moving from the legacy package

If you installed the old package globally, switch once in this order because both packages provide the same commands.

```sh
npm uninstall -g podaerie
npm install -g @podaerie/cli
podaerie --version
```

Upgrading from v0.8.0 preserves your workspace and credentials and requires no Worker update. To roll back, run `npm uninstall -g @podaerie/cli` followed by `npm install -g podaerie@0.8.0`.

### Routine updates

Inspect local CLI, npm latest, deployed vs. bundled Worker versions, and optional local tools (`cf`, `podaerie-transcribe`) without modifying anything or requiring `cf`:

```sh
podaerie upgrade --check
podaerie upgrade --check --json
```

`podaerie upgrade --check` never executes `npm install` or `npx skills update` automatically; instead it prints the exact ordered commands to run. Pass `--skip-npm-check` when offline.

1. Update the CLI manually if a newer release is available:
   ```sh
   npm install -g @podaerie/cli@latest
   podaerie --version
   ```
2. Preview and apply the matching in-place Worker update (preserves R2 buckets, secrets, runtime variables, custom domains, and local `credentials.toml`, and records non-secret `deployed_version` and `deployed_at` in `.podaerie/installation.json`):
   ```sh
   podaerie upgrade --workspace ~/podaerie-workspace --dry-run
   podaerie upgrade --workspace ~/podaerie-workspace
   ```
   `podaerie upgrade` blocks if pending receipts or interrupted local recovery exist, if your local CLI is behind npm (pass `--skip-npm-check` to deploy the current local bundle intentionally), or if the deployed Worker is newer than your CLI. It exits `0` as a no-op when Workers already match (use `podaerie setup --update` for forced redeployments or custom-domain changes). Add `--yes --json` for non-interactive/JSON runs after reviewing `--dry-run`.
3. Optionally update AI agent skills (`npx skills update`) and `@podaerie/transcribe` (`npm install -g @podaerie/transcribe@latest`).

## Managing from another computer

Day-to-day CLI operations (`doctor`, `status`, `show`, `episode`, `pull`, `push`, `check`, `import`, etc.) do **not** require `cf`. On a second computer:

1. Install Node.js `>=22.23.0` (`node -v`) and run `npm install -g @podaerie/cli`.
2. Copy your non-secret workspace config (`.podaerie/config.toml`) into a workspace directory and configure the matching credentials in `~/.config/podaerie/credentials.toml` (or via `podaerie auth set` / `PODAERIE_*` environment variables; see [workspace and credentials](operations.md#workspace-and-credentials)).
3. Run `podaerie doctor` inside that workspace to verify configuration, credentials, management compatibility, and R2 listing access before creating or pulling any Show.
4. Run `podaerie pull` to download editable TOML metadata.

## Next steps

- Already have a podcast? [Import the existing feed](migration-and-restore.md#prepare-a-podcast-from-another-host) or use the [migration skill](../skills/podaerie-migrate/SKILL.md).
- Starting a new podcast? Continue with the [getting-started guide](getting-started.md) or use the [onboarding skill](../skills/podaerie-onboarding/SKILL.md).
- Need architecture, Worker binding, permission, or optional service reference (such as Email Routing notifications or outgoing feed redirects)? See [deployment and permissions](deployment.md).
- For updates, troubleshooting, recovery, and backups, see the [operations guide](operations.md).
