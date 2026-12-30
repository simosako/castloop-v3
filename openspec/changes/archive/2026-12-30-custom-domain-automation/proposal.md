# Proposal

## Why

Castloop's Phase 1 setup automation (`bun run setup`) and Phase 2 CLI UX improvements make deploying and publishing on `workers.dev` straightforward, but configuring a production custom delivery domain still requires error-prone manual Cloudflare work across multiple surfaces: attaching an R2 Custom Domain, verifying no DNS record collides, authoring a zone Cache Rule that preserves AAC `206` Range caching while disabling 3xx–5xx caching without disturbing existing rules, minting a zone-scoped `Cache Purge` API token, injecting `CUSTOM_DELIVERY_BASE`, `CUSTOM_ZONE_ID`, and `ZONE_PURGE_TOKEN` into the Workers, and guiding the administrator to `castloop delivery migrate`. Automating this workflow inside `bun run setup` removes the last major manual Cloudflare configuration barrier while keeping required permissions explicit and easy to prepare.

## What Changes

- Extend `bun run setup` (`scripts/setup.ts`) with `--custom-domain <host>` (plus optional `--zone-id <id>`, symmetric with `--account-id <id>`) in both **create** mode (`bun run setup --prefix <prefix> --custom-domain <host>`) and **update** mode (`bun run setup --update --custom-domain <host>`):
  - Validate and normalize the hostname (accepting bare hostnames or `https://<host>` origins; rejecting paths, ports, IP literals, wildcards, `*.workers.dev`, and `*.r2.dev`).
  - Resolve the target active Cloudflare Zone via `cf zones list` (longest matching suffix, or explicit `--zone-id`), failing early with a clear permission checklist if required permissions are missing.
  - Perform read-only preflight checks (also executed in `--dry-run`) before mutating Cloudflare resources:
    - Guard against changing or removing an already-configured `CUSTOM_DELIVERY_BASE` (idempotent re-run on the same hostname is allowed; switching to a different hostname is blocked in Phase 3 so active migrated Shows cannot break).
    - Require `DNS:Read` (`cf dns records list --zone <zone-id> --name-exact <host>`) to abort before attaching a new custom domain if a DNS record already exists for that hostname.
    - Inspect the zone's `http_request_cache_settings` entrypoint ruleset (verifying Free-plan 10-rule capacity and checking Castloop's owned rule state) and verify access to Account Token permission groups when a new `ZONE_PURGE_TOKEN` is needed.
  - Attach the custom domain to `<prefix>-d` via `cf r2 buckets domains custom create` with `--enabled` and `--min-tls 1.2` (skipping idempotently if already attached to this delivery bucket), and briefly poll activation status (warning and continuing if TLS issuance is still propagating).
  - Create or update a single Castloop-owned Cache Rule (`ref: "castloop_cache_<prefix>"`, never replacing the entire ruleset via `PUT`) matching `(http.host eq "<host>")` with `cache: true`, `edge_ttl.mode: "respect_origin"`, `status_code_ttl` disabling caching for HTTP `300..599` (`value: -1`), and `browser_ttl.mode: "respect_origin"`.
  - Automatically provision a least-privilege Account Owned API Token (`<prefix>-zone-purge`) scoped strictly to `Cache Purge` on `com.cloudflare.api.account.zone.<zoneId>` (preserving an existing `ZONE_PURGE_TOKEN` secret on idempotent `--update` for the same zone, and failing cleanly with clear permission/setup guidance on missing token-creation permissions rather than adding detour flags).
  - Deploy the Workers (`copier` -> `management` -> `delivery`) with matching `CUSTOM_DELIVERY_BASE` on both public Workers and `CUSTOM_ZONE_ID` + `ZONE_PURGE_TOKEN` on the management Worker, keeping `ZONE_PURGE_TOKEN` out of CLI files, stdout, stderr, and manifests.
  - Record optional non-secret `custom_delivery_base` and `custom_zone_id` in `.castloop/installation.json` without overwriting `.castloop/config.toml`'s `delivery_base` (preserving accurate URLs for unmigrated Shows), and print exact next-step commands (`castloop delivery migrate --to https://<host>` and `castloop check --delivery`).
- Update `skills/castloop-setup/SKILL.md` to guide agents through `--custom-domain` setup, required Cloudflare permission preparation, `--dry-run` confirmation gates, and handoff to `castloop delivery migrate` after at least one Episode is published.
- Update administrator documentation (`docs/deployment.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/backlog.md`) with the automated `--custom-domain` workflow and exact required Cloudflare permissions.

## Capabilities

### New Capabilities
<!-- No new top-level capability is introduced; this change extends existing setup and skill capabilities. -->

### Modified Capabilities
- `installation-setup`: Add `--custom-domain <host>` (and optional `--zone-id <id>`) automation across create, update, and `--dry-run` modes, including hostname validation, Zone resolution, mandatory DNS conflict preflight, R2 Custom Domain attachment, safe single-rule Cache Rule management, automatic zone-scoped `ZONE_PURGE_TOKEN` provisioning/preservation, non-secret manifest recording, and `delivery migrate` guidance.
- `agent-skills`: Extend `skills/castloop-setup/SKILL.md` to guide automated `--custom-domain` setup with required Cloudflare permission preparation, `--dry-run` preview and approval gates, and post-setup handoff to `castloop delivery migrate` and `castloop check --delivery`.

## Impact

- **Code**:
  - `scripts/setup/args.ts` (add `--custom-domain`, `--zone-id`, hostname/zone validation, dry-run plan formatting).
  - New `scripts/setup/custom-domain.ts` (hostname normalization, Zone resolution, DNS preflight, R2 Custom Domain attachment & polling, Cache Rule single-rule reconciliation, zone `Cache Purge` token provisioning, permission guidance formatting).
  - `scripts/setup/cloudflare.ts` (expose `cf` helpers for zones, DNS records, R2 custom domains, rulesets, and management Worker `ZONE_PURGE_TOKEN` secret injection in create and update deploys).
  - `scripts/setup/workspace.ts` (optional `custom_delivery_base` and `custom_zone_id` in `InstallationManifest`, summary & `delivery migrate` next-step output).
  - `scripts/setup.ts` (wire custom-domain preflight, provisioning, idempotency, and domain-change guard into create and update flows).
  - `scripts/setup/setup.test.ts` (and/or `scripts/setup/custom-domain.test.ts`) for comprehensive unit coverage.
- **Skills & Documentation**:
  - `skills/castloop-setup/SKILL.md`
  - `docs/deployment.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, `docs/backlog.md`
- **No protocol or Worker runtime changes**: Management protocol remains v4, storage schema remains v4, and the 3-Worker architecture and `castloop` CLI commands (`delivery migrate`, `delivery rollback`, `check --delivery`) remain unchanged.
- **Explicit non-goals (Phase 3)**:
  - Switching an existing installation from one configured custom domain to a different hostname or detaching/removing a custom domain.
  - Permission-bypass detour flags (`--skip-cache-rule`, `--manual-purge-token`, or best-effort DNS skips).
  - Automatically executing `castloop delivery migrate` inside `bun run setup`.
  - Removing CLI R2 S3 keys (Phase 4).
