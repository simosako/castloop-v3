# Install Castloop on Cloudflare

[日本語](installation_ja.md)

This guide deploys Castloop to your Cloudflare account using a `workers.dev` URL and configures the CLI workspace. A custom domain is optional. [Compare the two delivery options](delivery-domains.md) to decide when to switch. After setup, follow the [getting-started guide](getting-started.md) to publish a Show and Episode.

Castloop is under development. The guide's deployment and publishing flow has been exercised in an isolated Cloudflare account, with the credential and authentication differences noted in [verification](verification.md). Try a test installation before relying on it for an existing podcast.

You’ll set up three small programs called Workers. The management Worker accepts authenticated changes, the private copier transfers media, and the delivery Worker serves listeners. **Only share the delivery URL with listeners.** Save both public Worker addresses and the names of the two storage buckets.

## Before you begin

You need:

- A Cloudflare account with Workers, a registered `workers.dev` subdomain, R2 enabled, and permission to create Workers and R2 buckets. The account owner must enable any required billing or service terms. Usage beyond applicable free allowances may incur charges.
- [Bun](https://bun.sh/), Node.js (tested with 24.24.0), Git, Python 3, curl and a POSIX-like shell. These examples use Bash. Native Windows installation has not yet been verified.
- An MP3, M4A (AAC) or ADTS AAC file and a square RGB JPEG or PNG cover, 1400–3000 pixels per side, without transparency. Use material you are allowed to publish.
- Two R2 S3 API credentials: a CLI credential with object read/write access to the management bucket, and a separate copier credential that can read the management bucket and write the delivery bucket. Create these after creating the buckets. See [credential scopes](deployment.md#credential-and-permission-inventory); proposed narrower grants have not yet been fully verified.

Keep credentials out of Git, command arguments and shared terminals. The examples use a protected, Git-ignored `.local-test/install` directory for configuration and secrets. Back up the administrator token and R2 credentials securely.

## Quick setup (recommended)

Use the automated setup script to provision R2 buckets (with `r2.dev` verified disabled and the 7-day incomplete-multipart lifecycle rule configured), create least-privilege R2 S3 credentials, deploy the three Workers in dependency order, verify `401`/`200` authentication, and initialize your local CLI workspace in one command.

```sh
git clone --branch v0.5.0 https://github.com/simosako/castloop-v3.git
cd castloop-v3
bun install --frozen-lockfile
bun run build:cli
bunx cf auth login   # or export CLOUDFLARE_API_TOKEN
```

Preview the plan without making changes:

```sh
bun run setup --prefix my-podcast --workspace ~/castloop-workspace --dry-run
```

If your Cloudflare login can access multiple accounts, also pass `--account-id <32-char-id>`. Once the plan looks right, run setup:

```sh
bun run setup --prefix my-podcast --workspace ~/castloop-workspace
```

- **Custom delivery domain (optional)**: add `--custom-domain <host>` (plus optional `--zone-id <id>`) during initial setup or later with `--update` to check DNS collisions (`DNS:Read`), attach the R2 Custom Domain (min TLS 1.2), manage a single Castloop-owned Cache Rule (`castloop_cache_<prefix>`), provision a zone-scoped `ZONE_PURGE_TOKEN` on the management Worker only, and deploy both public Workers. See [required Cloudflare permissions](deployment.md#cloudflare-api-tokens) and [delivery domains](delivery-domains.md):
  ```sh
  bun run setup --update --workspace ~/castloop-workspace --custom-domain podcasts.example.com --dry-run
  bun run setup --update --workspace ~/castloop-workspace --custom-domain podcasts.example.com
  ```
  Shows remain on `workers.dev` until you publish at least one Episode and run `castloop delivery migrate --to https://podcasts.example.com` followed by `castloop check --delivery`.
- **Manual R2 key fallback**: if your Cloudflare token does not include Account API Tokens permissions (or you prefer creating R2 S3 tokens in the dashboard), pass `--manual-r2-keys` (setup also falls back automatically on token-creation permission errors for `workers.dev`-only setup) and supply the keys via environment variables or the no-echo terminal prompt.
- **Credential safety**: setup saves `admin_token` and the CLI R2 key to `~/.config/castloop/credentials.toml` under `[profiles.<prefix>]` (mode `0600`) and refuses to silently overwrite credentials for the same profile unless you confirm or pass `--force`.
- **Redeploying Workers later**: after pulling updates, preview and apply an in-place Worker update without touching R2 buckets or rotating credentials:
  ```sh
  bun run setup --update --workspace ~/castloop-workspace --dry-run
  bun run setup --update --workspace ~/castloop-workspace
  ```

When setup finishes, it prints your management URL, delivery base URL, and listener feed URL pattern (`<delivery-base>/<show-id>/feed.xml`). Brand-new `workers.dev` routes can briefly return HTTP `404` for up to ~30–60 seconds while Cloudflare propagates the initial Worker deployment; if an immediate `castloop show list` or `castloop check --delivery` returns `404`, wait briefly and retry. Continue with the [getting-started guide](getting-started.md) or use the [onboarding skill](../skills/castloop-onboarding/SKILL.md) / [migration skill](../skills/castloop-migrate/SKILL.md).

If you prefer provisioning every resource by hand with Wrangler, follow the manual steps below and see [deployment and permissions](deployment.md).

## Manual installation with Wrangler

### 1. Get the source and select names

Use the same v0.5.0 tag for the CLI and all three Workers. Use one Bash session for steps 1–5. Start in the folder where you want to keep the source. Stop if a command fails. Check that the CLI prints `0.5.0`.

```sh
git clone --branch v0.5.0 https://github.com/simosako/castloop-v3.git
cd castloop-v3
bun install --frozen-lockfile
bun run build:cli
./dist/castloop --version  # 0.5.0
export CASTLOOP_REPO="$PWD"
```

Wrangler is the deployment tool installed by Bun. Sign in and check the account ID against the account where you enabled R2.

```sh
bunx wrangler login
bunx wrangler whoami
```

Alternatively, set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` on your computer. See the [Cloudflare API token permissions](deployment.md#cloudflare-api-tokens). The same token can manage outgoing feed redirects. Custom-domain delivery requires a separate `ZONE_PURGE_TOKEN` secret on the management Worker. Skip the zone grants and purge secret for workers.dev-only hosting. Castloop authentication and R2 S3 credentials are separate.

Choose **new names** for this installation. Worker names must be distinct in your account; bucket names must follow R2 naming rules. Do not use names of existing Workers or buckets: deploying could replace an existing Worker. Replace the examples, including the account ID and workers.dev subdomain, and run these commands in the same shell:

```sh
export CLOUDFLARE_ACCOUNT_ID="your-32-character-account-id"
export CASTLOOP_MANAGEMENT_WORKER="my-castloop-management"
export CASTLOOP_DELIVERY_WORKER="my-castloop-delivery"
export CASTLOOP_COPIER_WORKER="my-castloop-copier"
export CASTLOOP_MANAGEMENT_BUCKET="my-castloop-management"
export CASTLOOP_DELIVERY_BUCKET="my-castloop-delivery"
export CASTLOOP_WORKERS_SUBDOMAIN="your-workers-subdomain"
```

For `my-castloop-delivery.alex.workers.dev`, the subdomain setting is just `alex`. The URLs will be `https://<worker-name>.<workers-subdomain>.workers.dev`. Keep the delivery URL stable while the podcast is in use.

### 2. Create private R2 buckets and credentials

```sh
bunx wrangler r2 bucket create "$CASTLOOP_MANAGEMENT_BUCKET"
bunx wrangler r2 bucket create "$CASTLOOP_DELIVERY_BUCKET"
```

Leave public `r2.dev` access disabled for both buckets. The management bucket holds private source files. Only material intended for publication is copied to the delivery bucket; its contents are served publicly by the delivery Worker.

Check the management bucket's [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/):

```sh
bunx wrangler r2 bucket lifecycle list "$CASTLOOP_MANAGEMENT_BUCKET"
```

If there is not already an enabled rule covering all prefixes that aborts incomplete multipart uploads after seven days or less, add one:

```sh
bunx wrangler r2 bucket lifecycle add "$CASTLOOP_MANAGEMENT_BUCKET" castloop-abort-incomplete --abort-multipart-days 7
```

Confirm the prompt to apply the rule to all prefixes. Newly created buckets may already have a seven-day default rule; in that case no additional rule is needed.

Do not add an expiration rule for completed objects: accepted podcast sources must be retained. Create the two R2 S3 API credentials described in [credential scopes](deployment.md#credential-and-permission-inventory) in the Cloudflare dashboard. Save each access key ID and secret access key securely. These credentials are different from the API token used by Wrangler.

Label the key pairs **CLI** and **copier**. Step 4 asks for the copier pair. Step 5 asks for the CLI pair. If the dashboard only offers one permission for both copier buckets, review the [broader access this grants](deployment.md#credential-and-permission-inventory) before choosing it.

### 3. Prepare Worker configurations

The management and delivery Workers refer to each other. Initial deployment creates two temporary Workers that return 404, then replaces them with the application after the copier exists. The following creates configuration files under `.local-test/install`, without changing the checked-in templates:

```sh
mkdir -p .local-test/install
chmod 700 .local-test/install
python3 - <<'PY'
import json
import os
from pathlib import Path

root = Path.cwd()
out = root / '.local-test/install'
env = os.environ
names = {kind: env['CASTLOOP_' + kind.upper() + '_WORKER']
         for kind in ('management', 'delivery', 'copier')}
mgmt = env['CASTLOOP_MANAGEMENT_BUCKET']
delivery = env['CASTLOOP_DELIVERY_BUCKET']
account = env['CLOUDFLARE_ACCOUNT_ID']
origin = f"https://{names['delivery']}.{env['CASTLOOP_WORKERS_SUBDOMAIN']}.workers.dev"

placeholder = out / 'placeholder.mjs'
placeholder.write_text("export default { fetch() { return new Response('Not found', { status: 404 }); } };\n")
for kind in ('management', 'delivery'):
    config = {'name': names[kind], 'main': str(placeholder),
              'compatibility_date': '2026-11-04', 'workers_dev': False, 'preview_urls': False}
    (out / f'{kind}-placeholder.json').write_text(json.dumps(config, indent=2))

sources = {'management': 'packages/worker/wrangler.jsonc',
           'copier': 'packages/worker/wrangler.copier.jsonc',
           'delivery': 'packages/delivery/wrangler.jsonc'}
for kind, source in sources.items():
    source_path = root / source
    config = json.loads(source_path.read_text())
    config.pop('$schema', None)
    config['name'] = names[kind]
    config['main'] = str((source_path.parent / config['main']).resolve())
    config['workers_dev'] = kind != 'copier'
    config['preview_urls'] = False
    for service in config.get('services', []):
        service['service'] = names[{'castloop-management': 'management',
                                    'castloop-delivery': 'delivery',
                                    'castloop-copier': 'copier'}[service['service']]]
    for binding in config.get('r2_buckets', []):
        binding['bucket_name'] = {'castloop-management': mgmt,
                                  'castloop-delivery': delivery}[binding['bucket_name']]
    if kind in ('management', 'copier'):
        config['vars'].update(R2_ACCOUNT_ID=account, R2_MANAGEMENT_BUCKET=mgmt,
                              R2_DELIVERY_BUCKET=delivery)
    if kind == 'management':
        config['vars']['DELIVERY_BASE'] = origin
    (out / f'{kind}.json').write_text(json.dumps(config, indent=2))
print('Prepared configurations for:', ', '.join(names.values()))
print('Delivery origin:', origin)
PY
```

Review the printed names, origin and generated files before deploying. Entry-point paths are absolute, so regenerate the configurations if you move the checkout. The initial configuration leaves email notifications and custom-domain delivery unconfigured; see [deployment](deployment.md) to configure them later.

### 4. Prepare Worker secrets and deploy

This command generates a random Castloop administrator token and prompts for the **copier** R2 access key and secret. It creates protected JSON files for Wrangler without displaying the secrets. It refuses to overwrite existing files:

```sh
python3 - <<'PY'
import getpass
import json
import os
import secrets
from pathlib import Path

out = Path('.local-test/install')
key = getpass.getpass('Copier R2 access key ID: ')
secret = getpass.getpass('Copier R2 secret access key: ')
if not key or not secret:
    raise SystemExit('Both copier credentials are required')
files = {
    'management-secrets.json': {'ADMIN_TOKEN': secrets.token_urlsafe(48)},
    'copier-secrets.json': {'CASTLOOP_WORKER_R2_ACCESS_KEY_ID': key,
                            'CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY': secret},
}
if any((out / name).exists() for name in files):
    raise SystemExit('Secret file exists; preserve it and resolve this before continuing')
for name, values in files.items():
    fd = os.open(out / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as file:
        json.dump(values, file)
print('Prepared protected secret files.')
PY
```

**First installation only.** Run these commands individually from the repository root, in order. The first two commands would replace existing Workers with placeholders.

```sh
bunx wrangler deploy -c .local-test/install/management-placeholder.json
bunx wrangler deploy -c .local-test/install/delivery-placeholder.json
bunx wrangler deploy -c .local-test/install/copier.json --secrets-file .local-test/install/copier-secrets.json
bunx wrangler deploy -c .local-test/install/management.json --secrets-file .local-test/install/management-secrets.json
bunx wrangler deploy -c .local-test/install/delivery.json
```

Check that Wrangler reports the expected names and URLs. The copier has no public `workers.dev` route. The management endpoint requires the administrator token; the delivery endpoint is public. If deployment fails, fix the error and resume from the failed command. Do not redeploy placeholders over a working installation.

Check that the management endpoint rejects a request without credentials; this should return HTTP `401`:

```sh
curl -i "https://${CASTLOOP_MANAGEMENT_WORKER}.${CASTLOOP_WORKERS_SUBDOMAIN}.workers.dev/v1/shows"
```

Keep the generated configurations and back up the secret files securely for later upgrades. Wrangler deployments can overwrite dashboard configuration; review bindings and variables before updating. Do not commit these files. See [deployment](deployment.md) for Worker update behavior and optional email setup.

### 5. Configure a CLI workspace

Choose a new directory for podcast metadata. If `castloop-workspace` already exists, choose another name in both commands. For an [RSS import](migration-and-restore.md#register-and-publish) already prepared locally, open that directory instead and start at `export PATH`. Keep the environment variables from step 1 in the same shell:

```sh
mkdir "$HOME/castloop-workspace"
cd "$HOME/castloop-workspace"
export PATH="$CASTLOOP_REPO/dist:$PATH"
castloop init
castloop config set management_url "https://${CASTLOOP_MANAGEMENT_WORKER}.${CASTLOOP_WORKERS_SUBDOMAIN}.workers.dev"
castloop config set account_id "$CLOUDFLARE_ACCOUNT_ID"
castloop config set management_bucket "$CASTLOOP_MANAGEMENT_BUCKET"
castloop config set delivery_bucket "$CASTLOOP_DELIVERY_BUCKET"
```

**Check before saving credentials.** `auth set` writes to a shared user file. If you manage another installation under this account, protect its keys and use [environment variables](operations.md#workspace-and-credentials) for the new credentials instead.

Set the administrator token for this shell from the protected file and enter the **CLI** R2 credentials at the interactive prompts:

```sh
export CASTLOOP_ADMIN_TOKEN="$(python3 -c 'import json, os; print(json.load(open(os.path.join(os.environ["CASTLOOP_REPO"], ".local-test/install/management-secrets.json")))["ADMIN_TOKEN"])')"
castloop auth set r2_access_key_id
castloop auth set r2_secret_access_key
```

Alternatively, use `castloop auth set admin_token` to store the same token interactively. Credentials entered with `auth set` are stored separately from the workspace under `$XDG_CONFIG_HOME/castloop/credentials.toml`, or `~/.config/castloop/credentials.toml` by default. See [operations](operations.md#workspace-and-credentials) for environment-variable alternatives.

### 6. Verify the connection

```sh
castloop show list --json
```

On a new installation expect `"shows":[]`, `"issues":[]` and `"exit_code":0`. This checks management access. Your first upload will test the CLI’s R2 credentials. For HTTP 401, check that the management URL and administrator token belong to the same installation.

#### Return in a new terminal

Replace the source path and workspace name below. If you saved the administrator token with `auth set`, omit the last export. Otherwise reload it each time.

```sh
export CASTLOOP_REPO="$HOME/castloop-v3"
export PATH="$CASTLOOP_REPO/dist:$PATH"
cd "$HOME/castloop-workspace"
export CASTLOOP_ADMIN_TOKEN="$(python3 -c 'import json, os; print(json.load(open(os.path.join(os.environ["CASTLOOP_REPO"], ".local-test/install/management-secrets.json")))["ADMIN_TOKEN"])')"
castloop show list
```

#### Start publishing

Already have a podcast? [Import the existing feed](migration-and-restore.md#prepare-a-podcast-from-another-host) in a separate directory. For a new podcast, continue with the [getting-started guide](getting-started.md) to create a Show, upload its cover, publish an Episode, and add the feed to a podcast app. For updates, troubleshooting, recovery and backups, see the [operations guide](operations.md).
