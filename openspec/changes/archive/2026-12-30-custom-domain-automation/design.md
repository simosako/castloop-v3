# Design

## Context

See `proposal.md` for motivation and scope.

Current state in the repository:
- `scripts/setup.ts` and `scripts/setup/{args,cloudflare,r2-tokens,workspace}.ts` implement Phase 1 (`bun run setup` create and `--update` modes) and Phase 2 (`delivery_base` and per-prefix `[profiles.<prefix>]` wiring).
- `scripts/setup/cloudflare.config.ts.template` already models `CUSTOM_DELIVERY_BASE`, `CUSTOM_ZONE_ID`, and conditional `ZONE_PURGE_TOKEN` (`b.secret()`) on `management`, plus `CUSTOM_DELIVERY_BASE` on `delivery`.
- `scripts/setup/cloudflare.ts` already parses `CUSTOM_DELIVERY_BASE`, `CUSTOM_ZONE_ID`, and `hasZonePurgeToken` from `cf workers versions get latest --worker <name>`, and already strips R2 secrets from child environments.
- `packages/worker/src/delivery.ts` enforces `probeCustomDelivery` (requiring a published audio object returning HTTP `206` with cache-eligible `cf-cache-status`) and `purgeZonePaths` (`POST /client/v4/zones/${zoneId}/purge_cache`).
- `packages/cli/src/redirect-rule.ts` establishes Castloop's safe Cloudflare Rulesets pattern: inspect the phase entrypoint, verify 404 via zone ruleset listing before creating a new entrypoint, enforce Free-plan 10-rule capacity, and mutate only a single owned rule by stable `ref` without ever issuing a full-ruleset `PUT`.
- The bundled `cf` CLI (`v1.1.0`) provides `cf zones list`, `cf dns records list`, `cf r2 buckets domains custom {list,create,get}`, `cf rulesets {list,create,entrypoint get,rules create,rules update}`, and `cf accounts tokens {permission-groups list,create}`.

## Goals / Non-Goals

**Goals:**
- Provide a single, deterministic `--custom-domain <host>` automation path (plus optional `--zone-id <id>`) shared across `create` and `--update` modes of `bun run setup`.
- Catch missing permissions, DNS collisions, domain-change conflicts, and Cache Rule capacity limits during read-only preflight (and `--dry-run`) before mutating Cloudflare resources.
- Make required Cloudflare permissions crystal clear in error messages, `--dry-run`, `skills/castloop-setup/SKILL.md`, and `docs/deployment.md` so a single administrator can prepare them easily.
- Preserve existing unrelated Cache Rules, existing Worker secrets/vars, and existing Shows on `workers.dev` until the administrator explicitly runs `castloop delivery migrate`.
- Keep `ZONE_PURGE_TOKEN` strictly on the management Worker and out of stdout, stderr, manifests, and CLI files.

**Non-Goals:**
- Adding permission-bypass flags (`--skip-cache-rule`, `--manual-purge-token`) or best-effort DNS skips; required permissions are mandatory and clearly documented.
- Switching an installation from one configured custom domain to a different hostname or detaching an existing custom domain (blocked with a clear error because active migrated Shows depend on `CUSTOM_DELIVERY_BASE` matching their committed origin).
- Automatically running `castloop delivery migrate` inside `scripts/setup.ts`.
- Changing management protocol v4, SQLite schema v4, or the 3-Worker architecture.

## Decisions

### 1. CLI surface and mode boundaries
- **Decision**: Add only `--custom-domain <host>` and optional `--zone-id <id>` (symmetric with `--account-id <id>`) to `scripts/setup/args.ts`. In create mode (`bun run setup --prefix <p> --custom-domain <host>`), setup provisions everything including custom-domain infra and deploys Workers with custom-domain vars/secret. For an existing installation, the administrator runs `bun run setup --update --custom-domain <host>` explicitly.
- **Rationale**: Keeps the flag surface minimal and eliminates ambiguity between creating a new installation and modifying an existing one. If someone omits `--update` on an existing prefix, existing collision checks already reject create mode and direct them to `--update`.
- **Alternatives considered**:
  - Auto-switching to `update` mode when `.castloop/installation.json` exists without `--update` → rejected because explicit `--update` prevents accidental mutations when creating a second installation.
  - Adding `--skip-cache-rule` and `--manual-purge-token` flags → rejected as unnecessary complexity; Castloop targets a single administrator where mandatory permissions plus clear setup instructions are simpler and less error-prone than detour branches.

