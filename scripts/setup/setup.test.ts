import { afterEach, describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as agents from "../../packages/cli/src/agents";
import * as gitignore from "../../packages/cli/src/gitignore";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig, readSecrets, setSecret } from "../../packages/cli/src/config";
import {
  deriveResourceNames,
  formatDryRunPlan,
  normalizeCustomDomain,
  parseArgs,
  SetupUsageError,
  validatePrefix,
  validateZoneId,
} from "../../packages/cli/src/setup/args";
import {
  buildRoleOutputConfig,
  isNodeVersionSupported,
  loadPrebuiltManifest,
  resolveWorkersDir,
} from "../../packages/cli/src/setup/build-output";
import {
  buildIncompleteMultipartLifecycleRules,
  checkCfPrerequisite,
  CloudflareClient,
  defaultCommandRunner,
  extractWorkerOrigin,
  parseWorkerRuntimeBindings,
  REPO_ROOT,
  resolveCfExecutable,
  verifyManagementAuth,
  type CommandRunner,
} from "../../packages/cli/src/setup/cloudflare";
import {
  buildCliTokenPolicies,
  buildCopierTokenPolicies,
  deriveR2SecretAccessKey,
  provisionR2Credentials,
  redactSecrets,
  resolveR2PermissionGroupIds,
} from "../../packages/cli/src/setup/r2-tokens";
import { runSetup } from "../../packages/cli/src/setup/index";
import {
  buildManifest,
  formatSetupSummary,
  manifestPath,
  readInstallationManifest,
  writeInstallationManifest,
  type InstallationManifest,
} from "../../packages/cli/src/setup/workspace";

