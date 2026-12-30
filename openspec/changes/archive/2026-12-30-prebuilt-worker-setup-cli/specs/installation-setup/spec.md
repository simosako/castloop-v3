# installation-setup Specification Delta

## ADDED Requirements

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
