import { describe, expect, test } from "vitest";
import { deriveResourceNames, normalizeCustomDomain } from "../../packages/cli/src/setup/args";
import type {
  CloudflareDnsRecord,
  CloudflareRuleset,
  CloudflareRulesetRule,
  CloudflareZone,
  R2CustomDomainRecord,
  WorkerRuntimeVars,
} from "../../packages/cli/src/setup/cloudflare";
import {
  applyCacheRule,
  assertNoCustomDomainChange,
  buildDesiredCacheRule,
  buildZonePurgeTokenPolicies,
  CACHE_RULESET_PHASE,
  cacheRuleMatches,
  cacheRuleRef,
  customDomainPermissionsGuidance,
  inspectCacheRule,
  preflightCustomDomain,
  provisionCustomDomain,
  resolveCachePurgePermissionGroupId,
  resolveZone,
  type CustomDomainClient,
} from "../../packages/cli/src/setup/custom-domain";
import type { AccountTokenPolicy, PermissionGroup } from "../../packages/cli/src/setup/r2-tokens";

const ACCOUNT_A = "0123456789abcdef0123456789abcdef";
const ACCOUNT_B = "fedcba9876543210fedcba9876543210";
const ZONE_ROOT = "11111111111111111111111111111111";
const ZONE_SUB = "22222222222222222222222222222222";

function makeRuntime(overrides: Partial<WorkerRuntimeVars> = {}): WorkerRuntimeVars {
  return {
    deliveryBase: "https://pod-d.acct.workers.dev",
    customDeliveryBase: "",
    customZoneId: "",
    emailFrom: "",
    emailTo: "",
    hasZonePurgeToken: false,
    ...overrides,
  };
}

function makeMockClient(overrides: Partial<CustomDomainClient> = {}): CustomDomainClient {
  return {
    listZones: async () => [{ id: ZONE_ROOT, name: "example.com", status: "active", account: { id: ACCOUNT_A } }],
    getZone: async (zoneId) => ({ id: zoneId, name: "example.com", status: "active", account: { id: ACCOUNT_A } }),
    listDnsRecordsExact: async () => [],
    listR2CustomDomains: async () => [],
    createR2CustomDomain: async ({ domain, zoneId, minTls }) => ({
      domain,
      enabled: true,
      zoneId,
      minTLS: minTls ?? "1.2",
      status: { ownership: "pending", ssl: "initializing" },
    }),
    getR2CustomDomain: async (_bucket, domain) => ({
      domain,
      enabled: true,
      status: { ownership: "active", ssl: "active" },
    }),
    getZoneRulesetEntrypoint: async () => {
      throw new Error("cf rulesets entrypoint get failed (exit 1): 404 Not Found");
    },
    listZoneRulesets: async () => [],
    createZoneRuleset: async (_zoneId, body) => ({ id: "rs-created", ...body }),
    createZoneRulesetRule: async (_zoneId, rulesetId, rule) => ({ id: rulesetId, rules: [rule] }),
    updateZoneRulesetRule: async (_zoneId, rulesetId, _ruleId, rule) => ({ id: rulesetId, rules: [rule] }),
    listAccountTokenPermissionGroups: async () => [
      { id: "pg-cache-purge-zone", name: "Cache Purge", scopes: ["com.cloudflare.api.account.zone"] },
      { id: "pg-other", name: "Workers Scripts Write", scopes: ["com.cloudflare.api.account"] },
    ],
    createAccountToken: async (name) => ({ id: "tok-id", value: "purge-secret-value-123", name }),
    ...overrides,
  };
}