### 2. Hostname normalization, Zone resolution, and mandatory DNS preflight
- **Decision**:
  - Normalize `--custom-domain` by accepting either `<host>` or `https://<host>` (trimming a single trailing `/` if passed as an origin URL), lowercasing, and validating that it is a public DNS hostname (at least two labels, valid LDH labels, no path/query/fragment/port/userinfo, no IP literal, no wildcard `*`, and not `*.workers.dev` or `*.r2.dev`). Produce both `hostname` (`podcasts.example.com`) and `origin` (`https://podcasts.example.com`).
  - Resolve the Zone via `cf zones list --account-id <accountId> --status active` (paginated) by selecting the active zone whose `name` is the longest exact or dot-suffix match of `hostname` (`hostname === zone.name || hostname.endsWith("." + zone.name)`). If `--zone-id <id>` is provided, validate it is 32 lowercase hex chars and verify via `cf zones get <zoneId>` (or matching the zone list) that the zone belongs to the account and covers `hostname`.
  - When `<host>` is **not** already attached to `<prefix>-d`, run `cf dns records list --zone <zoneId> --name-exact <host>` and abort if any DNS record exists (reporting record types/names) or if `DNS:Read` returns 401/403. When `<host>` **is** already attached to `<prefix>-d` (idempotent re-run), skip the DNS collision check because Cloudflare's own R2-managed record exists there.
- **Rationale**: Prevents accidental collision with an existing live website on the same hostname, catches conflicts during `--dry-run`, and mirrors the strict collision-check philosophy of Phase 1. `DNS:Read` is read-only and scoped to the delivery zone; `workers.dev`-only setups remain free of zone permissions.
- **Alternatives considered**:
  - Best-effort DNS check that warns and proceeds on 403 → rejected because silently skipping collision protection violates the safety invariant and makes `--dry-run` unreliable.

### 3. R2 Custom Domain attachment, domain-change guard, and activation polling
- **Decision**:
  - Before mutating anything, check both Worker runtime state (in `--update` mode: `managementRuntime.customDeliveryBase`, `deliveryRuntime.customDeliveryBase`, `managementRuntime.customZoneId`) and R2 custom domains on `<prefix>-d` (`cf r2 buckets domains custom list <deliveryBucket>`).
    - If a **different** custom origin or custom domain is already configured on either Worker or attached to `<prefix>-d`, abort with an explicit error explaining that changing or removing a configured custom domain is out of scope for automated setup.
    - If the **same** `<host>` is already attached to `<prefix>-d` with `enabled: true`, mark R2 attachment as already satisfied (idempotent).
  - Otherwise, attach via `cf r2 buckets domains custom create <deliveryBucket> --domain <host> --zone-id <zoneId> --enabled --min-tls 1.2`.
  - After attachment, poll `cf r2 buckets domains custom get <host> --bucket-name <deliveryBucket>` up to a bounded window (e.g., 60 seconds, 5-second intervals, configurable/injectable in tests) until ownership and SSL statuses report `active`. If still `pending`/`initializing` at timeout, log a clear warning and continue deploying Workers, since no listener traffic shifts until the user later runs `castloop delivery migrate`.
- **Rationale**: Guarantees idempotency on retry after transient failures while protecting live migrated Shows from broken redirects or purges. Bounded polling avoids failing an otherwise healthy setup due to normal TLS certificate propagation delay.

