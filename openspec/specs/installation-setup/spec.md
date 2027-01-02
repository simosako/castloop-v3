# installation-setup Specification

## Purpose

Automates end-to-end Cloudflare provisioning, least-privilege R2 credential setup, ordered three-Worker deployment, local CLI workspace initialization, and in-place Worker updates for a single-administrator Castloop installation.

## Requirements

### Requirement: Account detection and prefix validation
The setup tool SHALL verify Cloudflare authentication before mutating any resources, automatically select the Cloudflare account when exactly one account is accessible, require an explicit `--account-id` when multiple accounts are accessible, and validate the installation prefix so derived Worker names (`<prefix>-m`, `<prefix>-d`, `<prefix>-c`) and R2 bucket names (`<prefix>-m`, `<prefix>-d`) satisfy Cloudflare naming constraints.

#### Scenario: Single authenticated account is auto-selected
- **WHEN** the administrator runs setup while authenticated to a single Cloudflare account without `--account-id`
- **THEN** the setup tool selects that account ID automatically and proceeds to preflight validation

#### Scenario: Multiple accounts require explicit selection
- **WHEN** the administrator runs setup while authenticated to two or more Cloudflare accounts without `--account-id`
- **THEN** the setup tool aborts before creating any resources, lists the available account IDs and names, and instructs the administrator to re-run with `--account-id`

#### Scenario: Invalid prefix is rejected before API mutations
- **WHEN** the administrator supplies a prefix containing uppercase letters, invalid characters, leading/trailing hyphens, or a length that would make derived names exceed 63 characters
- **THEN** the setup tool exits non-zero with a clear validation error without making any mutating Cloudflare API calls

### Requirement: Preflight collision checks and dry-run preview
In create mode, the setup tool SHALL inspect existing Workers, Durable Object namespaces, and R2 buckets before creating resources and abort on any collision. In `--dry-run` mode, it SHALL print the planned resources, credential mode, and workspace without mutating Cloudflare or local files; when `--custom-domain <host>` is set, preflight and `--dry-run` SHALL also run read-only Zone, DNS, Cache Rule, and purge-permission checks and preview the custom-domain plan.

#### Scenario: Existing resource collision aborts create mode
- **WHEN** the administrator runs create mode with a prefix whose derived Worker, Durable Object namespace, or R2 bucket already exists
- **THEN** the setup tool reports the colliding resource names and exits non-zero without modifying Cloudflare resources or local workspace files

#### Scenario: Dry-run prints plan without side effects
- **WHEN** the administrator runs setup with `--dry-run`
- **THEN** the setup tool prints the target account ID, derived Worker and bucket names, credential provisioning mode, and workspace path, and exits 0 without creating Cloudflare resources or writing local files

#### Scenario: Dry-run with custom domain validates permissions and previews custom-domain actions
- **WHEN** the administrator runs setup with `--custom-domain podcasts.example.com --dry-run` (in create or `--update` mode)
- **THEN** the setup tool resolves the Zone, checks DNS and Cache Rule readiness and token permission-group access without mutating Cloudflare or local files, and prints the planned custom delivery origin, Zone ID, R2 Custom Domain step, Cache Rule step, and `ZONE_PURGE_TOKEN` step

### Requirement: R2 bucket provisioning and safety defaults
The setup tool SHALL create the management bucket (`<prefix>-m`) and delivery bucket (`<prefix>-d`), verify that the `r2.dev` managed public domain is disabled on both buckets, and configure a 7-day incomplete-multipart-upload abort lifecycle rule on the management bucket.

#### Scenario: Fresh buckets are provisioned with lifecycle rule and private access
- **WHEN** create mode provisions `<prefix>-m` and `<prefix>-d`
- **THEN** both buckets exist with `r2.dev` public access disabled, and `<prefix>-m` has an enabled lifecycle rule aborting incomplete multipart uploads after 7 days

#### Scenario: Enabled r2.dev public domain fails verification
- **WHEN** `r2.dev` managed public access is reported enabled on either bucket during provisioning verification
- **THEN** the setup tool fails with a clear security error before deploying Workers

### Requirement: Least-privilege R2 S3 credential provisioning with manual fallback
The setup tool SHALL support automatic creation of two least-privilege account-owned R2 API tokens—a CLI token scoped to read/write on the management bucket and a Copier token scoped to read on the management bucket plus read/write on the delivery bucket—deriving each S3 Access Key ID from the token ID and Secret Access Key from the lowercase hex SHA-256 digest of the token value, and SHALL provide a manual credential fallback via `--manual-r2-keys` or on permission errors.