describe("resolveZone", () => {
  test("selects the longest matching active zone suffix", async () => {
    const zones: CloudflareZone[] = [
      { id: ZONE_ROOT, name: "example.com", status: "active" },
      { id: ZONE_SUB, name: "media.example.com", status: "active" },
      { id: "33333333333333333333333333333333", name: "other.org", status: "active" },
    ];
    const client = makeMockClient({ listZones: async () => zones });

    expect(
      await resolveZone({ client, accountId: ACCOUNT_A, hostname: "podcasts.media.example.com" }),
    ).toEqual({ id: ZONE_SUB, name: "media.example.com" });

    expect(
      await resolveZone({ client, accountId: ACCOUNT_A, hostname: "podcasts.example.com" }),
    ).toEqual({ id: ZONE_ROOT, name: "example.com" });
  });

  test("validates explicit --zone-id ownership, active status, and hostname match", async () => {
    const client = makeMockClient({
      getZone: async () => ({ id: ZONE_ROOT, name: "example.com", status: "active", account: { id: ACCOUNT_A } }),
    });
    expect(
      await resolveZone({ client, accountId: ACCOUNT_A, hostname: "audio.example.com", zoneId: ZONE_ROOT }),
    ).toEqual({ id: ZONE_ROOT, name: "example.com" });

    await expect(
      resolveZone({
        client: makeMockClient({
          getZone: async () => ({ id: ZONE_ROOT, name: "example.com", status: "active", account: { id: ACCOUNT_B } }),
        }),
        accountId: ACCOUNT_A,
        hostname: "audio.example.com",
        zoneId: ZONE_ROOT,
      }),
    ).rejects.toThrow(/belongs to account/);

    await expect(
      resolveZone({
        client: makeMockClient({
          getZone: async () => ({ id: ZONE_ROOT, name: "example.com", status: "pending", account: { id: ACCOUNT_A } }),
        }),
        accountId: ACCOUNT_A,
        hostname: "audio.example.com",
        zoneId: ZONE_ROOT,
      }),
    ).rejects.toThrow(/status "pending"/);

    await expect(
      resolveZone({ client, accountId: ACCOUNT_A, hostname: "audio.other.org", zoneId: ZONE_ROOT }),
    ).rejects.toThrow(/does not belong to specified zone/);
  });

  test("formats actionable Cloudflare permission checklist on 403", async () => {
    const client = makeMockClient({
      listZones: async () => {
        throw new Error("cf zones list failed (exit 1): 403 Forbidden (10000 Authentication error)");
      },
    });
    await expect(
      resolveZone({ client, accountId: ACCOUNT_A, hostname: "podcasts.example.com" }),
    ).rejects.toThrow(/Zone: Read/);
    expect(customDomainPermissionsGuidance(ACCOUNT_A, "example.com")).toContain("DNS: Read");
    expect(customDomainPermissionsGuidance(ACCOUNT_A, "example.com")).toContain("Cache Settings: Edit");
    expect(customDomainPermissionsGuidance(ACCOUNT_A, "example.com")).toContain("Account API Tokens: Edit");
  });
});

describe("assertNoCustomDomainChange", () => {
  const target = normalizeCustomDomain("podcasts.example.com");

  test("allows fresh attach and idempotent re-run on the same hostname", () => {
    expect(
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime(),
        deliveryRuntime: makeRuntime(),
        attachedDomains: [],
      }),
    ).toEqual({ r2DomainAction: "attach" });

    expect(
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime({ customDeliveryBase: "https://podcasts.example.com" }),
        deliveryRuntime: makeRuntime({ customDeliveryBase: "https://podcasts.example.com" }),
        attachedDomains: [{ domain: "podcasts.example.com", enabled: true }],
      }),
    ).toEqual({ r2DomainAction: "already-attached" });
  });

  test("blocks switching from a different Worker CUSTOM_DELIVERY_BASE or attached R2 domain", () => {
    expect(() =>
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime({ customDeliveryBase: "https://old.example.com" }),
        deliveryRuntime: makeRuntime(),
        attachedDomains: [],
      }),
    ).toThrow(/Refusing to change configured custom domain/);

    expect(() =>
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime(),
        deliveryRuntime: makeRuntime({ customDeliveryBase: "https://old.example.com" }),
        attachedDomains: [],
      }),
    ).toThrow(/Refusing to change configured custom domain/);

    expect(() =>
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime(),
        deliveryRuntime: makeRuntime(),
        attachedDomains: [{ domain: "old.example.com", enabled: true }],
      }),
    ).toThrow(/different custom domain "old.example.com"/);

    expect(() =>
      assertNoCustomDomainChange({
        target,
        deliveryBucket: "pod-d",
        managementRuntime: makeRuntime(),
        deliveryRuntime: makeRuntime(),
        attachedDomains: [{ domain: "podcasts.example.com", enabled: false }],
      }),
    ).toThrow(/public access disabled/);
  });
});