### 4. Single-rule Cache Rule management (non-destructive)
- **Decision**: Mirror `packages/cli/src/redirect-rule.ts` using `cf rulesets`:
  - Phase: `http_request_cache_settings`.
  - Owned rule identity: `ref: "castloop_cache_" + prefix.replace(/-/g, "_")` (deterministic, unique per Castloop prefix within a zone, ASCII alphanumeric + underscore).
  - Desired rule body:
    ```json
    {
      "ref": "castloop_cache_<prefix_underscored>",
      "description": "Castloop delivery cache (<host>)",
      "enabled": true,
      "expression": "(http.host eq \"<host>\")",
      "action": "set_cache_settings",
      "action_parameters": {
        "cache": true,
        "edge_ttl": {
          "mode": "respect_origin",
          "status_code_ttl": [
            {
              "status_code_range": { "from": 300, "to": 599 },
              "value": -1
            }
          ]
        },
        "browser_ttl": {
          "mode": "respect_origin"
        }
      }
    }
    ```
  - Inspection flow (used in both preflight/`--dry-run` and apply):
    1. Call `cf rulesets entrypoint get http_request_cache_settings --zone <zoneId>`.
    2. If it returns 404/not-found, call `cf rulesets list --zone <zoneId>` to distinguish "zone has no `http_request_cache_settings` entrypoint yet" (valid → plan `create-entrypoint`) from an unauthorized/invalid zone error (abort with permission guidance).
    3. If the entrypoint exists, find rules with `rule.ref === expectedRef`:
       - If more than one matches → abort (conflict; ask admin to inspect zone).
       - If one matches: compare `enabled`, `expression`, `action`, `action_parameters` (`cache`, `edge_ttl`, `browser_ttl`) → if identical, plan `noop`; if drifted, plan `update-rule` (recording `rulesetId` and `ruleId`).
       - If none matches: check `rules.length >= 10` → if full, abort (`No free-plan Cache Rule slot available (10/10 used)`). Otherwise plan `add-rule`.
  - Apply flow:
    - `create-entrypoint`: `cf rulesets create --zone <zoneId> --body <json>` with `{ name: "Castloop delivery cache", kind: "zone", phase: "http_request_cache_settings", rules: [desiredRule] }`.
    - `add-rule`: `cf rulesets rules create <rulesetId> --zone <zoneId> --body <json>` with `desiredRule`.
    - `update-rule`: `cf rulesets rules update <ruleId> --ruleset-id <rulesetId> --zone <zoneId> --body <json>` with `desiredRule`.
    - `noop`: do nothing.
  - Never call `cf rulesets replace` or `cf rulesets entrypoint replace`.
- **Rationale**: Covers RSS (`feed.xml`), MP3, M4A, AAC (`206` Range), and JPEG/PNG covers uniformly on the dedicated R2 delivery hostname while honoring R2's `Cache-Control: public, max-age=0, s-maxage=2592000, must-revalidate` and ensuring 404/5xx responses are never cached (`value: -1` / `no-store`). Preserves all existing user Cache Rules safely.

### 5. `ZONE_PURGE_TOKEN` provisioning, preservation, and Worker deployment
- **Decision**:
  - In `--update --custom-domain <host>`, if `managementRuntime.hasZonePurgeToken === true` and `managementRuntime.customZoneId === zoneId`, **preserve** the existing `ZONE_PURGE_TOKEN` secret on the management Worker (`includeZonePurgeToken: true`, no `--secrets-file` needed for `ZONE_PURGE_TOKEN`, no new Cloudflare API token minted).
  - Otherwise (create mode with `--custom-domain`, or `--update --custom-domain` adding custom domain for the first time):
    1. In preflight (including `--dry-run`), call `cf accounts tokens permission-groups list` and resolve the permission group whose `name` matches `"Cache Purge"` (case-insensitive) and whose `scopes` include `"com.cloudflare.api.account.zone"` (when scopes are present). Failure here aborts immediately with exact required permission guidance.
    2. During apply, call `cf accounts tokens create --name <prefix>-zone-purge --policies <json>` with a single allow policy targeting `{ ["com.cloudflare.api.account.zone." + zoneId]: "*" }` and `permission_groups: [{ id: cachePurgeGroupId }]`.
    3. Register the returned token value in `secretsToRedact`, pass it via the ephemeral `0600` `secrets.json` during `management` Worker deploy (combined with `ADMIN_TOKEN` in create mode, or alone in `--update` mode), and delete `secrets.json` in `finally`.
  - Keep Worker deployment order as `placeholder -> copier -> management -> delivery` in create mode and `copier -> management -> delivery` in `--update` mode, setting `customDeliveryBase = origin`, `customZoneId = zoneId`, and `hasZonePurgeToken = true` in `run.json` so `cloudflare.config.ts.template` emits `CUSTOM_DELIVERY_BASE` on both `management` and `delivery`, plus `CUSTOM_ZONE_ID` and `ZONE_PURGE_TOKEN` binding on `management`.
