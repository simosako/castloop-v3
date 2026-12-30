import { setTimeout as delay } from "node:timers/promises";
import type { DryRunCustomDomainPlan, NormalizedCustomDomain, ResourceNames } from "./args";
import type {
  CloudflareDnsRecord,
  CloudflareRuleset,
  CloudflareRulesetRule,
  CloudflareZone,
  R2CustomDomainRecord,
  WorkerRuntimeVars,
} from "./cloudflare";
import {
  isTokenPermissionError,
  type AccountTokenPolicy,
  type PermissionGroup,
  type TokenProvisioner,
} from "./r2-tokens";

export const CACHE_RULESET_PHASE = "http_request_cache_settings";
export const MAX_FREE_CACHE_RULES = 10;

export interface CustomDomainClient extends TokenProvisioner {
  listZones(accountId: string, status?: string): Promise<CloudflareZone[]>;
  getZone(zoneId: string): Promise<CloudflareZone>;
  listDnsRecordsExact(zoneId: string, name: string): Promise<CloudflareDnsRecord[]>;
  listR2CustomDomains(bucketName: string): Promise<R2CustomDomainRecord[]>;
  createR2CustomDomain(options: {
    bucketName: string;
    domain: string;
    zoneId: string;
    minTls?: "1.2" | "1.3";
  }): Promise<R2CustomDomainRecord>;
  getR2CustomDomain(bucketName: string, domain: string): Promise<R2CustomDomainRecord>;
  getZoneRulesetEntrypoint(zoneId: string, phase: string): Promise<CloudflareRuleset>;
  listZoneRulesets(zoneId: string): Promise<CloudflareRuleset[]>;
  createZoneRuleset(
    zoneId: string,
    body: { name: string; kind: "zone"; phase: string; rules: CloudflareRulesetRule[] },
  ): Promise<CloudflareRuleset>;
  createZoneRulesetRule(
    zoneId: string,
    rulesetId: string,
    rule: CloudflareRulesetRule,
  ): Promise<CloudflareRuleset>;
  updateZoneRulesetRule(
    zoneId: string,
    rulesetId: string,
    ruleId: string,
    rule: CloudflareRulesetRule,
  ): Promise<CloudflareRuleset>;
}

export interface ResolvedZone {
  id: string;
  name: string;
}

export interface CacheRulePlan {
  action: "create-entrypoint" | "add-rule" | "update-rule" | "noop";
  rulesetId?: string;
  ruleId?: string;
  desiredRule: CloudflareRulesetRule;
}

export interface CustomDomainPreflightPlan {
  hostname: string;
  origin: string;
  zone: ResolvedZone;
  r2DomainAction: "attach" | "already-attached";
  dnsCheck: "clear" | "skipped-attached";
  cacheRule: CacheRulePlan;
  purgeTokenAction: "create" | "preserve";
  cachePurgeGroupId?: string;
}

export interface CustomDomainProvisionResult {
  hostname: string;
  origin: string;
  zoneId: string;
  zoneName: string;
  r2DomainActive: boolean;
  cacheRuleAction: CacheRulePlan["action"];
  zonePurgeToken?: string;
}

export function isNotFoundError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /(?:404|not found|could not find|does not exist|no entrypoint|10003|20217)/i.test(text);
}

export function customDomainPermissionsGuidance(accountId: string, zoneName?: string): string {
  const zoneLabel = zoneName ?? "<your delivery zone>";
  return [
    "Required Cloudflare permissions for --custom-domain setup:",
    "  Recommended (easiest): run `cf auth login` with an account administrator login, or create a",
    "  Cloudflare API token with the exact permissions below:",
    `  Account (${accountId}):`,
    "    - Workers Scripts: Edit",
    "    - Workers R2 Storage: Edit",
    "    - Account API Tokens: Edit (for automatic R2 & ZONE_PURGE_TOKEN provisioning)",
    `  Zone (${zoneLabel}):`,
    "    - Zone: Read",
    "    - DNS: Read (and DNS: Edit if required by Cloudflare for R2 Custom Domain attachment)",
    "    - Cache Settings: Edit",
    "  Create or update API tokens in the Cloudflare dashboard:",
    "    - User API Tokens:    https://dash.cloudflare.com/profile/api-tokens",
    `    - Account API Tokens: https://dash.cloudflare.com/${accountId}/api-tokens`,
  ].join("\n");
}