describe("Cache Rule inspection and single-rule reconciliation", () => {
  const zone = { id: ZONE_ROOT, name: "example.com" };

  test("builds deterministic ref and matching Cache Rule payload", () => {
    expect(cacheRuleRef("my-pod-01")).toBe("podaerie_cache_my_pod_01");
    const desired = buildDesiredCacheRule("my-pod", "podcasts.example.com");
    expect(desired).toEqual({
      ref: "podaerie_cache_my_pod",
      description: "PodAerie delivery cache (podcasts.example.com)",
      enabled: true,
      expression: '(http.host eq "podcasts.example.com")',
      action: "set_cache_settings",
      action_parameters: {
        cache: true,
        edge_ttl: {
          mode: "respect_origin",
          status_code_ttl: [{ status_code_range: { from: 300, to: 599 }, value: -1 }],
        },
        browser_ttl: { mode: "respect_origin" },
      },
    });
    expect(cacheRuleMatches({ ...desired, id: "rule-1" }, desired)).toBe(true);
    expect(cacheRuleMatches({ ...desired, enabled: false }, desired)).toBe(false);
  });

  test("plans create-entrypoint on confirmed 404 without existing cache ruleset", async () => {
    let createdRulesetBody: unknown;
    const client = makeMockClient({
      getZoneRulesetEntrypoint: async () => {
        throw new Error("404 Not Found");
      },
      listZoneRulesets: async () => [{ id: "other-rs", phase: "http_request_dynamic_redirect" }],
      createZoneRuleset: async (_zoneId, body) => {
        createdRulesetBody = body;
        return { id: "new-rs", ...body };
      },
    });

    const plan = await inspectCacheRule({
      client,
      accountId: ACCOUNT_A,
      zone,
      prefix: "pod",
      hostname: "podcasts.example.com",
    });
    expect(plan.action).toBe("create-entrypoint");

    await applyCacheRule({ client, accountId: ACCOUNT_A, zone, plan });
    expect(createdRulesetBody).toEqual({
      name: "PodAerie delivery cache",
      kind: "zone",
      phase: CACHE_RULESET_PHASE,
      rules: [plan.desiredRule],
    });
  });

  test("plans add-rule, noop, and update-rule without touching unrelated rules", async () => {
    const unrelated: CloudflareRulesetRule = {
      id: "rule-user",
      ref: "user_custom_rule",
      enabled: true,
      expression: '(http.host eq "blog.example.com")',
      action: "set_cache_settings",
    };

    // add-rule
    let addedRule: CloudflareRulesetRule | undefined;
    const addClient = makeMockClient({
      getZoneRulesetEntrypoint: async () => ({ id: "rs-1", phase: CACHE_RULESET_PHASE, rules: [unrelated] }),
      createZoneRulesetRule: async (_zoneId, rsId, rule) => {
        addedRule = rule;
        return { id: rsId, rules: [unrelated, rule] };
      },
    });
    const addPlan = await inspectCacheRule({
      client: addClient,
      accountId: ACCOUNT_A,
      zone,
      prefix: "pod",
      hostname: "podcasts.example.com",
    });
    expect(addPlan.action).toBe("add-rule");
    await applyCacheRule({ client: addClient, accountId: ACCOUNT_A, zone, plan: addPlan });
    expect(addedRule?.ref).toBe("podaerie_cache_pod");

    // noop
    const desired = buildDesiredCacheRule("pod", "podcasts.example.com");
    const noopClient = makeMockClient({
      getZoneRulesetEntrypoint: async () => ({
        id: "rs-1",
        phase: CACHE_RULESET_PHASE,
        rules: [unrelated, { ...desired, id: "rule-owned" }],
      }),
    });
    const noopPlan = await inspectCacheRule({
      client: noopClient,
      accountId: ACCOUNT_A,
      zone,
      prefix: "pod",
      hostname: "podcasts.example.com",
    });
    expect(noopPlan.action).toBe("noop");

    // update-rule when drifted
    let updatedCall: { rulesetId: string; ruleId: string; rule: CloudflareRulesetRule } | undefined;
    const updateClient = makeMockClient({
      getZoneRulesetEntrypoint: async () => ({
        id: "rs-1",
        phase: CACHE_RULESET_PHASE,
        rules: [
          unrelated,
          { ...desired, id: "rule-owned", action_parameters: { cache: true, edge_ttl: { mode: "respect_origin" } } },
        ],
      }),
      updateZoneRulesetRule: async (_zoneId, rulesetId, ruleId, rule) => {
        updatedCall = { rulesetId, ruleId, rule };
        return { id: rulesetId, rules: [unrelated, rule] };
      },
    });
    const updatePlan = await inspectCacheRule({
      client: updateClient,
      accountId: ACCOUNT_A,
      zone,
      prefix: "pod",
      hostname: "podcasts.example.com",
    });
    expect(updatePlan.action).toBe("update-rule");
    await applyCacheRule({ client: updateClient, accountId: ACCOUNT_A, zone, plan: updatePlan });
    expect(updatedCall).toEqual({ rulesetId: "rs-1", ruleId: "rule-owned", rule: desired });
  });

  test("aborts when Free-plan 10-rule capacity is full, duplicate ref exists, or permission is denied", async () => {
    const tenRules: CloudflareRulesetRule[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `r-${idx}`,
      ref: `other_${idx}`,
      enabled: true,
    }));
    await expect(
      inspectCacheRule({
        client: makeMockClient({
          getZoneRulesetEntrypoint: async () => ({ id: "rs-full", phase: CACHE_RULESET_PHASE, rules: tenRules }),
        }),
        accountId: ACCOUNT_A,
        zone,
        prefix: "pod",
        hostname: "podcasts.example.com",
      }),
    ).rejects.toThrow(/No free-plan Cache Rule slot available.*10\/10/);

    const duplicateRef = buildDesiredCacheRule("pod", "podcasts.example.com");
    await expect(
      inspectCacheRule({
        client: makeMockClient({
          getZoneRulesetEntrypoint: async () => ({
            id: "rs-dup",
            phase: CACHE_RULESET_PHASE,
            rules: [
              { ...duplicateRef, id: "r-1" },
              { ...duplicateRef, id: "r-2" },
            ],
          }),
        }),
        accountId: ACCOUNT_A,
        zone,
        prefix: "pod",
        hostname: "podcasts.example.com",
      }),
    ).rejects.toThrow(/Conflicting Cache Rules/);

    await expect(
      inspectCacheRule({
        client: makeMockClient({
          getZoneRulesetEntrypoint: async () => {
            throw new Error("403 Forbidden");
          },
        }),
        accountId: ACCOUNT_A,
        zone,
        prefix: "pod",
        hostname: "podcasts.example.com",
      }),
    ).rejects.toThrow(/Cache Settings: Edit/);
  });
});