#### Scenario: Automatic token creation derives least-privilege S3 keys
- **WHEN** the authenticated Cloudflare credential can list account token permission groups and create account tokens
- **THEN** the setup tool creates the CLI token (management bucket R/W) and Copier token (management bucket R + delivery bucket R/W), derives S3 Access Key ID and SHA-256 Secret Access Key pairs in memory, and uses them without printing secret values

#### Scenario: Manual fallback accepts pre-created R2 credentials
- **WHEN** the administrator passes `--manual-r2-keys` or automatic token creation fails due to insufficient token-management permissions
- **THEN** the setup tool guides the administrator with the required per-bucket permissions and reads the CLI and Copier R2 key pairs from environment variables or no-echo TTY prompts before continuing deployment

### Requirement: Ordered Worker deployment and authentication verification
The setup tool SHALL generate `ADMIN_TOKEN`, deploy Workers in dependency order (`placeholder` -> `copier` -> `management` -> `delivery`) with `DELIVERY_BASE`, remove temporary secret files immediately after each deploy, and verify HTTP `401` unauthenticated and HTTP `200` authenticated checks. When `--custom-domain <host>` is supplied in create mode, it SHALL also set `CUSTOM_DELIVERY_BASE` on `management` and `delivery`, and `CUSTOM_ZONE_ID` plus `ZONE_PURGE_TOKEN` on `management`.

#### Scenario: Full create deployment succeeds and passes auth checks
- **WHEN** R2 buckets and credentials are ready in create mode
- **THEN** all three Workers deploy in dependency order, temporary secret files are deleted even on error, `GET /v1/shows` without authorization returns HTTP `401`, and `GET /v1/shows` with `Authorization: Bearer <ADMIN_TOKEN>` and `Castloop-Protocol` returns HTTP `200`

#### Scenario: Create deployment with custom domain wires both public Workers and purge secret
- **WHEN** create mode runs with `--custom-domain podcasts.example.com`
- **THEN** `management` deploys with `CUSTOM_DELIVERY_BASE=https://podcasts.example.com`, `CUSTOM_ZONE_ID=<zoneId>`, and secret `ZONE_PURGE_TOKEN`, `delivery` deploys with `CUSTOM_DELIVERY_BASE=https://podcasts.example.com`, and authentication checks pass

#### Scenario: Secrets are never leaked to output or persisted manifests
- **WHEN** setup succeeds or fails at any stage
- **THEN** stdout, stderr, and non-secret installation manifest files contain none of `ADMIN_TOKEN`, R2 secret access keys, `ZONE_PURGE_TOKEN`, or raw Cloudflare API token values

### Requirement: Local workspace initialization and credential safety
After deployment, the setup tool SHALL write `.castloop/config.toml` (keeping `delivery_base` on the `workers.dev` origin and `profile` set to the prefix) and non-secret `.castloop/installation.json` (with optional `custom_delivery_base` and `custom_zone_id`), store `[profiles.<prefix>]` in `credentials.toml` (`0600`) guarding same-profile overwrites unless `--force` is set, and print URLs plus `castloop delivery migrate` guidance when a custom domain is configured.

#### Scenario: Fresh workspace and credentials are initialized automatically
- **WHEN** deployment succeeds for a new workspace with prefix `staging` (even when `credentials.toml` already contains legacy keys or another profile such as `[profiles.prod]`)
- **THEN** `.castloop/config.toml` (including `delivery_base` and `profile = "staging"`) and `.castloop/installation.json` are written in the workspace, `~/.config/castloop/credentials.toml` (or `$XDG_CONFIG_HOME/castloop/credentials.toml`) stores `[profiles.staging]` with mode `0600` preserving existing keys/profiles, and the summary prints the management URL and delivery base URL

#### Scenario: Custom domain metadata is recorded in manifest and migration guidance is printed
- **WHEN** create or `--update` succeeds with `--custom-domain podcasts.example.com`
- **THEN** `.castloop/installation.json` records `custom_delivery_base` and `custom_zone_id` without any secrets, `.castloop/config.toml` keeps its `workers.dev` `delivery_base`, and the summary prints the custom delivery base along with `castloop delivery migrate --to https://podcasts.example.com` and `castloop check --delivery` next steps

