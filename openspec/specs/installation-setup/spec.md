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
In create mode, the setup tool SHALL inspect existing Workers, Durable Object namespaces, and R2 buckets for the derived resource names before creating any resources, abort if any colliding resource already exists, and support a `--dry-run` mode that displays the planned resources, credential provisioning mode, and target workspace without mutating Cloudflare resources or local files.

#### Scenario: Existing resource collision aborts create mode
- **WHEN** the administrator runs create mode with a prefix whose derived Worker, Durable Object namespace, or R2 bucket already exists
- **THEN** the setup tool reports the colliding resource names and exits non-zero without modifying Cloudflare resources or local workspace files

#### Scenario: Dry-run prints plan without side effects
- **WHEN** the administrator runs setup with `--dry-run`
- **THEN** the setup tool prints the target account ID, derived Worker and bucket names, credential provisioning mode, and workspace path, and exits 0 without creating Cloudflare resources or writing local files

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
The setup tool SHALL generate a cryptographically random `ADMIN_TOKEN`, deploy the Workers in dependency order (`placeholder` for delivery -> `copier` -> `management` -> `delivery`) using the captured delivery `workers.dev` origin as `DELIVERY_BASE`, remove any temporary secret files immediately after each deployment, and verify that the management endpoint rejects unauthenticated requests with HTTP `401` and accepts requests with the generated `ADMIN_TOKEN`.

#### Scenario: Full create deployment succeeds and passes auth checks
- **WHEN** R2 buckets and credentials are ready in create mode
- **THEN** all three Workers deploy in dependency order, temporary secret files are deleted even on error, `GET /v1/shows` without authorization returns HTTP `401`, and `GET /v1/shows` with `Authorization: Bearer <ADMIN_TOKEN>` and `Castloop-Protocol` returns HTTP `200`

#### Scenario: Secrets are never leaked to output or persisted manifests
- **WHEN** setup succeeds or fails at any stage
- **THEN** stdout, stderr, and non-secret installation manifest files contain none of `ADMIN_TOKEN`, R2 secret access keys, or raw Cloudflare API token values

### Requirement: Local workspace initialization and credential safety
After successful deployment, the setup tool SHALL initialize `.castloop/config.toml` (including `delivery_base` and `profile` set to the prefix) and non-secret `.castloop/installation.json`, write credentials under `[profiles.<prefix>]` in `credentials.toml` (`0600`) without modifying other profiles or legacy keys, guard same-profile overwrites unless `--force` is set, and print the management and delivery URLs.

#### Scenario: Fresh workspace and credentials are initialized automatically
- **WHEN** deployment succeeds for a new workspace with prefix `staging` (even when `credentials.toml` already contains legacy keys or another profile such as `[profiles.prod]`)
- **THEN** `.castloop/config.toml` (including `delivery_base` and `profile = "staging"`) and `.castloop/installation.json` are written in the workspace, `~/.config/castloop/credentials.toml` (or `$XDG_CONFIG_HOME/castloop/credentials.toml`) stores `[profiles.staging]` with mode `0600` preserving existing keys/profiles, and the summary prints the management URL and delivery base URL

#### Scenario: Existing credentials are protected from silent overwrite
- **WHEN** `credentials.toml` already contains different credentials under `[profiles.<prefix>]` and `--force` is not set
- **THEN** the setup tool warns the administrator and requires confirmation (or fails cleanly in non-interactive mode with instructions) rather than silently overwriting that profile's credentials

### Requirement: In-place Worker updates
The setup tool SHALL support an `--update` mode that reads existing installation metadata from the workspace (or explicit flags), verifies that the expected Workers and buckets exist, preserves existing secrets and runtime variables (such as `DELIVERY_BASE`, `CUSTOM_DELIVERY_BASE`, `CUSTOM_ZONE_ID`, `EMAIL_FROM`, `EMAIL_TO`), and redeploys `copier`, `management`, and `delivery` in order without recreating buckets or rotating credentials.

#### Scenario: Update redeploys Workers while preserving configuration and secrets
- **WHEN** the administrator runs setup with `--update` against an existing installation workspace
- **THEN** the setup tool verifies the existing resources, preserves previously configured runtime variables and secrets, redeploys `copier`, `management`, and `delivery` in order, and verifies management endpoint reachability without modifying R2 buckets or `credentials.toml`

#### Scenario: Update aborts when target resources are missing
- **WHEN** the administrator runs setup with `--update` and one or more expected Workers or R2 buckets do not exist
- **THEN** the setup tool reports the missing resources and exits non-zero without deploying partial updates