describe("preflightCustomDomain and provisionCustomDomain", () => {
  const names = deriveResourceNames("pod");
  const target = normalizeCustomDomain("podcasts.example.com");

  test("resolves zone-scoped Cache Purge permission group and builds exact zone policy", () => {
    const groups: PermissionGroup[] = [
      { id: "wrong-scope", name: "Cache Purge", scopes: ["com.cloudflare.api.account"] },
      { id: "right-scope", name: "Cache Purge", scopes: ["com.cloudflare.api.account.zone"] },
    ];
    const id = resolveCachePurgePermissionGroupId(groups);
    expect(id).toBe("right-scope");
    expect(buildZonePurgeTokenPolicies(ZONE_ROOT, id)).toEqual([
      {
        effect: "allow",
        permission_groups: [{ id: "right-scope" }],
        resources: { [`com.cloudflare.api.account.zone.${ZONE_ROOT}`]: "*" },
      },
    ]);
  });

  test("aborts preflight on existing DNS record or missing DNS:Read permission", async () => {
    const conflictRecords: CloudflareDnsRecord[] = [
      { id: "dns-1", type: "CNAME", name: "podcasts.example.com", content: "old.hosting.example" },
    ];
    await expect(
      preflightCustomDomain({
        mode: "create",
        client: makeMockClient({ listDnsRecordsExact: async () => conflictRecords }),
        accountId: ACCOUNT_A,
        names,
        customDomain: target,
      }),
    ).rejects.toThrow(/DNS collision detected.*CNAME podcasts\.example\.com/s);

    await expect(
      preflightCustomDomain({
        mode: "create",
        client: makeMockClient({
          listDnsRecordsExact: async () => {
            throw new Error("403 Forbidden");
          },
        }),
        accountId: ACCOUNT_A,
        names,
        customDomain: target,
      }),
    ).rejects.toThrow(/DNS: Read/);
  });

  test("skips DNS check and preserves ZONE_PURGE_TOKEN on idempotent update", async () => {
    let dnsChecked = false;
    let permGroupsChecked = false;
    const desired = buildDesiredCacheRule("pod", "podcasts.example.com");

    const client = makeMockClient({
      listR2CustomDomains: async () => [{ domain: "podcasts.example.com", enabled: true, zoneId: ZONE_ROOT }],
      listDnsRecordsExact: async () => {
        dnsChecked = true;
        return [];
      },
      getZoneRulesetEntrypoint: async () => ({
        id: "rs-1",
        phase: CACHE_RULESET_PHASE,
        rules: [{ ...desired, id: "rule-1" }],
      }),
      listAccountTokenPermissionGroups: async () => {
        permGroupsChecked = true;
        return [];
      },
    });

    const plan = await preflightCustomDomain({
      mode: "update",
      client,
      accountId: ACCOUNT_A,
      names,
      customDomain: target,
      managementRuntime: makeRuntime({
        customDeliveryBase: "https://podcasts.example.com",
        customZoneId: ZONE_ROOT,
        hasZonePurgeToken: true,
      }),
      deliveryRuntime: makeRuntime({ customDeliveryBase: "https://podcasts.example.com" }),
    });

    expect(dnsChecked).toBe(false);
    expect(permGroupsChecked).toBe(false);
    expect(plan.r2DomainAction).toBe("already-attached");
    expect(plan.dnsCheck).toBe("skipped-attached");
    expect(plan.cacheRule.action).toBe("noop");
    expect(plan.purgeTokenAction).toBe("preserve");

    const result = await provisionCustomDomain({
      client,
      accountId: ACCOUNT_A,
      names,
      plan,
      log: () => {},
    });
    expect(result.zonePurgeToken).toBeUndefined();
    expect(result.r2DomainActive).toBe(true);
  });

  test("attaches R2 domain, polls bounded window with warning on timeout, creates Cache Rule and zone token", async () => {
    let pollCount = 0;
    let clock = 0;
    let tokenPolicies: AccountTokenPolicy[] | undefined;
    const logs: string[] = [];

    const client = makeMockClient({
      getR2CustomDomain: async (_bucket, domain) => {
        pollCount++;
        return {
          domain,
          enabled: true,
          status: { ownership: "pending", ssl: "initializing" },
        };
      },
      createAccountToken: async (name, policies) => {
        tokenPolicies = policies;
        return { id: "tok-purge", value: "zone-purge-secret-xyz", name };
      },
    });

    const plan = await preflightCustomDomain({
      mode: "create",
      client,
      accountId: ACCOUNT_A,
      names,
      customDomain: target,
    });

    const result = await provisionCustomDomain({
      client,
      accountId: ACCOUNT_A,
      names,
      plan,
      log: (msg) => logs.push(msg),
      pollTimeoutMs: 10_000,
      pollIntervalMs: 5_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    expect(pollCount).toBe(3); // t=0, t=5000, t=10000
    expect(result.r2DomainActive).toBe(false);
    expect(result.zonePurgeToken).toBe("zone-purge-secret-xyz");
    expect(tokenPolicies).toEqual([
      {
        effect: "allow",
        permission_groups: [{ id: "pg-cache-purge-zone" }],
        resources: { [`com.cloudflare.api.account.zone.${ZONE_ROOT}`]: "*" },
      },
    ]);
    expect(logs.join("\n")).toContain("Warning: R2 custom domain podcasts.example.com is still activating");
  });

  test("stops polling as soon as R2 custom domain becomes active", async () => {
    let polls = 0;
    const client = makeMockClient({
      getR2CustomDomain: async (_bucket, domain) => {
        polls++;
        return {
          domain,
          enabled: true,
          status: polls === 1
            ? { ownership: "pending", ssl: "initializing" }
            : { ownership: "active", ssl: "active" },
        };
      },
    });
    const plan = await preflightCustomDomain({
      mode: "create",
      client,
      accountId: ACCOUNT_A,
      names,
      customDomain: target,
    });
    const result = await provisionCustomDomain({
      client,
      accountId: ACCOUNT_A,
      names,
      plan,
      log: () => {},
      pollTimeoutMs: 60_000,
      pollIntervalMs: 0,
    });
    expect(polls).toBe(2);
    expect(result.r2DomainActive).toBe(true);
  });
});