async function readStagedBuildOutput(stagingDir: string): Promise<Record<string, unknown>> {
  expect(existsSync(join(stagingDir, "node_modules"))).toBe(false);
  expect(existsSync(join(stagingDir, "cloudflare.config.ts"))).toBe(false);
  const workerConfig = JSON.parse(
    await readFile(join(stagingDir, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8"),
  ) as {
    name: string;
    manifest: { mainModule: string };
    env: Record<string, { type: string; value?: string; name?: string; worker?: string; destinationAddress?: string }>;
  };
  const mainModule = workerConfig.manifest.mainModule;
  expect(existsSync(join(stagingDir, ".cloudflare/output/v1/workers/default/bundle", mainModule))).toBe(true);
  const role = mainModule.replace(/\.mjs$/, "");
  const env = workerConfig.env ?? {};
  return {
    role,
    managementWorker: role === "management" ? workerConfig.name : env.ROUTING?.worker,
    deliveryWorker: role === "placeholder" || role === "delivery" ? workerConfig.name : env.DELIVERY_SERVICE?.worker,
    copierWorker: role === "copier" ? workerConfig.name : env.COPIER?.worker,
    deliveryBase: env.DELIVERY_BASE?.value ?? "",
    customDeliveryBase: env.CUSTOM_DELIVERY_BASE?.value ?? "",
    customZoneId: env.CUSTOM_ZONE_ID?.value ?? "",
    emailFrom: env.EMAIL_FROM?.value ?? "",
    emailTo: env.EMAIL_TO?.value ?? "",
    includeZonePurgeToken: env.ZONE_PURGE_TOKEN?.type === "secret",
    emailDestination: env.EMAIL?.destinationAddress,
  };
}

const ACCOUNT_A = "0123456789abcdef0123456789abcdef";
const ACCOUNT_B = "fedcba9876543210fedcba9876543210";

const tempDirs: string[] = [];
async function makeTempDir(prefix = "podaerie-setup-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("setup args & prefix validation", () => {
  test("validates prefixes and derives resource names within 63-char Cloudflare limit", () => {
    expect(validatePrefix("a")).toBe("a");
    expect(validatePrefix("my-podcast-01")).toBe("my-podcast-01");
    expect(validatePrefix("a".repeat(61))).toBe("a".repeat(61));

    const names = deriveResourceNames("my-show");
    expect(names).toEqual({
      prefix: "my-show",
      managementWorker: "my-show-m",
      deliveryWorker: "my-show-d",
      copierWorker: "my-show-c",
      managementBucket: "my-show-m",
      deliveryBucket: "my-show-d",
    });

    for (const bad of ["", "MyShow", "-leading", "trailing-", "has_underscore", "has.dot", "a".repeat(62)]) {
      expect(() => validatePrefix(bad)).toThrow(SetupUsageError);
    }
  });

  test("parses flags and rejects invalid flag combinations", () => {
    const opts = parseArgs([
      "--prefix",
      "pod-prod",
      "--account-id",
      ACCOUNT_A,
      "--workspace",
      "/tmp/ws",
      "--manual-r2-keys",
      "--dry-run",
      "--force",
    ]);
    expect(opts.mode).toBe("create");
    expect(opts.prefix).toBe("pod-prod");
    expect(opts.accountId).toBe(ACCOUNT_A);
    expect(opts.workspace).toBe("/tmp/ws");
    expect(opts.manualR2Keys).toBe(true);
    expect(opts.dryRun).toBe(true);
    expect(opts.force).toBe(true);

    expect(() => parseArgs(["--update", "--manual-r2-keys"])).toThrow(SetupUsageError);
    expect(() => parseArgs(["--account-id", "not-hex"])).toThrow(SetupUsageError);
    expect(() => parseArgs(["--unknown"])).toThrow(SetupUsageError);
    expect(() => parseArgs(["--prefix"])).toThrow(SetupUsageError);
  });

  test("--help exits 0 without invoking Cloudflare", async () => {
    const logs: string[] = [];
    const code = await runSetup(["--help"], {
      log: (msg) => logs.push(msg),
      errorLog: () => {},
    });
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("Usage: podaerie setup");
    expect(logs.join("\n")).toContain("--custom-domain");
    expect(logs.join("\n")).toContain("--zone-id");
  });

  test("validates and normalizes --custom-domain and --zone-id", () => {
    expect(normalizeCustomDomain("Podcasts.Example.COM")).toEqual({
      hostname: "podcasts.example.com",
      origin: "https://podcasts.example.com",
    });
    expect(normalizeCustomDomain("https://Podcasts.Example.com")).toEqual({
      hostname: "podcasts.example.com",
      origin: "https://podcasts.example.com",
    });
    expect(normalizeCustomDomain("HTTPS://audio.sub.example.co.jp/")).toEqual({
      hostname: "audio.sub.example.co.jp",
      origin: "https://audio.sub.example.co.jp",
    });

    const invalidHosts = [
      "",
      "   ",
      "localhost",
      "http://podcasts.example.com",
      "ftp://podcasts.example.com",
      "podcasts.example.com/feed.xml",
      "https://podcasts.example.com/path",
      "https://podcasts.example.com//",
      "podcasts.example.com?foo=bar",
      "podcasts.example.com#section",
      "podcasts.example.com:443",
      "https://podcasts.example.com:8443",
      "user:pass@podcasts.example.com",
      "https://user@podcasts.example.com",
      "*.example.com",
      "192.0.2.1",
      "[::1]",
      "pod-d.my-acct.workers.dev",
      "workers.dev",
      "pub-123.r2.dev",
      "r2.dev",
      "-bad.example.com",
      "bad-.example.com",
      "bad_host.example.com",
      "podcasts.example.com.",
    ];
    for (const bad of invalidHosts) {
      expect(() => normalizeCustomDomain(bad)).toThrow(SetupUsageError);
    }

    const validZone = "abcdef0123456789abcdef0123456789";
    expect(validateZoneId(validZone)).toBe(validZone);
    expect(() => validateZoneId("ABCDEF0123456789ABCDEF0123456789")).toThrow(SetupUsageError);
    expect(() => validateZoneId("too-short")).toThrow(SetupUsageError);

    const parsed = parseArgs(["--prefix", "pod", "--custom-domain", "https://Audio.Example.com/", "--zone-id", validZone]);
    expect(parsed.customDomain).toEqual({
      hostname: "audio.example.com",
      origin: "https://audio.example.com",
    });
    expect(parsed.zoneId).toBe(validZone);

    expect(() => parseArgs(["--zone-id", validZone])).toThrow(SetupUsageError);
  });

  test("formats dry-run plan with custom domain sections for create and update modes", () => {
    const names = deriveResourceNames("pod");
    const createOut = formatDryRunPlan({
      mode: "create",
      accountId: ACCOUNT_A,
      accountName: "Test Account",
      names,
      workspace: "/tmp/ws",
      credentialMode: "auto",
      credentialsPath: "/tmp/creds.toml",
      customDomain: {
        hostname: "podcasts.example.com",
        origin: "https://podcasts.example.com",
        zoneId: "abcdef0123456789abcdef0123456789",
        zoneName: "example.com",
        r2DomainAction: "attach",
        dnsCheck: "clear",
        cacheRuleAction: "create-entrypoint",
        cacheRuleRef: "podaerie_cache_pod",
        purgeTokenAction: "create",
      },
    });
    expect(createOut).toContain("Custom domain:     https://podcasts.example.com");
    expect(createOut).toContain("abcdef0123456789abcdef0123456789 (example.com)");
    expect(createOut).toContain("DNS preflight:     clear");
    expect(createOut).toContain("attach podcasts.example.com to pod-d (enabled, min TLS 1.2)");
    expect(createOut).toContain("create zone http_request_cache_settings entrypoint with rule podaerie_cache_pod");
    expect(createOut).toContain("create zone-scoped Cache Purge token (pod-zone-purge)");
    expect(createOut).toContain("podaerie delivery migrate --to https://podcasts.example.com");

    const updateOut = formatDryRunPlan({
      mode: "update",
      accountId: ACCOUNT_A,
      names,
      workspace: "/tmp/ws",
      credentialMode: "preserve",
      credentialsPath: "/tmp/creds.toml",
      customDomain: {
        hostname: "podcasts.example.com",
        origin: "https://podcasts.example.com",
        zoneId: "abcdef0123456789abcdef0123456789",
        r2DomainAction: "already-attached",
        dnsCheck: "skipped-attached",
        cacheRuleAction: "noop",
        cacheRuleRef: "podaerie_cache_pod",
        purgeTokenAction: "preserve",
      },
    });
    expect(updateOut).toContain("already attached to pod-d (idempotent)");
    expect(updateOut).toContain("already up to date (podaerie_cache_pod)");
    expect(updateOut).toContain("preserve existing management Worker secret");
  });

  test("usage error returns exit code 2", async () => {
    const errors: string[] = [];
    const code = await runSetup(["--prefix", "BAD_PREFIX"], {
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });
    expect(code).toBe(2);
    expect(errors.join("\n")).toContain("Invalid prefix");
  });
});

describe("R2 token policies, SHA-256 derivation, and manual fallback", () => {
  const perms = [
    { id: "perm-read-id", name: "Workers R2 Storage Bucket Item Read" },
    { id: "perm-write-id", name: "Workers R2 Storage Bucket Item Write" },
    { id: "perm-other", name: "Workers Scripts Write" },
  ];

  test("resolves permission groups and constructs least-privilege bucket policies", () => {
    const ids = resolveR2PermissionGroupIds(perms);
    expect(ids).toEqual({ readId: "perm-read-id", writeId: "perm-write-id" });

    const cliPolicies = buildCliTokenPolicies(ACCOUNT_A, "pod-m", ids);
    expect(cliPolicies).toEqual([
      {
        effect: "allow",
        permission_groups: [{ id: "perm-read-id" }, { id: "perm-write-id" }],
        resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT_A}_default_pod-m`]: "*" },
      },
    ]);

    const copierPolicies = buildCopierTokenPolicies(ACCOUNT_A, "pod-m", "pod-d", ids);
    expect(copierPolicies).toEqual([
      {
        effect: "allow",
        permission_groups: [{ id: "perm-read-id" }],
        resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT_A}_default_pod-m`]: "*" },
      },
      {
        effect: "allow",
        permission_groups: [{ id: "perm-read-id" }, { id: "perm-write-id" }],
        resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT_A}_default_pod-d`]: "*" },
      },
    ]);
  });

  test("derives R2 Secret Access Key as lowercase hex SHA-256 of token value", () => {
    const rawValue = "cf-secret-token-value-12345";
    const expected = createHash("sha256").update(rawValue, "utf8").digest("hex");
    expect(deriveR2SecretAccessKey(rawValue)).toBe(expected);
  });

  test("falls back to manual R2 credentials on permission error", async () => {
    const logs: string[] = [];
    const names = deriveResourceNames("pod");
    const bundle = await provisionR2Credentials({
      accountId: ACCOUNT_A,
      names,
      manualR2Keys: false,
      provisioner: {
        listAccountTokenPermissionGroups: async () => {
          throw new Error("cf accounts tokens permission-groups failed (exit 1): [9109] Unauthorized to access requested resource (403 Forbidden)");
        },
        createAccountToken: async () => {
          throw new Error("should not be called");
        },
      },
      env: {
        PODAERIE_CLI_R2_ACCESS_KEY_ID: "manual-cli-id",
        PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "manual-cli-secret",
        PODAERIE_WORKER_R2_ACCESS_KEY_ID: "manual-copier-id",
        PODAERIE_WORKER_R2_SECRET_ACCESS_KEY: "manual-copier-secret",
      },
      log: (msg) => logs.push(msg),
    });
    expect(bundle.mode).toBe("manual");
    expect(bundle.cli).toEqual({ accessKeyId: "manual-cli-id", secretAccessKey: "manual-cli-secret" });
    expect(bundle.copier).toEqual({ accessKeyId: "manual-copier-id", secretAccessKey: "manual-copier-secret" });
    expect(logs.join("\n")).toContain("Falling back to manual R2 credentials");
  });

  test("redacts sensitive values from error text", () => {
    expect(redactSecrets("Bearer super-secret-admin-token leaked", ["super-secret-admin-token"])).toBe(
      "Bearer [REDACTED] leaked",
    );
  });
});

describe("Cloudflare preflight, lifecycle, and wrangler config parity", () => {
  test("auto-selects single account and rejects ambiguous multi-account without --account-id", async () => {
    const singleClient = new CloudflareClient({
      cfBin: "cf",
      runner: async () => ({
        code: 0,
        stdout: JSON.stringify({
          authenticated: true,
          tokenValid: true,
          accounts: [{ id: ACCOUNT_A, name: "Personal" }],
        }),
        stderr: "",
      }),
    });
    expect(await singleClient.resolveAccount()).toEqual({ accountId: ACCOUNT_A, accountName: "Personal" });

    const multiClient = new CloudflareClient({
      cfBin: "cf",
      runner: async () => ({
        code: 0,
        stdout: JSON.stringify({
          authenticated: true,
          tokenValid: true,
          accounts: [
            { id: ACCOUNT_A, name: "Personal" },
            { id: ACCOUNT_B, name: "Work" },
          ],
        }),
        stderr: "",
      }),
    });
    await expect(multiClient.resolveAccount()).rejects.toThrow(/Multiple Cloudflare accounts/);
    expect(await multiClient.resolveAccount(ACCOUNT_B)).toEqual({ accountId: ACCOUNT_B, accountName: "Work" });
  });

  test("builds 7-day incomplete-multipart lifecycle payload and verifies r2.dev disabled", async () => {
    expect(buildIncompleteMultipartLifecycleRules(7)).toEqual([
      {
        id: "abort-incomplete-multipart-7d",
        enabled: true,
        conditions: { prefix: "" },
        abortMultipartUploadsTransition: {
          condition: { maxAge: 604800, type: "Age" },
        },
      },
    ]);

    const enabledClient = new CloudflareClient({
      cfBin: "cf",
      runner: async () => ({ code: 0, stdout: JSON.stringify({ enabled: true }), stderr: "" }),
    });
    await expect(enabledClient.verifyR2ManagedDomainDisabled("pod-m")).rejects.toThrow(/r2\.dev public access enabled/);
  });

  test("extracts worker origin and parses deployed runtime bindings", () => {
    expect(extractWorkerOrigin("Deployed https://pod-d.my-sub.workers.dev successfully", "pod-d")).toBe(
      "https://pod-d.my-sub.workers.dev",
    );

    const parsed = parseWorkerRuntimeBindings({
      resources: {
        bindings: [
          { name: "DELIVERY_BASE", type: "plain_text", text: "https://pod-d.my-sub.workers.dev" },
          { name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://podcasts.example.com" },
          { name: "CUSTOM_ZONE_ID", type: "plain_text", text: "zone123" },
          { name: "EMAIL_FROM", type: "plain_text", text: "noreply@example.com" },
          { name: "EMAIL_TO", type: "plain_text", text: "admin@example.com" },
          { name: "ZONE_PURGE_TOKEN", type: "secret_text" },
          { name: "EMAIL", type: "send_email", destination_address: "admin@example.com" },
        ],
      },
    });
    expect(parsed).toEqual({
      deliveryBase: "https://pod-d.my-sub.workers.dev",
      customDeliveryBase: "https://podcasts.example.com",
      customZoneId: "zone123",
      emailFrom: "noreply@example.com",
      emailTo: "admin@example.com",
      hasZonePurgeToken: true,
      emailDestination: "admin@example.com",
    });
  });

  test("verifies 401 unauthenticated and 200 authenticated management checks with protocol header", async () => {
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (!target.endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.Authorization !== "Bearer valid-tok") return new Response("unauthorized", { status: 401 });
      if (headers["PodAerie-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    await verifyManagementAuth("https://pod-m.sub.workers.dev", "valid-tok", fakeFetch);
    await expect(verifyManagementAuth("https://pod-m.sub.workers.dev", "wrong", fakeFetch)).rejects.toThrow(
      /expected 200/,
    );
  });

  test("retries transient HTTP 404 route propagation responses during verifyManagementAuth", async () => {
    let calls = 0;
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls++;
      const headers = init?.headers as Record<string, string> | undefined;
      // Simulate edge propagation: 1st unauth=404, 2nd unauth=401 & auth=404 (placeholder), 3rd both succeed
      if (calls === 1) return new Response("placeholder", { status: 404 });
      if (!headers?.Authorization) return new Response("unauthorized", { status: 401 });
      if (calls === 3) return new Response("placeholder", { status: 404 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    await verifyManagementAuth("https://pod-m.sub.workers.dev", "valid-tok", fakeFetch, {
      maxAttempts: 5,
      retryDelayMs: 0,
    });
    expect(calls).toBe(5);

    // Non-transient security failure (HTTP 200 unauthenticated) must fail immediately without retrying
    let exposedCalls = 0;
    const exposedFetch = (async () => {
      exposedCalls++;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    await expect(
      verifyManagementAuth("https://pod-m.sub.workers.dev", "valid-tok", exposedFetch, {
        maxAttempts: 5,
        retryDelayMs: 0,
      }),
    ).rejects.toThrow(/expected 401/);
    expect(exposedCalls).toBe(1);
  });

  test("prebuilt Worker manifest and Build Output generator stay in parity with all three wrangler*.jsonc files", async () => {
    const manifest = await loadPrebuiltManifest(resolveWorkersDir());
    const mgmt = JSON.parse(await readFile(join(REPO_ROOT, "packages/worker/wrangler.jsonc"), "utf8"));
    const copier = JSON.parse(await readFile(join(REPO_ROOT, "packages/worker/wrangler.copier.jsonc"), "utf8"));
    const delivery = JSON.parse(await readFile(join(REPO_ROOT, "packages/delivery/wrangler.jsonc"), "utf8"));

    expect(manifest.roles.management.compatibilityDate).toBe(mgmt.compatibility_date);
    expect(manifest.roles.management.exports).toEqual(expect.arrayContaining(["default", "ShowDO", "Notifier", "Routing"]));
    expect(manifest.roles.copier.compatibilityDate).toBe(copier.compatibility_date);
    expect(manifest.roles.delivery.compatibilityDate).toBe(delivery.compatibility_date);

    const names = deriveResourceNames("parity");
    const runtime = {
      deliveryBase: "https://parity-d.acct.workers.dev",
      customDeliveryBase: "https://podcasts.example.com",
      customZoneId: "11111111111111111111111111111111",
      emailFrom: "from@example.com",
      emailTo: "to@example.com",
      hasZonePurgeToken: true,
      emailDestination: "to@example.com",
    };

    const mgmtOut = buildRoleOutputConfig({ role: "management", manifest, accountId: ACCOUNT_A, names, runtime }).workerConfig as {
      env: Record<string, unknown>;
      exports: Record<string, { type: string; storage: string }>;
    };
    for (const key of Object.keys(mgmt.vars)) expect(mgmtOut.env).toHaveProperty(key);
    for (const key of mgmt.secrets.required) expect(mgmtOut.env[key]).toEqual({ type: "secret" });
    for (const r2 of mgmt.r2_buckets) expect(mgmtOut.env[r2.binding]).toMatchObject({ type: "r2" });
    for (const svc of mgmt.services) expect(mgmtOut.env[svc.binding]).toMatchObject({ type: "worker" });
    for (const dob of mgmt.durable_objects.bindings) expect(mgmtOut.env[dob.name]).toMatchObject({ type: "durable-object" });
    expect(mgmtOut.exports.ShowDO).toEqual({ type: "durable-object", storage: "sqlite" });
    expect(mgmtOut.env.ZONE_PURGE_TOKEN).toEqual({ type: "secret" });
    expect(mgmtOut.env.EMAIL).toEqual({ type: "send-email", destinationAddress: "to@example.com" });

    const copierOut = buildRoleOutputConfig({ role: "copier", manifest, accountId: ACCOUNT_A, names, runtime }).workerConfig as {
      env: Record<string, unknown>;
      workersDev: boolean;
    };
    for (const key of Object.keys(copier.vars)) expect(copierOut.env).toHaveProperty(key);
    for (const key of copier.secrets.required) expect(copierOut.env[key]).toEqual({ type: "secret" });
    expect(copierOut.workersDev).toBe(false);

    const deliveryOut = buildRoleOutputConfig({ role: "delivery", manifest, accountId: ACCOUNT_A, names, runtime }).workerConfig as {
      env: Record<string, unknown>;
      cache: { enabled: boolean };
    };
    for (const key of Object.keys(delivery.vars)) expect(deliveryOut.env).toHaveProperty(key);
    for (const r2 of delivery.r2_buckets) expect(deliveryOut.env[r2.binding]).toMatchObject({ type: "r2" });
    for (const svc of delivery.services) expect(deliveryOut.env[svc.binding]).toMatchObject({ type: "worker" });
    expect(deliveryOut.cache).toEqual({ enabled: true });
  });

  test("invokes cf CLI with exact arguments for zones, DNS, R2 custom domains, and rulesets", async () => {
    const seen: string[][] = [];
    const zoneId = "11111111111111111111111111111111";
    const client = new CloudflareClient({
      cfBin: "cf",
      accountId: ACCOUNT_A,
      runner: async (args) => {
        const cfArgs = args.slice(1);
        seen.push(cfArgs);
        const key = cfArgs.slice(0, 4).join(" ");
        if (key.startsWith("zones list")) {
          return { code: 0, stdout: JSON.stringify([{ id: zoneId, name: "example.com", status: "active" }]), stderr: "" };
        }
        if (key.startsWith("zones get")) {
          return { code: 0, stdout: JSON.stringify({ id: zoneId, name: "example.com", status: "active", account: { id: ACCOUNT_A } }), stderr: "" };
        }
        if (key.startsWith("dns records list")) {
          return { code: 0, stdout: JSON.stringify([{ id: "rec-1", type: "CNAME", name: "podcasts.example.com" }]), stderr: "" };
        }
        if (cfArgs.slice(0, 5).join(" ") === "r2 buckets domains custom list") {
          return { code: 0, stdout: JSON.stringify({ domains: [{ domain: "podcasts.example.com", enabled: true, zoneId }] }), stderr: "" };
        }
        if (cfArgs.slice(0, 5).join(" ") === "r2 buckets domains custom create") {
          return { code: 0, stdout: JSON.stringify({ domain: "podcasts.example.com", enabled: true, zoneId, minTLS: "1.2" }), stderr: "" };
        }
        if (cfArgs.slice(0, 5).join(" ") === "r2 buckets domains custom get") {
          return { code: 0, stdout: JSON.stringify({ domain: "podcasts.example.com", enabled: true, status: { ownership: "active", ssl: "active" } }), stderr: "" };
        }
        if (key.startsWith("rulesets entrypoint get")) {
          return { code: 0, stdout: JSON.stringify({ id: "rs-1", phase: "http_request_cache_settings", rules: [] }), stderr: "" };
        }
        if (key.startsWith("rulesets list")) {
          return { code: 0, stdout: JSON.stringify([{ id: "rs-1", phase: "http_request_cache_settings" }]), stderr: "" };
        }
        if (key.startsWith("rulesets create")) {
          return { code: 0, stdout: JSON.stringify({ id: "rs-new", phase: "http_request_cache_settings", rules: [] }), stderr: "" };
        }
        if (key.startsWith("rulesets rules create")) {
          return { code: 0, stdout: JSON.stringify({ id: "rs-1", rules: [{ id: "rule-1", ref: "podaerie_cache_pod" }] }), stderr: "" };
        }
        if (key.startsWith("rulesets rules update")) {
          return { code: 0, stdout: JSON.stringify({ id: "rs-1", rules: [{ id: "rule-1", ref: "podaerie_cache_pod" }] }), stderr: "" };
        }
        throw new Error(`Unexpected cf args: ${cfArgs.join(" ")}`);
      },
    });

    expect(await client.listZones(ACCOUNT_A)).toEqual([{ id: zoneId, name: "example.com", status: "active" }]);
    expect((await client.getZone(zoneId)).name).toBe("example.com");
    expect(await client.listDnsRecordsExact(zoneId, "podcasts.example.com")).toEqual([
      { id: "rec-1", type: "CNAME", name: "podcasts.example.com" },
    ]);
    expect(await client.listR2CustomDomains("pod-d")).toEqual([
      { domain: "podcasts.example.com", enabled: true, zoneId },
    ]);
    expect(await client.createR2CustomDomain({ bucketName: "pod-d", domain: "podcasts.example.com", zoneId })).toMatchObject({
      domain: "podcasts.example.com",
      enabled: true,
      minTLS: "1.2",
    });
    expect(await client.getR2CustomDomain("pod-d", "podcasts.example.com")).toMatchObject({
      status: { ownership: "active", ssl: "active" },
    });
    expect((await client.getZoneRulesetEntrypoint(zoneId, "http_request_cache_settings")).id).toBe("rs-1");
    expect((await client.listZoneRulesets(zoneId)).length).toBe(1);
    expect((await client.createZoneRuleset(zoneId, { name: "PodAerie", kind: "zone", phase: "http_request_cache_settings", rules: [] })).id).toBe("rs-new");
    expect((await client.createZoneRulesetRule(zoneId, "rs-1", { ref: "podaerie_cache_pod" })).id).toBe("rs-1");
    expect((await client.updateZoneRulesetRule(zoneId, "rs-1", "rule-1", { ref: "podaerie_cache_pod" })).id).toBe("rs-1");

    expect(seen).toEqual([
      ["zones", "list", "--account-id", ACCOUNT_A, "--status", "active", "--per-page", "50", "--page", "1"],
      ["zones", "get", "--zone", zoneId],
      ["dns", "records", "list", "--zone", zoneId, "--name-exact", "podcasts.example.com"],
      ["r2", "buckets", "domains", "custom", "list", "--bucket-name", "pod-d"],
      ["r2", "buckets", "domains", "custom", "create", "pod-d", "--domain", "podcasts.example.com", "--zone-id", zoneId, "--enabled", "--min-tls", "1.2"],
      ["r2", "buckets", "domains", "custom", "get", "podcasts.example.com", "--bucket-name", "pod-d"],
      ["rulesets", "entrypoint", "get", "http_request_cache_settings", "--zone", zoneId],
      ["rulesets", "list", "--zone", zoneId],
      ["rulesets", "create", "--zone", zoneId, "--body", JSON.stringify({ name: "PodAerie", kind: "zone", phase: "http_request_cache_settings", rules: [] })],
      ["rulesets", "rules", "create", "rs-1", "--zone", zoneId, "--body", JSON.stringify({ ref: "podaerie_cache_pod" })],
      ["rulesets", "rules", "update", "rule-1", "--ruleset-id", "rs-1", "--zone", zoneId, "--body", JSON.stringify({ ref: "podaerie_cache_pod" })],
    ]);
  });

  test("deployCreate and deployUpdate inject ZONE_PURGE_TOKEN only into management Worker and clean up secrets.json", async () => {
    const zoneId = "11111111111111111111111111111111";
    const observed: Array<{ role: string; runJson: Record<string, unknown>; secrets?: Record<string, string> }> = [];
    const stagingDirs: string[] = [];

    const client = new CloudflareClient({
      cfBin: "cf",
      retryDelayMs: 0,
      runner: async (args, opts) => {
        const cfArgs = args.slice(1);
        if (cfArgs[0] === "deploy" && !cfArgs.includes("--dry-run")) {
          stagingDirs.push(opts.cwd);
          const runJson = await readStagedBuildOutput(opts.cwd);
          let secrets: Record<string, string> | undefined;
          if (cfArgs.includes("--secrets-file")) {
            const s = await stat(join(opts.cwd, "secrets.json"));
            expect(s.mode & 0o777).toBe(0o600);
            secrets = JSON.parse(await readFile(join(opts.cwd, "secrets.json"), "utf8")) as Record<string, string>;
          }
          observed.push({ role: String(runJson.role), runJson, secrets });
          if (runJson.role === "placeholder" || runJson.role === "delivery") {
            return { code: 0, stdout: `https://${runJson.deliveryWorker}.acct.workers.dev`, stderr: "" };
          }
          if (runJson.role === "management") {
            return { code: 0, stdout: `https://${runJson.managementWorker}.acct.workers.dev`, stderr: "" };
          }
        }
        return { code: 0, stdout: "ok", stderr: "" };
      },
    });

    await client.deployCreate({
      accountId: ACCOUNT_A,
      names: deriveResourceNames("pod"),
      copierR2: { accessKeyId: "cid", secretAccessKey: "csec" },
      adminToken: "admin-tok",
      customDeliveryBase: "https://podcasts.example.com",
      customZoneId: zoneId,
      zonePurgeToken: "purge-tok-secret",
      log: () => {},
    });

    const createMgmt = observed.find((o) => o.role === "management")!;
    const createDelivery = observed.find((o) => o.role === "delivery")!;
    expect(createMgmt.runJson.customDeliveryBase).toBe("https://podcasts.example.com");
    expect(createMgmt.runJson.customZoneId).toBe(zoneId);
    expect(createMgmt.runJson.includeZonePurgeToken).toBe(true);
    expect(createMgmt.secrets).toEqual({ ADMIN_TOKEN: "admin-tok", ZONE_PURGE_TOKEN: "purge-tok-secret" });
    expect(createDelivery.runJson.customDeliveryBase).toBe("https://podcasts.example.com");
    expect(createDelivery.secrets).toBeUndefined();

    observed.length = 0;
    await client.deployUpdate({
      accountId: ACCOUNT_A,
      names: deriveResourceNames("pod"),
      managementRuntime: {
        deliveryBase: "https://pod-d.acct.workers.dev",
        customDeliveryBase: "https://podcasts.example.com",
        customZoneId: zoneId,
        emailFrom: "",
        emailTo: "",
        hasZonePurgeToken: false,
      },
      deliveryRuntime: {
        deliveryBase: "",
        customDeliveryBase: "",
        customZoneId: "",
        emailFrom: "",
        emailTo: "",
        hasZonePurgeToken: false,
      },
      zonePurgeToken: "purge-tok-update",
      log: () => {},
    });

    const updateCopier = observed.find((o) => o.role === "copier")!;
    const updateMgmt = observed.find((o) => o.role === "management")!;
    const updateDelivery = observed.find((o) => o.role === "delivery")!;
    expect(updateCopier.secrets).toBeUndefined();
    expect(updateMgmt.runJson.includeZonePurgeToken).toBe(true);
    expect(updateMgmt.secrets).toEqual({ ZONE_PURGE_TOKEN: "purge-tok-update" });
    expect(updateDelivery.runJson.customDeliveryBase).toBe("https://podcasts.example.com");
    expect(updateDelivery.secrets).toBeUndefined();

    for (const dir of stagingDirs) {
      await expect(stat(dir)).rejects.toThrow();
    }
  });
});