#### Scenario: Existing credentials are protected from silent overwrite
- **WHEN** `credentials.toml` already contains different credentials under `[profiles.<prefix>]` and `--force` is not set
- **THEN** the setup tool warns the administrator and requires confirmation (or fails cleanly in non-interactive mode with instructions) rather than silently overwriting that profile's credentials

### Requirement: In-place Worker updates
The setup tool SHALL support `--update` to verify existing Workers and buckets, preserve existing runtime variables and secrets, and redeploy `copier`, `management`, and `delivery` without recreating buckets or rotating credentials. When combined with `--custom-domain <host>` (and optional `--zone-id <id>`), `--update` SHALL reconcile the R2 Custom Domain, Cache Rule, and `ZONE_PURGE_TOKEN`, deploy matching `CUSTOM_DELIVERY_BASE` and `CUSTOM_ZONE_ID`, and update `.castloop/installation.json`.

#### Scenario: Update redeploys Workers while preserving configuration and secrets
- **WHEN** the administrator runs setup with `--update` against an existing installation workspace
- **THEN** the setup tool verifies the existing resources, preserves previously configured runtime variables and secrets, redeploys `copier`, `management`, and `delivery` in order, and verifies management endpoint reachability without modifying R2 buckets or `credentials.toml`

#### Scenario: Update with custom domain configures custom delivery on an existing installation
- **WHEN** the administrator runs setup with `--update --custom-domain podcasts.example.com` against an existing `workers.dev` installation
- **THEN** the setup tool validates DNS and Cache Rule readiness, attaches the R2 Custom Domain, creates/updates the Castloop Cache Rule, mints `ZONE_PURGE_TOKEN`, redeploys `copier`, `management`, and `delivery` with `CUSTOM_DELIVERY_BASE` and `CUSTOM_ZONE_ID` while preserving existing R2 buckets and `credentials.toml`, updates `.castloop/installation.json`, and prints `castloop delivery migrate` next steps

#### Scenario: Update aborts when target resources are missing
- **WHEN** the administrator runs setup with `--update` and one or more expected Workers or R2 buckets do not exist
- **THEN** the setup tool reports the missing resources and exits non-zero without deploying partial updates

### Requirement: Custom domain validation, zone resolution, and DNS conflict preflight
When `--custom-domain <host>` is provided in create or update mode, the setup tool SHALL validate and normalize the hostname (accepting a bare host or `https://<host>` origin), resolve the matching active Cloudflare Zone (longest suffix match via `cf zones list` or explicit `--zone-id <id>`), and require `DNS:Read` to confirm no DNS record collides with `<host>` before new attachment. Missing permissions SHALL abort before mutations with required-permission guidance.

#### Scenario: Bare hostname and HTTPS origin are normalized and zone is auto-resolved
- **WHEN** the administrator supplies `--custom-domain https://Podcasts.Example.com` and the target account contains active zones `example.com` and `other.org`
- **THEN** the setup tool normalizes the hostname to `podcasts.example.com` (`https://podcasts.example.com`) and resolves the zone ID of `example.com`

#### Scenario: Invalid custom domain is rejected before API calls
- **WHEN** the administrator supplies `--custom-domain` with a path, query, fragment, port, credentials, wildcard, IP literal, `*.workers.dev`, or `*.r2.dev` hostname
- **THEN** the setup tool exits with a usage error before making any Cloudflare API requests

#### Scenario: Existing DNS record aborts new custom domain attachment
- **WHEN** `--custom-domain podcasts.example.com` is not yet attached to `<prefix>-d` and `cf dns records list` reports an existing DNS record at `podcasts.example.com`
- **THEN** the setup tool reports the conflicting DNS record(s) and exits non-zero without attaching the custom domain or modifying Workers

#### Scenario: Missing DNS or Zone permissions fail early with preparation guidance
- **WHEN** the active Cloudflare credential lacks Zone read or DNS read permissions during custom-domain preflight
- **THEN** the setup tool aborts without mutating any Cloudflare resources and prints the required Cloudflare permissions checklist and guidance for preparing them

