# Tasks

## 1. CLI Argument Parsing, Validation, and Dry-Run Formatting

- [x] 1.1 Extend `scripts/setup/args.ts` with `--custom-domain <host>` and `--zone-id <id>`, implementing hostname normalization/validation (bare host or `https://` origin, rejecting paths, queries, fragments, ports, credentials, IP literals, wildcards, `*.workers.dev`, and `*.r2.dev`), 32-hex zone ID validation, usage help updates, and custom-domain sections in `formatDryRunPlan`; verify with unit tests in `scripts/setup/setup.test.ts` covering valid/invalid inputs and dry-run plan formatting.

## 2. Custom Domain Core Logic and Cloudflare `cf` Client Helpers

- [x] 2.1 Add `cf` CLI methods to `scripts/setup/cloudflare.ts` for Zone listing/lookup (`cf zones list`, `cf zones get`), exact DNS record lookup (`cf dns records list --zone <id> --name-exact <host>`), R2 Custom Domain list/create/get (`cf r2 buckets domains custom list|create|get`), and zone Cache Rulesets (`cf rulesets entrypoint get`, `cf rulesets list`, `cf rulesets create`, `cf rulesets rules create`, `cf rulesets rules update`), plus support injecting `ZONE_PURGE_TOKEN` and custom-domain runtime vars in `deployCreate` and `deployUpdate` while deleting temporary `secrets.json` in `finally`; verify with mocked `CommandRunner` unit tests in `scripts/setup/setup.test.ts`.
- [x] 2.2 Create `scripts/setup/custom-domain.ts` implementing Zone resolution (longest active zone suffix match and `--zone-id` verification), mandatory `DNS:Read` conflict preflight (skipped only on idempotent re-run when `<host>` is already attached to `<prefix>-d`), domain-change guard blocking a different existing `CUSTOM_DELIVERY_BASE` or attached R2 domain, R2 Custom Domain attachment (`--enabled --min-tls 1.2`) with bounded activation polling and propagation warning, non-destructive single-rule Cache Rule inspection and reconciliation (`ref: "castloop_cache_<prefix>"`, Free-plan 10-rule capacity check, `(http.host eq "<host>")`, `respect_origin`, `300..599 => -1`, never issuing full-ruleset `PUT`), zone-scoped `Cache Purge` Account Owned API Token provisioning/preservation, and actionable Cloudflare permission checklist formatting on 401/403 errors; verify with dedicated unit tests in `scripts/setup/custom-domain.test.ts`.

## 3. Setup Orchestration, Workspace Manifest, and Summary Output

- [x] 3.1 Extend `scripts/setup/workspace.ts` so `InstallationManifest` (`version: 1`) accepts optional non-secret `custom_delivery_base` and `custom_zone_id` (retaining `ZONE_PURGE_TOKEN` in `FORBIDDEN_MANIFEST_KEYS`), keeps `.castloop/config.toml` `delivery_base` on the `workers.dev` origin, and updates `formatSetupSummary` to display the custom delivery base and tailored `castloop delivery migrate --to https://<host>` + `castloop check --delivery` next steps; verify with unit tests in `scripts/setup/setup.test.ts`.
- [x] 3.2 Wire custom-domain preflight, `--dry-run`, provisioning, idempotent re-run handling, secret redaction (`ZONE_PURGE_TOKEN`), and domain-change blocking into both create and `--update` flows in `scripts/setup.ts`; verify end-to-end mocked `runSetup` tests in `scripts/setup/setup.test.ts` covering create + `--custom-domain`, `--update --custom-domain` (initial attach and idempotent re-run preserving `ZONE_PURGE_TOKEN`), `--dry-run` zero-mutation behavior, permission failure aborts, DNS collision aborts, domain-change aborts, and secret redaction across logs and manifests.

## 4. Agent Skill and Administrator Documentation

- [x] 4.1 Update `skills/castloop-setup/SKILL.md` to document the automated `--custom-domain <host>` workflow (both create and `--update`), required Cloudflare permissions checklist, `--dry-run` preview and approval gates, `ZONE_PURGE_TOKEN` secret hygiene, and Show-level migration handoff (`castloop delivery migrate --to https://<host>` and `castloop check --delivery` after confirming a published Episode exists); verify frontmatter, scope boundaries, and cross-links align with `openspec/specs/agent-skills/spec.md` and delta spec.
- [x] 4.2 Update `docs/deployment.md`, `docs/delivery-domains.md`, `docs/delivery-domains_ja.md`, `docs/installation.md`, `docs/installation_ja.md`, and `docs/backlog.md` to document `bun run setup [--update] --custom-domain <host>`, the exact required Cloudflare permissions (including `DNS:Read`, `Zone:Read`, `Cache Settings:Edit`, and `Account API Tokens:Edit`), and updated Phase 3 status; verify all relative Markdown links resolve cleanly.

## 5. Cross-Cutting Verification

- [x] 5.1 Run full automated checks (`bun run typecheck`, `bun test scripts/setup/`, `bun run test:domain`, `bun run test:cli`, `bun run test:workers`, and `bun run build:cli`) and verify all tests and builds pass with zero regressions.
- [x] 5.2 (Optional / operator-approved) Rehearse `bun run setup [--update] --custom-domain <disposable-subdomain>` against a disposable Cloudflare zone and verify R2 Custom Domain activation, single-rule Cache Rule creation without disturbing unrelated rules, `ZONE_PURGE_TOKEN` cache purge, and `castloop delivery migrate` + `castloop check --delivery` (including AAC `206` Range `HIT`), recording any verified permission nuances in `docs/deployment.md`.

## Workflow follow-up

- Run `openspec archive` (via `openspec-archive-change`) once implementation and verification are complete to sync delta specs into `openspec/specs/` and archive `custom-domain-automation`.