describe("end-to-end runSetup flows (dry-run, create, overwrite guard, update)", () => {
  function createMockEnvironment() {
    const calls: string[][] = [];
    const deployedRoles: Array<{ role: string; hasSecretsFile: boolean; secretsPresentAfter?: boolean; runJson: Record<string, unknown> }> = [];
    const existingWorkers = new Set<string>();
    const existingBuckets = new Set<string>();
    let failOnceWith10007 = true;

    const runner: CommandRunner = async (args, opts) => {
      const cfArgs = args.slice(1);
      calls.push(cfArgs);
      const joined = cfArgs.join(" ");

      if (joined.startsWith("auth whoami")) {
        return {
          code: 0,
          stdout: JSON.stringify({
            authenticated: true,
            tokenValid: true,
            accounts: [{ id: ACCOUNT_A, name: "Test Account" }],
          }),
          stderr: "",
        };
      }
      if (joined.startsWith("workers list")) {
        return {
          code: 0,
          stdout: JSON.stringify([...existingWorkers].map((name) => ({ name }))),
          stderr: "",
        };
      }
      if (joined.startsWith("durable-objects namespaces list")) {
        return { code: 0, stdout: "[]", stderr: "" };
      }
      if (joined.startsWith("r2 buckets list")) {
        return {
          code: 0,
          stdout: JSON.stringify({ buckets: [...existingBuckets].map((name) => ({ name })) }),
          stderr: "",
        };
      }
      if (joined.startsWith("r2 buckets create")) {
        const name = cfArgs[cfArgs.indexOf("--name") + 1]!;
        existingBuckets.add(name);
        return { code: 0, stdout: JSON.stringify({ name }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets domains managed get")) {
        return { code: 0, stdout: JSON.stringify({ enabled: false }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets lifecycle replace")) {
        return { code: 0, stdout: JSON.stringify({ success: true }), stderr: "" };
      }
      if (joined.startsWith("accounts tokens permission-groups list")) {
        return {
          code: 0,
          stdout: JSON.stringify([
            { id: "pg-r2-read", name: "Workers R2 Storage Bucket Item Read" },
            { id: "pg-r2-write", name: "Workers R2 Storage Bucket Item Write" },
          ]),
          stderr: "",
        };
      }
      if (joined.startsWith("accounts tokens create")) {
        const name = cfArgs[cfArgs.indexOf("--name") + 1]!;
        if (name.endsWith("-cli-r2")) {
          return { code: 0, stdout: JSON.stringify({ id: "cli-tok-id", value: "cli-raw-token-value-xyz" }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ id: "copier-tok-id", value: "copier-raw-token-value-xyz" }), stderr: "" };
      }
      if (joined.startsWith("workers versions get latest")) {
        const worker = cfArgs[cfArgs.indexOf("--worker") + 1]!;
        if (worker.endsWith("-m")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              resources: {
                bindings: [
                  { name: "DELIVERY_BASE", type: "plain_text", text: "https://my-pod-d.acct.workers.dev" },
                  { name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://audio.example.com" },
                  { name: "CUSTOM_ZONE_ID", type: "plain_text", text: "zone-abc" },
                  { name: "EMAIL_FROM", type: "plain_text", text: "from@example.com" },
                  { name: "EMAIL_TO", type: "plain_text", text: "to@example.com" },
                  { name: "ZONE_PURGE_TOKEN", type: "secret_text" },
                ],
              },
            }),
            stderr: "",
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({
            resources: {
              bindings: [{ name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://audio.example.com" }],
            },
          }),
          stderr: "",
        };
      }
      if (cfArgs[0] === "deploy") {
        const runJson = await readStagedBuildOutput(opts.cwd);
        const isDryRun = cfArgs.includes("--dry-run");
        const hasSecretsFile = cfArgs.includes("--secrets-file");
        if (!isDryRun) {
          if (runJson.role === "copier" && failOnceWith10007) {
            failOnceWith10007 = false;
            return { code: 1, stdout: "", stderr: "API error [10007]: worker not found yet" };
          }
          deployedRoles.push({ role: String(runJson.role), hasSecretsFile, runJson });
          if (runJson.role === "placeholder" || runJson.role === "delivery") {
            existingWorkers.add(String(runJson.deliveryWorker));
            return { code: 0, stdout: `https://${runJson.deliveryWorker}.acct.workers.dev`, stderr: "" };
          }
          if (runJson.role === "copier") {
            existingWorkers.add(String(runJson.copierWorker));
            return { code: 0, stdout: "ok", stderr: "" };
          }
          if (runJson.role === "management") {
            existingWorkers.add(String(runJson.managementWorker));
            return { code: 0, stdout: `https://${runJson.managementWorker}.acct.workers.dev`, stderr: "" };
          }
        }
        return { code: 0, stdout: "dry-run ok", stderr: "" };
      }

      throw new Error(`Unexpected cf command in mock: ${joined}`);
    };

    return { calls, deployedRoles, existingWorkers, existingBuckets, runner };
  }

  test("--dry-run performs zero mutations and writes no local files", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const mock = createMockEnvironment();
    const logs: string[] = [];

    const code = await runSetup(["--prefix", "my-pod", "--workspace", workspace, "--dry-run"], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: (msg) => logs.push(msg),
      errorLog: (msg) => logs.push(msg),
    });

    expect(code).toBe(0);
    expect(existsSync(join(workspace, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(workspace, ".gitignore"))).toBe(false);
    expect(logs.join("\n")).toContain("dry-run");
    expect(logs.join("\n")).toContain("my-pod-m (management)");
    expect(mock.calls.some((c) => c[0] === "deploy" || c.includes("create") || c.includes("replace"))).toBe(false);
    await expect(readInstallationManifest(workspace)).resolves.toBeNull();
  });

  test.for(["fresh", "existing", "failure"])("create mode provisions resources without leaking secrets (%s guide)", async (scenario, { onTestFinished }) => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const mock = createMockEnvironment();
    const logs: string[] = [];
    const errors: string[] = [];
    const generatedAdmin = "a".repeat(64);
    const guidePath = join(workspace, "AGENTS.md");
    const ignorePath = join(workspace, ".gitignore");
    const originalWrite = agents.writeWorkspaceGuide;
    const originalIgnoreWrite = gitignore.writeWorkspaceGitignore;
    const writer = vi.spyOn(agents, "writeWorkspaceGuide");
    const ignoreWriter = vi.spyOn(gitignore, "writeWorkspaceGitignore");
    onTestFinished(() => {
      writer.mockRestore();
      ignoreWriter.mockRestore();
    });
    if (scenario === "existing") {
      await mkdir(workspace);
      await writeFile(guidePath, "custom");
      await writeFile(ignorePath, "custom-ignore\n");
    } else if (scenario === "failure") {
      writer.mockImplementationOnce((root, warn) => originalWrite(join(root, "secret-path"), warn));
      ignoreWriter.mockImplementationOnce((root, warn) => originalIgnoreWrite(join(root, "secret-path"), warn));
    }
    const expectedCliSecret = deriveR2SecretAccessKey("cli-raw-token-value-xyz");

    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== `Bearer ${generatedAdmin}`) return new Response("unauthorized", { status: 401 });
      if (headers["PodAerie-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    const code = await runSetup(["--prefix", "my-pod", "--workspace", workspace], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: (msg) => logs.push(msg),
      errorLog: (msg) => errors.push(msg),
      fetchFn: fakeFetch,
      generateAdminToken: () => generatedAdmin,
    });

    expect(writer).toHaveBeenCalledExactlyOnceWith(workspace, expect.any(Function));
    expect(ignoreWriter).toHaveBeenCalledExactlyOnceWith(workspace, expect.any(Function));
    const guide = scenario === "failure" ? "" : await readFile(guidePath, "utf8");
    const ignore = scenario === "failure" ? "" : await readFile(ignorePath, "utf8");
    if (scenario === "failure") {
      expect(errors).toEqual([
        expect.stringContaining("AGENTS.md"),
        expect.stringContaining(".gitignore"),
      ]);
      for (const message of errors) expect(message).not.toContain("secret-path");
      expect(logs.join("\n")).not.toContain("AGENTS.md");
      expect(logs.join("\n")).not.toContain(".gitignore");
    } else {
      expect(errors).toEqual([]);
      expect(guide).toBe(scenario === "existing" ? "custom" : agents.workspaceGuide);
      expect(ignore).toBe(scenario === "existing" ? "custom-ignore\n" : gitignore.workspaceGitignore);
    }
    expect(code).toBe(0);
    expect(mock.deployedRoles.map((d) => d.role)).toEqual(["placeholder", "copier", "management", "delivery"]);
    expect(mock.deployedRoles[1]!.hasSecretsFile).toBe(true);
    expect(mock.deployedRoles[2]!.hasSecretsFile).toBe(true);

    // Verify packages/cli compatibility
    const cliConfig = await readConfig(workspace);
    expect(cliConfig).toEqual({
      management_url: "https://my-pod-m.acct.workers.dev",
      account_id: ACCOUNT_A,
      management_bucket: "my-pod-m",
      delivery_bucket: "my-pod-d",
      delivery_base: "https://my-pod-d.acct.workers.dev",
      profile: "my-pod",
    });

    const stateJson = JSON.parse(await readFile(join(workspace, ".podaerie", "state.json"), "utf8"));
    expect(stateJson).toEqual({ version: 1, shows: {} });

    const credDir = join(xdg, "podaerie");
    const cliSecrets = await readSecrets(credDir, {}, cliConfig.profile);
    expect(cliSecrets).toEqual({
      admin_token: generatedAdmin,
      r2_access_key_id: "cli-tok-id",
      r2_secret_access_key: expectedCliSecret,
    });
    const credStat = await stat(join(credDir, "credentials.toml"));
    expect(credStat.mode & 0o777).toBe(0o600);

    // Verify non-secret manifest and zero secret leakage
    const manifestRaw = await readFile(manifestPath(workspace), "utf8");
    const allOutput = [...logs, ...errors, manifestRaw, guide].join("\n");
    for (const secret of [generatedAdmin, expectedCliSecret, "cli-raw-token-value-xyz", "copier-raw-token-value-xyz"]) {
      expect(allOutput).not.toContain(secret);
    }
    expect(logs.join("\n")).toContain("https://my-pod-d.acct.workers.dev/<show-id>/feed.xml");
  });

  test("collision check aborts create mode before any mutations", async () => {
    const tmp = await makeTempDir();
    const mock = createMockEnvironment();
    mock.existingBuckets.add("my-pod-m");
    const errors: string[] = [];

    const code = await runSetup(["--prefix", "my-pod", "--workspace", join(tmp, "ws")], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: join(tmp, "xdg") },
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("R2 bucket: my-pod-m");
    expect(mock.calls.some((c) => c[0] === "deploy" || c.includes("create"))).toBe(false);
  });

  test("per-profile credentials avoid collisions across prefixes and guard same-profile overwrites", async () => {
    const tmp = await makeTempDir();
    const xdg = join(tmp, "xdg");
    const credDir = join(xdg, "podaerie");
    await setSecret(credDir, "admin_token", "existing-legacy-admin-token");
    await setSecret(credDir, "admin_token", "existing-prod-admin-token", "my-pod");

    const generatedAdmin = "b".repeat(64);
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== `Bearer ${generatedAdmin}`) return new Response("unauthorized", { status: 401 });
      if (headers["PodAerie-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    // Same prefix collides with [profiles.my-pod] and refuses without --force
    const mock1 = createMockEnvironment();
    const errors1: string[] = [];
    const code1 = await runSetup(["--prefix", "my-pod", "--workspace", join(tmp, "ws1")], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock1.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: () => {},
      errorLog: (msg) => errors1.push(msg),
      promptConfirm: async () => false,
      fetchFn: fakeFetch,
      generateAdminToken: () => generatedAdmin,
    });
    expect(code1).toBe(1);
    expect(errors1.join("\n")).toContain("Refusing to overwrite existing credentials");
    expect((await readSecrets(credDir, {}, "my-pod")).admin_token).toBe("existing-prod-admin-token");
    expect((await readSecrets(credDir, {})).admin_token).toBe("existing-legacy-admin-token");

    // Different prefix writes to [profiles.staging] WITHOUT colliding or touching prod/legacy!
    const mock2 = createMockEnvironment();
    const code2 = await runSetup(["--prefix", "staging", "--workspace", join(tmp, "ws2")], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock2.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: () => {},
      errorLog: () => {},
      fetchFn: fakeFetch,
      generateAdminToken: () => generatedAdmin,
    });
    expect(code2).toBe(0);
    expect((await readSecrets(credDir, {}, "staging")).admin_token).toBe(generatedAdmin);
    expect((await readSecrets(credDir, {}, "my-pod")).admin_token).toBe("existing-prod-admin-token");
    expect((await readSecrets(credDir, {})).admin_token).toBe("existing-legacy-admin-token");

    // Same prefix with --force overwrites [profiles.my-pod] while preserving [profiles.staging] and legacy
    const mock3 = createMockEnvironment();
    const code3 = await runSetup(["--prefix", "my-pod", "--workspace", join(tmp, "ws3"), "--force"], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock3.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: () => {},
      errorLog: () => {},
      fetchFn: fakeFetch,
      generateAdminToken: () => generatedAdmin,
    });
    expect(code3).toBe(0);
    expect((await readSecrets(credDir, {}, "my-pod")).admin_token).toBe(generatedAdmin);
    expect((await readSecrets(credDir, {}, "staging")).admin_token).toBe(generatedAdmin);
    expect((await readSecrets(credDir, {})).admin_token).toBe("existing-legacy-admin-token");
  });

  test("--update preserves existing runtime vars, custom domain bindings, and secrets without touching buckets or credentials", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const credDir = join(xdg, "podaerie");
    await setSecret(credDir, "admin_token", "existing-admin-tok");
    await writeInstallationManifest(workspace, {
      version: 1,
      account_id: ACCOUNT_A,
      prefix: "my-pod",
      workers: { management: "my-pod-m", delivery: "my-pod-d", copier: "my-pod-c" },
      buckets: { management: "my-pod-m", delivery: "my-pod-d" },
      management_url: "https://my-pod-m.acct.workers.dev",
      delivery_base: "https://my-pod-d.acct.workers.dev",
    });

    const mock = createMockEnvironment();
    mock.existingWorkers.add("my-pod-m");
    mock.existingWorkers.add("my-pod-d");
    mock.existingWorkers.add("my-pod-c");
    mock.existingBuckets.add("my-pod-m");
    mock.existingBuckets.add("my-pod-d");

    const logs: string[] = [];
    const errors: string[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== "Bearer existing-admin-tok") return new Response("unauthorized", { status: 401 });
      if (headers["PodAerie-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    const code = await runSetup(["--update", "--workspace", workspace], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: (msg) => logs.push(msg),
      errorLog: (msg) => errors.push(msg),
      fetchFn: fakeFetch,
    });

    expect(existsSync(join(workspace, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(workspace, ".gitignore"))).toBe(false);
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(mock.deployedRoles.map((d) => d.role)).toEqual(["copier", "management", "delivery"]);
    expect(mock.deployedRoles.every((d) => !d.hasSecretsFile)).toBe(true);

    const mgmtRun = mock.deployedRoles[1]!.runJson;
    expect(mgmtRun.deliveryBase).toBe("https://my-pod-d.acct.workers.dev");
    expect(mgmtRun.customDeliveryBase).toBe("https://audio.example.com");
    expect(mgmtRun.customZoneId).toBe("zone-abc");
    expect(mgmtRun.emailFrom).toBe("from@example.com");
    expect(mgmtRun.emailTo).toBe("to@example.com");
    expect(mgmtRun.includeZonePurgeToken).toBe(true);

    // No bucket create / lifecycle / token creation during --update
    expect(mock.calls.some((c) => c.includes("buckets") && c.includes("create"))).toBe(false);
    expect(mock.calls.some((c) => c.includes("tokens"))).toBe(false);
    expect((await readSecrets(credDir, {})).admin_token).toBe("existing-admin-tok");
  });

  test("--update aborts cleanly when expected resources are missing", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const mock = createMockEnvironment();
    mock.existingWorkers.add("my-pod-m");
    // Missing my-pod-d, my-pod-c, and buckets
    const errors: string[] = [];

    const code = await runSetup(["--update", "--prefix", "my-pod", "--workspace", workspace], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: join(tmp, "xdg") },
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });

    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("missing Cloudflare resources");
    expect(errors.join("\n")).toContain("Worker: my-pod-d");
    expect(mock.deployedRoles).toEqual([]);
  });

  test("removes temporary secrets.json and staging directory even when deploy fails", async () => {
    let observedStagingDir = "";
    const client = new CloudflareClient({
      cfBin: "cf",
      retryDelayMs: 0,
      runner: async (args, opts) => {
        const cfArgs = args.slice(1);
        if (cfArgs[0] === "deploy") {
          observedStagingDir = opts.cwd;
          const runJson = await readStagedBuildOutput(opts.cwd) as { role: string };
          if (runJson.role === "placeholder") {
            return { code: 0, stdout: "https://fail-d.acct.workers.dev", stderr: "" };
          }
          if (runJson.role === "copier" && !cfArgs.includes("--dry-run")) {
            // Confirm secrets.json exists with mode 0600 during deploy, then fail
            const s = await stat(join(opts.cwd, "secrets.json"));
            expect(s.mode & 0o777).toBe(0o600);
            return { code: 1, stdout: "", stderr: "fatal deploy failure containing super-secret-copier-key" };
          }
          return { code: 0, stdout: "dry-run ok", stderr: "" };
        }
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });

    await expect(
      client.deployCreate({
        accountId: ACCOUNT_A,
        names: deriveResourceNames("fail"),
        copierR2: { accessKeyId: "cid", secretAccessKey: "super-secret-copier-key" },
        adminToken: "admin-tok-xyz",
        log: () => {},
      }),
    ).rejects.toThrow(/\[REDACTED\]/);

    expect(observedStagingDir).not.toBe("");
    await expect(stat(observedStagingDir)).rejects.toThrow();
  });

  test("workspace manifest stores optional custom domain metadata, rejects ZONE_PURGE_TOKEN, and formats migration next steps", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const zoneId = "11111111111111111111111111111111";
    const manifest = buildManifest({
      accountId: ACCOUNT_A,
      names: deriveResourceNames("pod"),
      managementUrl: "https://pod-m.acct.workers.dev",
      deliveryBase: "https://pod-d.acct.workers.dev",
      customDeliveryBase: "https://podcasts.example.com",
      customZoneId: zoneId,
      deployedVersion: "0.9.2",
      deployedAt: "2027-01-02T06:00:00.000Z",
    });

    await writeInstallationManifest(workspace, manifest);
    expect(await readInstallationManifest(workspace)).toEqual(manifest);

    // Older manifests without deployed_version / deployed_at remain readable
    const legacyManifest: InstallationManifest = {
      version: 1,
      account_id: ACCOUNT_A,
      prefix: "pod",
      workers: { management: "pod-m", delivery: "pod-d", copier: "pod-c" },
      buckets: { management: "pod-m", delivery: "pod-d" },
      management_url: "https://pod-m.acct.workers.dev",
      delivery_base: "https://pod-d.acct.workers.dev",
    };
    await writeInstallationManifest(workspace, legacyManifest);
    expect(await readInstallationManifest(workspace)).toEqual(legacyManifest);

    // Reject secret key in manifest
    await expect(
      writeInstallationManifest(workspace, {
        ...manifest,
        ZONE_PURGE_TOKEN: "secret",
      } as unknown as InstallationManifest),
    ).rejects.toThrow(/Refusing to write secret key "ZONE_PURGE_TOKEN"/);

    const createSummary = formatSetupSummary({
      mode: "create",
      manifest,
      workspace,
      credentialsPath: "/tmp/creds.toml",
      credentialMode: "auto",
    });
    expect(createSummary).toContain("Custom delivery: https://podcasts.example.com");
    expect(createSummary).toContain("Version:         0.9.2");
    expect(createSummary).toContain(`Custom zone ID:  ${zoneId}`);
    expect(createSummary).toContain("podaerie delivery migrate --to https://podcasts.example.com");
    expect(createSummary).toContain("podaerie check --delivery");

    const updateSummary = formatSetupSummary({
      mode: "update",
      manifest,
      workspace,
      credentialsPath: "/tmp/creds.toml",
    });
    expect(updateSummary).toContain("Custom delivery: https://podcasts.example.com");
    expect(updateSummary).toContain("podaerie delivery migrate --to https://podcasts.example.com");
    expect(updateSummary).toContain("podaerie check --delivery");
  });
});