### Requirement: R2 custom domain attachment and idempotent re-run guard
When `--custom-domain <host>` is provided, the setup tool SHALL inspect `<prefix>-d`, attach `<host>` with public access enabled and minimum TLS `1.2`, treat a matching attached `<host>` as idempotent (skipping DNS collision checks and re-creation), block changing an already-configured custom domain to a different hostname, and poll activation status for a bounded window—warning and continuing if activation is still propagating.

#### Scenario: New custom domain is attached with minimum TLS 1.2
- **WHEN** `<prefix>-d` has no custom domain attached and preflight checks pass
- **THEN** the setup tool attaches `<host>` to `<prefix>-d` with `--enabled` and `--min-tls 1.2` and polls status until active or the bounded wait window expires

#### Scenario: Re-running setup with the same custom domain is idempotent
- **WHEN** the administrator runs `--update --custom-domain <host>` and `<host>` is already attached and enabled on `<prefix>-d`
- **THEN** the setup tool skips the DNS collision check and R2 custom domain creation and continues reconciling Cache Rules, Worker configuration, and manifest metadata

#### Scenario: Changing an already-configured custom domain to a different hostname is blocked
- **WHEN** the existing Workers or delivery bucket already configure `https://old.example.com` and the administrator runs `--update --custom-domain new.example.com`
- **THEN** the setup tool aborts before mutating Cloudflare resources and explains that changing or removing a configured custom domain is not supported by automated setup while Shows may reference the previous origin

### Requirement: Single-rule Cache Rule automation
When `--custom-domain <host>` is provided, the setup tool SHALL manage one Castloop-owned Cache Rule (`http_request_cache_settings`, stable Castloop `ref`) without ever replacing the entire ruleset via `PUT`. The rule SHALL match `(http.host eq "<host>")` with `set_cache_settings`, `cache: true`, `respect_origin` edge/browser TTLs, and `status_code_ttl` disabling `300..599` (`value: -1`), enforcing Free-plan 10-rule capacity and required Cache Settings permissions.

#### Scenario: Cache Rule is created when no cache entrypoint exists yet
- **WHEN** the delivery zone has no `http_request_cache_settings` entrypoint ruleset (confirmed via zone ruleset listing)
- **THEN** the setup tool creates the zone `http_request_cache_settings` entrypoint ruleset containing the single Castloop Cache Rule for `<host>`

#### Scenario: Cache Rule is appended to an existing entrypoint without disturbing unrelated rules
- **WHEN** the delivery zone already has an `http_request_cache_settings` entrypoint ruleset with fewer than 10 rules and no Castloop rule for this installation
- **THEN** the setup tool adds only the Castloop Cache Rule via single-rule creation, preserving all existing unrelated rules

#### Scenario: Drifted Castloop Cache Rule is updated in place and matching rule is a no-op
- **WHEN** the Castloop-owned Cache Rule already exists in the entrypoint
- **THEN** the setup tool leaves it unchanged if its expression, enabled flag, and action parameters match, or updates only that rule via single-rule update if its parameters drifted

#### Scenario: Full Free-plan ruleset capacity or missing permission aborts safely
- **WHEN** the `http_request_cache_settings` entrypoint already has 10 rules without a matching Castloop rule, a duplicate/conflicting Castloop `ref` exists, or the credential lacks Cache Settings permissions
- **THEN** the setup tool aborts without modifying existing rules and reports the capacity limit, conflict, or required permission

### Requirement: Zone-scoped Cache Purge token provisioning and secret isolation
When `--custom-domain <host>` is provided and `ZONE_PURGE_TOKEN` is absent for the target zone, the setup tool SHALL create an Account Owned API Token scoped only to `Cache Purge` on `com.cloudflare.api.account.zone.<zoneId>` and inject it into the management Worker only. On idempotent `--update` for the same zone, it SHALL preserve the existing secret; unauthorized token creation SHALL fail cleanly, and `ZONE_PURGE_TOKEN` SHALL never leak to CLI files or output.

#### Scenario: Zone-scoped Cache Purge token is minted and injected into management Worker only
- **WHEN** `--custom-domain podcasts.example.com` runs for a fresh installation or an existing installation without `ZONE_PURGE_TOKEN`
- **THEN** the setup tool creates an Account Owned API Token with only `Cache Purge` on `com.cloudflare.api.account.zone.<zoneId>`, passes it to the management Worker via a temporary `0600` secrets file deleted immediately after deploy, and never writes it to CLI config, credentials, manifests, or logs