- **Rationale**: Reuses the exact `cloudflare.config.ts.template` secret plumbing and `r2-tokens.ts` permission-group resolution pattern. Preserving `ZONE_PURGE_TOKEN` on idempotent re-runs avoids leaking orphaned tokens in Cloudflare.

### 6. Actionable permission checklist & local manifest updates
- **Decision**:
  - Centralize a structured permission guidance formatter (`customDomainPermissionsGuidance(accountId, zoneName?)`) used on 401/403 preflight failures and referenced in `--dry-run` / docs / `skills/castloop-setup/SKILL.md`, clearly listing:
    - Recommended easiest path: `cf auth login` (or an API token with the exact grants below)
    - Account grants (`<accountId>`): `Workers Scripts: Edit`, `Workers R2 Storage: Edit`, `Account API Tokens: Edit` (for automatic R2 & `ZONE_PURGE_TOKEN` provisioning)
    - Delivery Zone grants (`<zone>`): `Zone: Read`, `DNS: Read` (plus `DNS: Edit` if required by Cloudflare for R2 Custom Domain creation), `Cache Settings: Edit`
    - Direct Cloudflare Dashboard token creation URL (`https://dash.cloudflare.com/profile/api-tokens` / `https://dash.cloudflare.com/${accountId}/api-tokens`).
  - Extend `InstallationManifest` (`version: 1`) in `scripts/setup/workspace.ts` with optional `custom_delivery_base?: string` and `custom_zone_id?: string` (retaining `ZONE_PURGE_TOKEN` in `FORBIDDEN_MANIFEST_KEYS`). Keep `.castloop/config.toml` `delivery_base` pointing at the `workers.dev` origin until Shows are migrated per-Show via `castloop delivery migrate`.
  - Update `formatSetupSummary` to show `Custom delivery base` and tailored next steps:
    - Create mode with custom domain: create/publish first Show & Episode, then run `castloop delivery migrate --to https://<host>` and `castloop check --delivery`.
    - Update mode with custom domain: verify at least one published Episode exists, then run `castloop delivery migrate --to https://<host>` (or with `<show-id>` when multiple Shows exist) and `castloop check --delivery`.

## Risks / Trade-offs

- **[Risk] Exact Cloudflare API token permission required by `r2.buckets.domains.custom.create` vs `cf auth login` OAuth scopes** → Mitigation: Verify against a real disposable Cloudflare subdomain during live rehearsal; document the verified minimal token permissions in `docs/deployment.md` and `scripts/setup/custom-domain.ts` (avoiding unverified claims, per `docs/deployment.md` conventions).
- **[Risk] `cf accounts tokens create` for a zone-scoped `Cache Purge` token may behave differently across OAuth (`cf auth login`) vs Account API Token auth** → Mitigation: Preflight checks `cf accounts tokens permission-groups list` before mutating any resources; if unauthorized, setup fails early with exact instructions before attaching R2 domain or creating Cache Rules.
- **[Risk] Partial failure mid-run (e.g., R2 Custom Domain attached, then Worker deploy fails transiently)** → Mitigation: Every step is idempotent on re-running the exact same `--update --custom-domain <host>` command (R2 domain already attached → skipped; Cache Rule matches → no-op; `ZONE_PURGE_TOKEN` preserved if already deployed on management Worker; Workers redeploy cleanly).
- **[Risk] Custom domain exposes all objects currently in `<prefix>-d` immediately upon attachment** → Mitigation: Existing design already ensures `<prefix>-d` holds only public delivery assets (private originals live in `<prefix>-m`), and `skills/castloop-setup/SKILL.md` + `--dry-run` explicitly surface this before user confirmation.
- **[Risk] TLS / domain activation propagation delay** → Mitigation: Bounded polling (default 60s) reports `active` when ready and warns without aborting if still `initializing`/`pending`, since `castloop delivery migrate` independently verifies HTTPS + `HEAD` + `206` Range + `cf-cache-status` before committing the switch.

## Migration Plan

1. No database schema or protocol migration is required; existing `workers.dev` installations and Shows remain untouched until the administrator explicitly runs `bun run setup --update --custom-domain <host>` and then `castloop delivery migrate`.
2. Existing `.castloop/installation.json` (`version: 1`) files remain fully valid because `custom_delivery_base` and `custom_zone_id` are optional fields.
3. Rollback of a Show after migration continues to use the existing `castloop delivery rollback` command; rolling back setup before any Show migrates requires no Show state changes.