describe("end-to-end runSetup flows with --custom-domain", () => {
  const ZONE_ID = "11111111111111111111111111111111";

  function createCustomDomainMock(options: {
    existingWorkers?: string[];
    existingBuckets?: string[];
    managementBindings?: Array<Record<string, unknown>>;
    deliveryBindings?: Array<Record<string, unknown>>;
    attachedDomains?: Array<{ domain: string; enabled: boolean; zoneId?: string }>;
    dnsRecords?: Array<{ id?: string; type: string; name: string; content?: string }>;
    dnsPermissionDenied?: boolean;
    tokenGroupsPermissionDenied?: boolean;
    existingCacheRules?: Array<Record<string, unknown>>;
    failManagementDeployWithPurgeSecret?: boolean;
  } = {}) {
    const calls: string[][] = [];
    const deployedRoles: Array<{
      role: string;
      runJson: Record<string, unknown>;
      secrets?: Record<string, string>;
    }> = [];
    const existingWorkers = new Set(options.existingWorkers ?? []);
    const existingBuckets = new Set(options.existingBuckets ?? []);
    const attachedDomains = [...(options.attachedDomains ?? [])];
    const cacheRules = [...(options.existingCacheRules ?? [])];
    let hasCacheEntrypoint = options.existingCacheRules !== undefined;
    const purgeTokenSecret = "zone-purge-super-secret-value-99999";

    const runner: CommandRunner = async (args, opts) => {
      const cfArgs = args.slice(1);
      calls.push(cfArgs);
      const joined = cfArgs.join(" ");

      if (joined.startsWith("auth whoami")) {
        return {
          code: 0,
          stdout: JSON.stringify({
            authenticated: true,
            tokenValid: true,
            accounts: [{ id: ACCOUNT_A, name: "Test Account" }],
          }),
          stderr: "",
        };
      }
      if (joined.startsWith("workers list")) {
        return { code: 0, stdout: JSON.stringify([...existingWorkers].map((name) => ({ name }))), stderr: "" };
      }
      if (joined.startsWith("durable-objects namespaces list")) {
        return { code: 0, stdout: "[]", stderr: "" };
      }
      if (joined.startsWith("r2 buckets list")) {
        return { code: 0, stdout: JSON.stringify({ buckets: [...existingBuckets].map((name) => ({ name })) }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets create")) {
        existingBuckets.add(cfArgs[cfArgs.indexOf("--name") + 1]!);
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets domains managed get")) {
        return { code: 0, stdout: JSON.stringify({ enabled: false }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets lifecycle replace")) {
        return { code: 0, stdout: JSON.stringify({ success: true }), stderr: "" };
      }
      if (joined.startsWith("zones list")) {
        return {
          code: 0,
          stdout: JSON.stringify([{ id: ZONE_ID, name: "example.com", status: "active", account: { id: ACCOUNT_A } }]),
          stderr: "",
        };
      }
      if (joined.startsWith("zones get")) {
        return {
          code: 0,
          stdout: JSON.stringify({ id: ZONE_ID, name: "example.com", status: "active", account: { id: ACCOUNT_A } }),
          stderr: "",
        };
      }
      if (joined.startsWith("dns records list")) {
        if (options.dnsPermissionDenied) {
          return { code: 1, stdout: "", stderr: "403 Forbidden: [10000] Authentication error" };
        }
        return { code: 0, stdout: JSON.stringify(options.dnsRecords ?? []), stderr: "" };
      }
      if (joined.startsWith("r2 buckets domains custom list")) {
        return { code: 0, stdout: JSON.stringify({ domains: attachedDomains }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets domains custom create")) {
        const domain = cfArgs[cfArgs.indexOf("--domain") + 1]!;
        const zoneId = cfArgs[cfArgs.indexOf("--zone-id") + 1]!;
        attachedDomains.push({ domain, enabled: true, zoneId });
        return { code: 0, stdout: JSON.stringify({ domain, enabled: true, zoneId, minTLS: "1.2" }), stderr: "" };
      }
      if (joined.startsWith("r2 buckets domains custom get")) {
        const domain = cfArgs[5]!;
        return {
          code: 0,
          stdout: JSON.stringify({ domain, enabled: true, status: { ownership: "active", ssl: "active" } }),
          stderr: "",
        };
      }
      if (joined.startsWith("rulesets entrypoint get")) {
        if (!hasCacheEntrypoint) {
          return { code: 1, stdout: "", stderr: "404 Not Found" };
        }
        return {
          code: 0,
          stdout: JSON.stringify({ id: "rs-cache-1", phase: "http_request_cache_settings", rules: cacheRules }),
          stderr: "",
        };
      }
      if (joined.startsWith("rulesets list")) {
        return {
          code: 0,
          stdout: JSON.stringify(hasCacheEntrypoint ? [{ id: "rs-cache-1", phase: "http_request_cache_settings" }] : []),
          stderr: "",
        };
      }
      if (joined.startsWith("rulesets create")) {
        const body = JSON.parse(cfArgs[cfArgs.indexOf("--body") + 1]!) as { rules: Array<Record<string, unknown>> };
        hasCacheEntrypoint = true;
        cacheRules.push(...body.rules.map((r, idx) => ({ ...r, id: `rule-created-${idx}` })));
        return { code: 0, stdout: JSON.stringify({ id: "rs-cache-new", rules: cacheRules }), stderr: "" };
      }
      if (joined.startsWith("rulesets rules create")) {
        const rule = JSON.parse(cfArgs[cfArgs.indexOf("--body") + 1]!) as Record<string, unknown>;
        cacheRules.push({ ...rule, id: `rule-added-${cacheRules.length}` });
        return { code: 0, stdout: JSON.stringify({ id: "rs-cache-1", rules: cacheRules }), stderr: "" };
      }
      if (joined.startsWith("rulesets rules update")) {
        const rule = JSON.parse(cfArgs[cfArgs.indexOf("--body") + 1]!) as Record<string, unknown>;
        return { code: 0, stdout: JSON.stringify({ id: "rs-cache-1", rules: [rule] }), stderr: "" };
      }
      if (joined.startsWith("accounts tokens permission-groups list")) {
        if (options.tokenGroupsPermissionDenied) {
          return { code: 1, stdout: "", stderr: "403 Forbidden: [9109] Unauthorized" };
        }
        return {
          code: 0,
          stdout: JSON.stringify([
            { id: "pg-r2-read", name: "Workers R2 Storage Bucket Item Read" },
            { id: "pg-r2-write", name: "Workers R2 Storage Bucket Item Write" },
            { id: "pg-cache-purge", name: "Cache Purge", scopes: ["com.cloudflare.api.account.zone"] },
          ]),
          stderr: "",
        };
      }
      if (joined.startsWith("accounts tokens create")) {
        const name = cfArgs[cfArgs.indexOf("--name") + 1]!;
        if (name.endsWith("-zone-purge")) {
          return { code: 0, stdout: JSON.stringify({ id: "purge-tok-id", value: purgeTokenSecret, name }), stderr: "" };
        }
        if (name.endsWith("-cli-r2")) {
          return { code: 0, stdout: JSON.stringify({ id: "cli-tok-id", value: "cli-raw-token-value-xyz", name }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ id: "copier-tok-id", value: "copier-raw-token-value-xyz", name }), stderr: "" };
      }
      if (joined.startsWith("workers versions get latest")) {
        const worker = cfArgs[cfArgs.indexOf("--worker") + 1]!;
        if (worker.endsWith("-m")) {
          return {
            code: 0,
            stdout: JSON.stringify({ resources: { bindings: options.managementBindings ?? [] } }),
            stderr: "",
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({ resources: { bindings: options.deliveryBindings ?? [] } }),
          stderr: "",
        };
      }
      if (cfArgs[0] === "deploy") {
        const runJson = await readStagedBuildOutput(opts.cwd);
        const isDryRun = cfArgs.includes("--dry-run");
        if (!isDryRun) {
          let secrets: Record<string, string> | undefined;
          if (cfArgs.includes("--secrets-file")) {
            secrets = JSON.parse(await readFile(join(opts.cwd, "secrets.json"), "utf8")) as Record<string, string>;
          }
          if (runJson.role === "management" && options.failManagementDeployWithPurgeSecret) {
            return { code: 1, stdout: "", stderr: `deploy error leaking ${purgeTokenSecret}` };
          }
          deployedRoles.push({ role: String(runJson.role), runJson, secrets });
          if (runJson.role === "placeholder" || runJson.role === "delivery") {
            existingWorkers.add(String(runJson.deliveryWorker));
            return { code: 0, stdout: `https://${runJson.deliveryWorker}.acct.workers.dev`, stderr: "" };
          }
          if (runJson.role === "copier") {
            existingWorkers.add(String(runJson.copierWorker));
            return { code: 0, stdout: "ok", stderr: "" };
          }
          if (runJson.role === "management") {
            existingWorkers.add(String(runJson.managementWorker));
            return { code: 0, stdout: `https://${runJson.managementWorker}.acct.workers.dev`, stderr: "" };
          }
        }
        return { code: 0, stdout: "dry-run ok", stderr: "" };
      }

      throw new Error(`Unexpected cf command in custom-domain mock: ${joined}`);
    };

    return { calls, deployedRoles, attachedDomains, cacheRules, purgeTokenSecret, runner };
  }

  test("create + --custom-domain provisions infra, wires Workers, keeps workers.dev in config.toml, and leaks zero secrets", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const mock = createCustomDomainMock();
    const logs: string[] = [];
    const errors: string[] = [];
    const generatedAdmin = "c".repeat(64);

    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== `Bearer ${generatedAdmin}`) return new Response("unauthorized", { status: 401 });
      if (headers["PodAerie-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    const code = await runSetup(
      ["--prefix", "pod", "--workspace", workspace, "--custom-domain", "https://Podcasts.Example.com/"],
      {
        client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
        env: { XDG_CONFIG_HOME: xdg },
        log: (msg) => logs.push(msg),
        errorLog: (msg) => errors.push(msg),
        fetchFn: fakeFetch,
        generateAdminToken: () => generatedAdmin,
        customDomainPollTimeoutMs: 1_000,
        customDomainPollIntervalMs: 0,
      },
    );

    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(mock.attachedDomains).toEqual([{ domain: "podcasts.example.com", enabled: true, zoneId: ZONE_ID }]);
    expect(mock.cacheRules).toHaveLength(1);
    expect(mock.cacheRules[0]?.ref).toBe("podaerie_cache_pod");

    const mgmt = mock.deployedRoles.find((r) => r.role === "management")!;
    const delivery = mock.deployedRoles.find((r) => r.role === "delivery")!;
    expect(mgmt.runJson.customDeliveryBase).toBe("https://podcasts.example.com");
    expect(mgmt.runJson.customZoneId).toBe(ZONE_ID);
    expect(mgmt.runJson.includeZonePurgeToken).toBe(true);
    expect(mgmt.secrets).toEqual({ ADMIN_TOKEN: generatedAdmin, ZONE_PURGE_TOKEN: mock.purgeTokenSecret });
    expect(delivery.runJson.customDeliveryBase).toBe("https://podcasts.example.com");
    expect(delivery.secrets).toBeUndefined();

    // .podaerie/config.toml stays on workers.dev
    const cliConfig = await readConfig(workspace);
    expect(cliConfig.delivery_base).toBe("https://pod-d.acct.workers.dev");

    // .podaerie/installation.json records optional custom domain metadata and deployment version without secrets
    const manifest = await readInstallationManifest(workspace);
    expect(manifest?.custom_delivery_base).toBe("https://podcasts.example.com");
    expect(manifest?.custom_zone_id).toBe(ZONE_ID);
    const expectedVersion = (await loadPrebuiltManifest(resolveWorkersDir())).version;
    expect(manifest?.deployed_version).toBe(expectedVersion);
    expect(manifest?.deployed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const manifestRaw = await readFile(manifestPath(workspace), "utf8");
    const credsRaw = await readFile(join(xdg, "podaerie", "credentials.toml"), "utf8");
    const configRaw = await readFile(join(workspace, ".podaerie", "config.toml"), "utf8");
    const publicOutput = [...logs, ...errors, manifestRaw, configRaw].join("\n");
    expect(publicOutput).not.toContain(mock.purgeTokenSecret);
    expect(publicOutput).not.toContain(generatedAdmin);
    expect(credsRaw).not.toContain(mock.purgeTokenSecret);
    expect(logs.join("\n")).toContain("podaerie delivery migrate --to https://podcasts.example.com");
    expect(logs.join("\n")).toContain("podaerie check --delivery");
  });

  test("--update --custom-domain attaches initially and preserves ZONE_PURGE_TOKEN on idempotent re-run", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const credDir = join(xdg, "podaerie");
    await setSecret(credDir, "admin_token", "existing-admin-tok", "pod");
    await writeInstallationManifest(workspace, {
      version: 1,
      account_id: ACCOUNT_A,
      prefix: "pod",
      workers: { management: "pod-m", delivery: "pod-d", copier: "pod-c" },
      buckets: { management: "pod-m", delivery: "pod-d" },
      management_url: "https://pod-m.acct.workers.dev",
      delivery_base: "https://pod-d.acct.workers.dev",
    });

    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== "Bearer existing-admin-tok") return new Response("unauthorized", { status: 401 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    // 1. Initial attach on existing workers.dev installation (existing unrelated Cache Rule preserved!)
    const unrelatedRule = {
      id: "rule-existing",
      ref: "user_blog_cache",
      enabled: true,
      expression: '(http.host eq "blog.example.com")',
      action: "set_cache_settings",
    };
    const mock1 = createCustomDomainMock({
      existingWorkers: ["pod-m", "pod-d", "pod-c"],
      existingBuckets: ["pod-m", "pod-d"],
      managementBindings: [{ name: "DELIVERY_BASE", type: "plain_text", text: "https://pod-d.acct.workers.dev" }],
      deliveryBindings: [],
      existingCacheRules: [unrelatedRule],
    });
    const logs1: string[] = [];
    const code1 = await runSetup(["--update", "--workspace", workspace, "--custom-domain", "podcasts.example.com"], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock1.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: (msg) => logs1.push(msg),
      errorLog: (msg) => logs1.push(msg),
      fetchFn: fakeFetch,
      customDomainPollTimeoutMs: 1_000,
      customDomainPollIntervalMs: 0,
    });
    expect(code1).toBe(0);
    expect(mock1.cacheRules).toHaveLength(2);
    expect(mock1.cacheRules[0]).toEqual(unrelatedRule);
    expect(mock1.cacheRules[1]?.ref).toBe("podaerie_cache_pod");
    expect(mock1.calls.some((c) => c.includes("rulesets") && c.includes("replace"))).toBe(false);
    expect(mock1.deployedRoles.find((r) => r.role === "management")?.secrets).toEqual({
      ZONE_PURGE_TOKEN: mock1.purgeTokenSecret,
    });
    expect((await readInstallationManifest(workspace))?.custom_delivery_base).toBe("https://podcasts.example.com");

    // 2. Idempotent re-run on same custom domain skips DNS, R2 create, Cache Rule write, and token creation
    const mock2 = createCustomDomainMock({
      existingWorkers: ["pod-m", "pod-d", "pod-c"],
      existingBuckets: ["pod-m", "pod-d"],
      attachedDomains: [{ domain: "podcasts.example.com", enabled: true, zoneId: ZONE_ID }],
      managementBindings: [
        { name: "DELIVERY_BASE", type: "plain_text", text: "https://pod-d.acct.workers.dev" },
        { name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://podcasts.example.com" },
        { name: "CUSTOM_ZONE_ID", type: "plain_text", text: ZONE_ID },
        { name: "ZONE_PURGE_TOKEN", type: "secret_text" },
      ],
      deliveryBindings: [{ name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://podcasts.example.com" }],
      existingCacheRules: [unrelatedRule, mock1.cacheRules[1]!],
    });
    const code2 = await runSetup(["--update", "--workspace", workspace, "--custom-domain", "podcasts.example.com"], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock2.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: () => {},
      errorLog: () => {},
      fetchFn: fakeFetch,
    });
    expect(code2).toBe(0);
    expect(mock2.calls.some((c) => c[0] === "dns")).toBe(false);
    expect(mock2.calls.some((c) => c.join(" ").startsWith("r2 buckets domains custom create"))).toBe(false);
    expect(mock2.calls.some((c) => c.join(" ").startsWith("rulesets rules"))).toBe(false);
    expect(mock2.calls.some((c) => c.join(" ").startsWith("accounts tokens"))).toBe(false);
    expect(mock2.deployedRoles.find((r) => r.role === "management")?.secrets).toBeUndefined();
    expect(mock2.deployedRoles.find((r) => r.role === "management")?.runJson.includeZonePurgeToken).toBe(true);
    const updatedManifest = await readInstallationManifest(workspace);
    const expectedVersion = (await loadPrebuiltManifest(resolveWorkersDir())).version;
    expect(updatedManifest?.deployed_version).toBe(expectedVersion);
    expect(updatedManifest?.deployed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test("--dry-run with --custom-domain runs read-only preflight with zero mutations", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const mock = createCustomDomainMock();
    const logs: string[] = [];

    const code = await runSetup(
      ["--prefix", "pod", "--workspace", workspace, "--custom-domain", "podcasts.example.com", "--dry-run"],
      {
        client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
        env: { XDG_CONFIG_HOME: join(tmp, "xdg") },
        log: (msg) => logs.push(msg),
        errorLog: (msg) => logs.push(msg),
      },
    );

    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("Custom domain:     https://podcasts.example.com");
    expect(logs.join("\n")).toContain("DNS preflight:     clear");
    expect(logs.join("\n")).toContain("podaerie_cache_pod");
    expect(mock.calls.some((c) => c[0] === "deploy" || c.includes("create") || c.includes("update"))).toBe(false);
    await expect(readInstallationManifest(workspace)).resolves.toBeNull();
  });

  test("aborts with zero mutations on DNS collision, permission failure, or domain-change conflict, and redacts ZONE_PURGE_TOKEN on deploy error", async () => {
    const tmp = await makeTempDir();

    // 1. DNS collision
    const dnsMock = createCustomDomainMock({
      dnsRecords: [{ id: "rec-1", type: "A", name: "podcasts.example.com", content: "198.51.100.1" }],
    });
    const dnsErrors: string[] = [];
    const dnsCode = await runSetup(["--prefix", "pod", "--workspace", join(tmp, "ws1"), "--custom-domain", "podcasts.example.com"], {
      client: new CloudflareClient({ cfBin: "cf", runner: dnsMock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: join(tmp, "xdg1") },
      log: () => {},
      errorLog: (msg) => dnsErrors.push(msg),
    });
    expect(dnsCode).toBe(1);
    expect(dnsErrors.join("\n")).toContain("DNS collision detected");
    expect(dnsMock.calls.some((c) => c[0] === "deploy" || c.includes("create"))).toBe(false);

    // 2. Permission failure (DNS:Read 403)
    const permMock = createCustomDomainMock({ dnsPermissionDenied: true });
    const permErrors: string[] = [];
    const permCode = await runSetup(["--prefix", "pod", "--workspace", join(tmp, "ws2"), "--custom-domain", "podcasts.example.com"], {
      client: new CloudflareClient({ cfBin: "cf", runner: permMock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: join(tmp, "xdg2") },
      log: () => {},
      errorLog: (msg) => permErrors.push(msg),
    });
    expect(permCode).toBe(1);
    expect(permErrors.join("\n")).toContain("DNS: Read");
    expect(permErrors.join("\n")).toContain("Cache Settings: Edit");
    expect(permMock.calls.some((c) => c[0] === "deploy" || c.includes("create"))).toBe(false);

    // 3. Domain-change guard on --update
    const changeMock = createCustomDomainMock({
      existingWorkers: ["pod-m", "pod-d", "pod-c"],
      existingBuckets: ["pod-m", "pod-d"],
      managementBindings: [
        { name: "DELIVERY_BASE", type: "plain_text", text: "https://pod-d.acct.workers.dev" },
        { name: "CUSTOM_DELIVERY_BASE", type: "plain_text", text: "https://old.example.com" },
      ],
    });
    const changeErrors: string[] = [];
    const changeCode = await runSetup(
      ["--update", "--prefix", "pod", "--workspace", join(tmp, "ws3"), "--custom-domain", "new.example.com"],
      {
        client: new CloudflareClient({ cfBin: "cf", runner: changeMock.runner, retryDelayMs: 0 }),
        env: { XDG_CONFIG_HOME: join(tmp, "xdg3") },
        log: () => {},
        errorLog: (msg) => changeErrors.push(msg),
      },
    );
    expect(changeCode).toBe(1);
    expect(changeErrors.join("\n")).toContain("Refusing to change configured custom domain");
    expect(changeMock.calls.some((c) => c[0] === "deploy" || c.includes("create"))).toBe(false);

    // 4. Redacts ZONE_PURGE_TOKEN if deploy fails after token creation
    const leakMock = createCustomDomainMock({ failManagementDeployWithPurgeSecret: true });
    const leakErrors: string[] = [];
    const leakCode = await runSetup(["--prefix", "pod", "--workspace", join(tmp, "ws4"), "--custom-domain", "podcasts.example.com"], {
      client: new CloudflareClient({ cfBin: "cf", runner: leakMock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: join(tmp, "xdg4") },
      log: () => {},
      errorLog: (msg) => leakErrors.push(msg),
      customDomainPollTimeoutMs: 1_000,
      customDomainPollIntervalMs: 0,
    });
    expect(leakCode).toBe(1);
    expect(leakErrors.join("\n")).toContain("[REDACTED]");
    expect(leakErrors.join("\n")).not.toContain(leakMock.purgeTokenSecret);
  });
});

describe("defaultCommandRunner subprocess and timeout handling", () => {
  test("captures stdout, stderr, and exit codes with ignored stdin", async () => {
    const ok = await defaultCommandRunner(
      [process.execPath, "-e", 'process.stdout.write("hello"); process.stderr.write("warn");'],
      { cwd: process.cwd(), env: process.env, timeoutMs: 5_000 },
    );
    expect(ok).toEqual({ code: 0, stdout: "hello", stderr: "warn" });

    const fail = await defaultCommandRunner(
      [process.execPath, "-e", 'process.stderr.write("boom"); process.exit(7);'],
      { cwd: process.cwd(), env: process.env, timeoutMs: 5_000 },
    );
    expect(fail).toEqual({ code: 7, stdout: "", stderr: "boom" });
  });

  test("terminates hanging subprocesses after timeoutMs", async () => {
    const started = Date.now();
    const result = await defaultCommandRunner(
      [process.execPath, "-e", "setTimeout(() => {}, 30000);"],
      { cwd: process.cwd(), env: process.env, timeoutMs: 250 },
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Command timed out after 250ms");
  });
});

describe("cf prerequisite checks and PATH resolution", () => {
  test("validates minimum Node.js version >=22.23.0", () => {
    expect(isNodeVersionSupported("22.22.9")).toBe(false);
    expect(isNodeVersionSupported("22.23.0")).toBe(true);
    expect(isNodeVersionSupported("24.0.0")).toBe(true);
    expect(isNodeVersionSupported("v26.12.0")).toBe(true);
  });

  test("checkCfPrerequisite rejects missing cf and old Node.js with actionable guidance", async () => {
    await expect(
      checkCfPrerequisite({
        nodeVersion: "20.19.0",
        cfBin: "cf",
        runner: async () => ({ code: 0, stdout: "cf 1.1.0", stderr: "" }),
      }),
    ).rejects.toThrow(/>=22\.23\.0/);

    await expect(
      checkCfPrerequisite({
        nodeVersion: "24.24.0",
        cfBin: "cf",
        runner: async () => {
          const err = new Error("spawn cf ENOENT") as NodeJS.ErrnoException;
          err.code = "ENOENT";
          throw err;
        },
      }),
    ).rejects.toThrow(/npm install -g cf/);

    const version = await checkCfPrerequisite({
      nodeVersion: "24.24.0",
      cfBin: "cf",
      runner: async () => ({ code: 0, stdout: "1.1.0\n", stderr: "" }),
    });
    expect(version).toBe("1.1.0");
  });

  test("resolveCfExecutable prefers PATH and only falls back to repo node_modules inside a dev checkout", async () => {
    const tmp = await makeTempDir();
    const fakeBinDir = join(tmp, "bin");
    const { mkdir, chmod } = await import("node:fs/promises");
    await mkdir(fakeBinDir, { recursive: true });
    const fakeCf = join(fakeBinDir, "cf");
    await writeFile(fakeCf, "#!/bin/sh\necho 1.1.0\n");
    await chmod(fakeCf, 0o755);

    expect(resolveCfExecutable(REPO_ROOT, { PATH: fakeBinDir })).toBe(fakeCf);
    expect(resolveCfExecutable(tmp, { PATH: "" })).toBe("cf");
    expect(resolveCfExecutable(REPO_ROOT, { PATH: "" })).toBe(join(REPO_ROOT, "node_modules", ".bin", "cf"));
  });

  test("runSetup runs checkPrerequisite before client creation and skips it on --help", async () => {
    let checks = 0;
    const helpCode = await runSetup(["--help"], {
      checkPrerequisite: async () => {
        checks++;
        return "1.1.0";
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(helpCode).toBe(0);
    expect(checks).toBe(0);

    const errors: string[] = [];
    const failCode = await runSetup(["--prefix", "my-pod", "--dry-run"], {
      checkPrerequisite: async () => {
        checks++;
        throw new Error("`cf` was not found on PATH. Install with npm install -g cf");
      },
      log: () => {},
      errorLog: (msg) => errors.push(msg),
    });
    expect(failCode).toBe(1);
    expect(checks).toBe(1);
    expect(errors.join("\n")).toContain("npm install -g cf");
  });
});