#### Scenario: Existing ZONE_PURGE_TOKEN is preserved on idempotent update
- **WHEN** `--update --custom-domain podcasts.example.com` runs and the management Worker already has `ZONE_PURGE_TOKEN` and matching `CUSTOM_ZONE_ID`
- **THEN** the setup tool preserves the existing `ZONE_PURGE_TOKEN` secret without creating a new Cloudflare API token

#### Scenario: Missing Account API Token permissions fail cleanly without detour prompts
- **WHEN** the active Cloudflare credential is unauthorized to list permission groups or create Account Owned API Tokens for `ZONE_PURGE_TOKEN`
- **THEN** the setup tool exits non-zero before deploying incomplete custom-domain Workers and displays the exact Account and Zone permissions required

### Requirement: Integrated `castloop setup` subcommand without repository checkout
The Castloop CLI SHALL expose the setup and update workflow as `castloop setup` (supporting `--prefix`, `--account-id`, `--custom-domain`, `--zone-id`, `--workspace`, `--manual-r2-keys`, `--dry-run`, `--update`, and `--force`) and SHALL run from any working directory without requiring `git`, a Castloop source checkout, `node_modules/wrangler`, or Bun.

#### Scenario: Setup runs outside a repository checkout
- **WHEN** an administrator runs `castloop setup --prefix my-podcast --workspace ~/castloop-workspace --dry-run` from an arbitrary empty directory with `cf` installed globally and authenticated
- **THEN** the CLI resolves its bundled prebuilt Worker artifacts relative to its own package location, runs preflight checks, and prints the planned resources without requiring a Git checkout or local `node_modules`

#### Scenario: Everyday CLI commands do not require `cf`
- **WHEN** an administrator runs day-2 commands such as `castloop show list`, `castloop episode publish`, or `castloop check --delivery` on a machine without `cf` installed
- **THEN** those commands execute normally without checking for or invoking `cf`

### Requirement: Prebuilt Worker deployment via globally installed `cf` CLI
The setup tool SHALL ship pre-bundled ESM artifacts for the `placeholder`, `copier`, `management`, and `delivery` Workers matching the CLI release version and deploy them via the user's globally installed `cf` CLI (`cf deploy --prebuilt --no-provision`) using runtime-generated Build Output Specification files, without depending on `cf` or `wrangler` at runtime.

#### Scenario: Prebuilt deployment preserves all bindings and version parity
- **WHEN** `castloop setup` deploys `placeholder`, `copier`, `management`, and `delivery` in create or `--update` mode
- **THEN** each Worker deploys from the CLI package's prebuilt ESM artifact with matching release version and bindings, temporary secrets files are deleted even on error, and `wrangler` is not required on the user's machine

#### Scenario: Missing or incompatible global `cf` fails early with guidance
- **WHEN** `castloop setup` is invoked while `cf` is missing from `PATH` or fails to execute on the active Node.js version
- **THEN** the CLI exits non-zero before making any Cloudflare API calls or local workspace writes, instructs the user to install or update `cf` globally (e.g., `npm install -g cf`), and never attempts to install `cf` automatically or replace Cloudflare authentication

### Requirement: Backward-compatible Worker version header and deployment metadata
Prebuilt Worker bundles SHALL embed the PodAerie release version at build time, and the management Worker's `GET /v1/capabilities` response SHALL emit that version in the `PodAerie-Worker-Version` HTTP header while keeping the JSON response body (`{ "protocol_version": 4 }`) unchanged. Successful `podaerie setup` create and `--update` runs SHALL also record non-secret `deployed_version` and ISO 8601 UTC `deployed_at` fields in `.podaerie/installation.json`.

#### Scenario: Capabilities response exposes Worker version without breaking strict v4 clients
- **WHEN** an authenticated client sends `GET /v1/capabilities` to a management Worker built from this release
- **THEN** the response returns HTTP 200 with JSON body `{"protocol_version":4}` (accepted by existing strict v4 parsers), `Cache-Control: no-store`, and header `PodAerie-Worker-Version: <version>`

#### Scenario: Setup create and update record deployed version in installation manifest
- **WHEN** `podaerie setup` succeeds in create or `--update` mode
- **THEN** `.podaerie/installation.json` records `deployed_version` matching the bundled Worker manifest version and `deployed_at` as an ISO 8601 UTC timestamp without writing any secret values, while older manifests without those optional fields remain readable