function wrapPermissionError(step: string, error: unknown, accountId: string, zoneName?: string): Error {
  if (isTokenPermissionError(error)) {
    const raw = error instanceof Error ? error.message : String(error);
    return new Error(
      `Cloudflare permission check failed during ${step}: ${raw}\n\n${customDomainPermissionsGuidance(accountId, zoneName)}`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

function hostnameMatchesZone(hostname: string, zoneName: string): boolean {
  const host = hostname.toLowerCase();
  const zone = zoneName.toLowerCase();
  return host === zone || host.endsWith(`.${zone}`);
}

export async function resolveZone(options: {
  client: Pick<CustomDomainClient, "listZones" | "getZone">;
  accountId: string;
  hostname: string;
  zoneId?: string;
}): Promise<ResolvedZone> {
  const { client, accountId, hostname, zoneId } = options;

  if (zoneId) {
    let zone: CloudflareZone;
    try {
      zone = await client.getZone(zoneId);
    } catch (error) {
      throw wrapPermissionError(`zone lookup (--zone-id ${zoneId})`, error, accountId);
    }
    const zoneName = zone.name.toLowerCase();
    if (zone.account?.id && zone.account.id !== accountId) {
      throw new Error(
        `Zone ${zone.id} (${zoneName}) belongs to account ${zone.account.id}, not target account ${accountId}.`,
      );
    }
    if (zone.status && zone.status !== "active") {
      throw new Error(
        `Zone ${zone.id} (${zoneName}) has status "${zone.status}" (expected "active"). Activate the zone in Cloudflare before configuring --custom-domain.`,
      );
    }
    if (!hostnameMatchesZone(hostname, zoneName)) {
      throw new Error(
        `Custom domain "${hostname}" does not belong to specified zone ${zone.id} (${zoneName}).`,
      );
    }
    return { id: zone.id, name: zoneName };
  }

  let zones: CloudflareZone[];
  try {
    zones = await client.listZones(accountId, "active");
  } catch (error) {
    throw wrapPermissionError("active zone listing (Zone: Read)", error, accountId);
  }

  const matches = zones
    .filter((z) => (!z.status || z.status === "active") && hostnameMatchesZone(hostname, z.name))
    .sort((a, b) => b.name.length - a.name.length);

  if (matches.length === 0) {
    const available = zones.length > 0
      ? `\nActive zones in account ${accountId}:\n${zones.map((z) => `  - ${z.name} (${z.id})`).join("\n")}`
      : `\nNo active zones were returned for account ${accountId}.`;
    throw new Error(
      `No active Cloudflare zone in account ${accountId} matches "${hostname}". Add and activate the domain in Cloudflare or pass --zone-id <id>.${available}`,
    );
  }

  const best = matches[0]!;
  return { id: best.id, name: best.name.toLowerCase() };
}

function normalizeOriginForCompare(origin: string): string {
  return origin.trim().replace(/\/+$/, "").toLowerCase();
}

export function assertNoCustomDomainChange(options: {
  target: NormalizedCustomDomain;
  deliveryBucket: string;
  managementRuntime?: WorkerRuntimeVars;
  deliveryRuntime?: WorkerRuntimeVars;
  attachedDomains: readonly R2CustomDomainRecord[];
}): { r2DomainAction: "attach" | "already-attached" } {
  const { target, deliveryBucket, managementRuntime, deliveryRuntime, attachedDomains } = options;

  const existingBases = [
    managementRuntime?.customDeliveryBase,
    deliveryRuntime?.customDeliveryBase,
  ]
    .map((v) => (v ? normalizeOriginForCompare(v) : ""))
    .filter(Boolean);

  for (const existing of existingBases) {
    if (existing !== target.origin) {
      throw new Error(
        `Refusing to change configured custom domain from "${existing}" to "${target.origin}". Changing or removing an already-configured custom domain is not supported by automated setup because existing migrated Shows may still reference "${existing}".`,
      );
    }
  }

  let matchedDomain: R2CustomDomainRecord | undefined;
  for (const record of attachedDomains) {
    const host = record.domain.toLowerCase();
    if (host !== target.hostname) {
      throw new Error(
        `Refusing to attach "${target.hostname}" to R2 bucket "${deliveryBucket}": a different custom domain "${record.domain}" is already attached. Changing or removing an already-configured custom domain is not supported by automated setup.`,
      );
    }
    matchedDomain = record;
  }

  if (matchedDomain) {
    if (matchedDomain.enabled === false) {
      throw new Error(
        `Custom domain "${target.hostname}" is already attached to R2 bucket "${deliveryBucket}" with public access disabled. Enable it in Cloudflare before re-running setup.`,
      );
    }
    return { r2DomainAction: "already-attached" };
  }

  return { r2DomainAction: "attach" };
}

export function cacheRuleRef(prefix: string): string {
  return `podaerie_cache_${prefix.replace(/-/g, "_")}`;
}

export function buildDesiredCacheRule(prefix: string, hostname: string): CloudflareRulesetRule {
  return {
    ref: cacheRuleRef(prefix),
    description: `PodAerie delivery cache (${hostname})`,
    enabled: true,
    expression: `(http.host eq "${hostname}")`,
    action: "set_cache_settings",
    action_parameters: {
      cache: true,
      edge_ttl: {
        mode: "respect_origin",
        status_code_ttl: [
          {
            status_code_range: { from: 300, to: 599 },
            value: -1,
          },
        ],
      },
      browser_ttl: {
        mode: "respect_origin",
      },
    },
  };
}

export function cacheRuleMatches(actual: CloudflareRulesetRule, desired: CloudflareRulesetRule): boolean {
  if (actual.enabled !== true) return false;
  if (actual.expression !== desired.expression) return false;
  if (actual.action !== "set_cache_settings") return false;

  const params = actual.action_parameters as
    | {
        cache?: unknown;
        browser_ttl?: { mode?: unknown };
        edge_ttl?: {
          mode?: unknown;
          status_code_ttl?: Array<{
            status_code_range?: { from?: unknown; to?: unknown };
            value?: unknown;
          }>;
        };
      }
    | undefined;

  if (!params || params.cache !== true) return false;
  if (params.browser_ttl?.mode !== "respect_origin") return false;
  if (params.edge_ttl?.mode !== "respect_origin") return false;

  const statusRules = params.edge_ttl?.status_code_ttl;
  if (!Array.isArray(statusRules) || statusRules.length !== 1) return false;
  const entry = statusRules[0];
  return (
    entry?.status_code_range?.from === 300 &&
    entry?.status_code_range?.to === 599 &&
    entry?.value === -1
  );
}

export async function inspectCacheRule(options: {
  client: Pick<CustomDomainClient, "getZoneRulesetEntrypoint" | "listZoneRulesets">;
  accountId: string;
  zone: ResolvedZone;
  prefix: string;
  hostname: string;
}): Promise<CacheRulePlan> {
  const { client, accountId, zone, prefix, hostname } = options;
  const desiredRule = buildDesiredCacheRule(prefix, hostname);

  let entrypoint: CloudflareRuleset | null = null;
  try {
    entrypoint = await client.getZoneRulesetEntrypoint(zone.id, CACHE_RULESET_PHASE);
  } catch (error) {
    if (isTokenPermissionError(error)) {
      throw wrapPermissionError("Cache Ruleset inspection (Cache Settings: Edit)", error, accountId, zone.name);
    }
    if (isNotFoundError(error)) {
      let rulesets: CloudflareRuleset[];
      try {
        rulesets = await client.listZoneRulesets(zone.id);
      } catch (listError) {
        throw wrapPermissionError("Zone Rulesets listing (Cache Settings: Edit)", listError, accountId, zone.name);
      }
      if (!rulesets.some((r) => r.phase === CACHE_RULESET_PHASE)) {
        return { action: "create-entrypoint", desiredRule };
      }
    }
    throw error;
  }

  const rules = Array.isArray(entrypoint.rules) ? entrypoint.rules : [];
  const owned = rules.filter((r) => r.ref === desiredRule.ref);

  if (owned.length > 1) {
    throw new Error(
      `Conflicting Cache Rules found in zone ${zone.name}: ${owned.length} rules share ref "${desiredRule.ref}". Inspect the zone's Cache Rules manually without modifying unrelated rules.`,
    );
  }

  if (owned.length === 1) {
    const existing = owned[0]!;
    if (!existing.id) {
      throw new Error(
        `Existing PodAerie Cache Rule "${desiredRule.ref}" in zone ${zone.name} is missing a rule ID.`,
      );
    }
    if (cacheRuleMatches(existing, desiredRule)) {
      return {
        action: "noop",
        rulesetId: entrypoint.id,
        ruleId: existing.id,
        desiredRule,
      };
    }
    return {
      action: "update-rule",
      rulesetId: entrypoint.id,
      ruleId: existing.id,
      desiredRule,
    };
  }

  if (rules.length >= MAX_FREE_CACHE_RULES) {
    throw new Error(
      `No free-plan Cache Rule slot available in zone ${zone.name} (${rules.length}/${MAX_FREE_CACHE_RULES} rules used). Remove or consolidate an existing Cache Rule before enabling custom domain automation.`,
    );
  }

  return {
    action: "add-rule",
    rulesetId: entrypoint.id,
    desiredRule,
  };
}

export async function applyCacheRule(options: {
  client: Pick<
    CustomDomainClient,
    "createZoneRuleset" | "createZoneRulesetRule" | "updateZoneRulesetRule"
  >;
  accountId: string;
  zone: ResolvedZone;
  plan: CacheRulePlan;
}): Promise<void> {
  const { client, accountId, zone, plan } = options;
  try {
    switch (plan.action) {
      case "noop":
        return;
      case "create-entrypoint":
        await client.createZoneRuleset(zone.id, {
          name: "PodAerie delivery cache",
          kind: "zone",
          phase: CACHE_RULESET_PHASE,
          rules: [plan.desiredRule],
        });
        return;
      case "add-rule":
        await client.createZoneRulesetRule(zone.id, plan.rulesetId!, plan.desiredRule);
        return;
      case "update-rule":
        await client.updateZoneRulesetRule(zone.id, plan.rulesetId!, plan.ruleId!, plan.desiredRule);
        return;
    }
  } catch (error) {
    throw wrapPermissionError("Cache Rule update (Cache Settings: Edit)", error, accountId, zone.name);
  }
}

export function resolveCachePurgePermissionGroupId(groups: readonly PermissionGroup[]): string {
  const matches = groups.filter((group) => group.name.trim().toLowerCase() === "cache purge");
  const zoneScoped = matches.find(
    (group) =>
      !Array.isArray(group.scopes) ||
      group.scopes.length === 0 ||
      group.scopes.includes("com.cloudflare.api.account.zone"),
  );
  if (!zoneScoped?.id) {
    throw new Error(
      'Cloudflare account permission groups missing required zone-scoped "Cache Purge" permission group.',
    );
  }
  return zoneScoped.id;
}

export function buildZonePurgeTokenPolicies(
  zoneId: string,
  cachePurgeGroupId: string,
): AccountTokenPolicy[] {
  return [
    {
      effect: "allow",
      permission_groups: [{ id: cachePurgeGroupId }],
      resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" },
    },
  ];
}

export async function preflightCustomDomain(options: {
  mode: "create" | "update";
  client: CustomDomainClient;
  accountId: string;
  names: ResourceNames;
  customDomain: NormalizedCustomDomain;
  zoneId?: string;
  managementRuntime?: WorkerRuntimeVars;
  deliveryRuntime?: WorkerRuntimeVars;
}): Promise<CustomDomainPreflightPlan> {
  const {
    mode,
    client,
    accountId,
    names,
    customDomain,
    zoneId,
    managementRuntime,
    deliveryRuntime,
  } = options;

  // 1. Resolve and validate target active Cloudflare Zone
  const zone = await resolveZone({
    client,
    accountId,
    hostname: customDomain.hostname,
    zoneId,
  });

  // 2. Inspect existing R2 custom domains (update mode only; create bucket doesn't exist yet)
  let attachedDomains: R2CustomDomainRecord[] = [];
  if (mode === "update") {
    try {
      attachedDomains = await client.listR2CustomDomains(names.deliveryBucket);
    } catch (error) {
      throw wrapPermissionError(
        `R2 custom domain listing on "${names.deliveryBucket}" (Workers R2 Storage: Edit)`,
        error,
        accountId,
        zone.name,
      );
    }
  }

  // 3. Enforce domain-change guard against Worker runtime vars and attached R2 custom domains
  const { r2DomainAction } = assertNoCustomDomainChange({
    target: customDomain,
    deliveryBucket: names.deliveryBucket,
    managementRuntime,
    deliveryRuntime,
    attachedDomains,
  });

  // 4. Mandatory DNS:Read conflict check for new custom-domain attachment
  let dnsCheck: "clear" | "skipped-attached" = "skipped-attached";
  if (r2DomainAction === "attach") {
    let records: CloudflareDnsRecord[];
    try {
      records = await client.listDnsRecordsExact(zone.id, customDomain.hostname);
    } catch (error) {
      throw wrapPermissionError("DNS collision check (DNS: Read)", error, accountId, zone.name);
    }
    if (records.length > 0) {
      const summary = records
        .map((r) => `  - ${r.type} ${r.name}${r.content ? ` -> ${r.content}` : ""}`)
        .join("\n");
      throw new Error(
        `DNS collision detected for "${customDomain.hostname}" in zone ${zone.name}. Existing DNS record(s) found:\n${summary}\nRemove or choose an unused subdomain before attaching an R2 custom domain.`,
      );
    }
    dnsCheck = "clear";
  }

  // 5. Inspect zone http_request_cache_settings entrypoint (non-destructive)
  const cacheRule = await inspectCacheRule({
    client,
    accountId,
    zone,
    prefix: names.prefix,
    hostname: customDomain.hostname,
  });

  // 6. Determine ZONE_PURGE_TOKEN action and preflight Account Token permission groups when needed
  const preserveExistingPurgeToken =
    mode === "update" &&
    managementRuntime?.hasZonePurgeToken === true &&
    managementRuntime.customZoneId === zone.id;

  let purgeTokenAction: "create" | "preserve" = "preserve";
  let cachePurgeGroupId: string | undefined;

  if (!preserveExistingPurgeToken) {
    purgeTokenAction = "create";
    let groups: PermissionGroup[];
    try {
      groups = await client.listAccountTokenPermissionGroups();
    } catch (error) {
      throw wrapPermissionError(
        "Account Token permission-group lookup (Account API Tokens: Edit)",
        error,
        accountId,
        zone.name,
      );
    }
    cachePurgeGroupId = resolveCachePurgePermissionGroupId(groups);
  }

  return {
    hostname: customDomain.hostname,
    origin: customDomain.origin,
    zone,
    r2DomainAction,
    dnsCheck,
    cacheRule,
    purgeTokenAction,
    cachePurgeGroupId,
  };
}

export function toDryRunCustomDomainPlan(plan: CustomDomainPreflightPlan): DryRunCustomDomainPlan {
  return {
    hostname: plan.hostname,
    origin: plan.origin,
    zoneId: plan.zone.id,
    zoneName: plan.zone.name,
    r2DomainAction: plan.r2DomainAction,
    dnsCheck: plan.dnsCheck,
    cacheRuleAction: plan.cacheRule.action,
    cacheRuleRef: plan.cacheRule.desiredRule.ref ?? "",
    purgeTokenAction: plan.purgeTokenAction,
  };
}

function isR2CustomDomainActive(record: R2CustomDomainRecord): boolean {
  const ownership = record.status?.ownership?.toLowerCase();
  const ssl = record.status?.ssl?.toLowerCase();
  return ownership === "active" && ssl === "active";
}

export async function provisionCustomDomain(options: {
  client: CustomDomainClient;
  accountId: string;
  names: ResourceNames;
  plan: CustomDomainPreflightPlan;
  log?: (message: string) => void;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<CustomDomainProvisionResult> {
  const {
    client,
    accountId,
    names,
    plan,
    pollTimeoutMs = 60_000,
    pollIntervalMs = 5_000,
  } = options;
  const log = options.log ?? console.log;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const now = options.now ?? (() => Date.now());

  // 1. Attach R2 Custom Domain (or skip idempotently) and poll activation briefly
  let r2DomainActive = false;
  if (plan.r2DomainAction === "attach") {
    log(`Attaching R2 custom domain ${plan.hostname} to ${names.deliveryBucket} (min TLS 1.2)...`);
    try {
      await client.createR2CustomDomain({
        bucketName: names.deliveryBucket,
        domain: plan.hostname,
        zoneId: plan.zone.id,
        minTls: "1.2",
      });
    } catch (error) {
      throw wrapPermissionError(
        `R2 custom domain attachment for "${plan.hostname}"`,
        error,
        accountId,
        plan.zone.name,
      );
    }

    const deadline = now() + pollTimeoutMs;
    let lastStatus: R2CustomDomainRecord | undefined;
    for (;;) {
      try {
        lastStatus = await client.getR2CustomDomain(names.deliveryBucket, plan.hostname);
      } catch (error) {
        throw wrapPermissionError(
          `R2 custom domain status check for "${plan.hostname}"`,
          error,
          accountId,
          plan.zone.name,
        );
      }
      if (isR2CustomDomainActive(lastStatus)) {
        r2DomainActive = true;
        log(`R2 custom domain ${plan.hostname} is active (ownership: active, ssl: active).`);
        break;
      }
      if (now() >= deadline) {
        const ownership = lastStatus.status?.ownership ?? "unknown";
        const ssl = lastStatus.status?.ssl ?? "unknown";
        log(
          `Warning: R2 custom domain ${plan.hostname} is still activating (ownership: ${ownership}, ssl: ${ssl}). Continuing Worker deployment; wait for TLS activation before running \`podaerie delivery migrate --to ${plan.origin}\`.`,
        );
        break;
      }
      if (pollIntervalMs > 0) {
        await sleep(pollIntervalMs);
      }
    }
  } else {
    log(`R2 custom domain ${plan.hostname} is already attached to ${names.deliveryBucket} (skipping creation).`);
    r2DomainActive = true;
  }

  // 2. Reconcile single PodAerie-owned Cache Rule
  if (plan.cacheRule.action === "noop") {
    log(`Cache Rule ${plan.cacheRule.desiredRule.ref} is already up to date.`);
  } else {
    log(`Reconciling Cache Rule ${plan.cacheRule.desiredRule.ref} (${plan.cacheRule.action})...`);
    await applyCacheRule({
      client,
      accountId,
      zone: plan.zone,
      plan: plan.cacheRule,
    });
  }

  // 3. Provision or preserve zone-scoped ZONE_PURGE_TOKEN
  let zonePurgeToken: string | undefined;
  if (plan.purgeTokenAction === "create") {
    const tokenName = `${names.prefix}-zone-purge`;
    log(`Creating zone-scoped Cache Purge API token (${tokenName})...`);
    try {
      const created = await client.createAccountToken(
        tokenName,
        buildZonePurgeTokenPolicies(plan.zone.id, plan.cachePurgeGroupId!),
      );
      zonePurgeToken = created.value;
    } catch (error) {
      throw wrapPermissionError(
        `ZONE_PURGE_TOKEN creation (Account API Tokens: Edit)`,
        error,
        accountId,
        plan.zone.name,
      );
    }
  } else {
    log("Preserving existing ZONE_PURGE_TOKEN secret on management Worker.");
  }

  return {
    hostname: plan.hostname,
    origin: plan.origin,
    zoneId: plan.zone.id,
    zoneName: plan.zone.name,
    r2DomainActive,
    cacheRuleAction: plan.cacheRule.action,
    zonePurgeToken,
  };
}
