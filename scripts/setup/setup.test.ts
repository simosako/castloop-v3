import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig, readSecrets, setSecret } from "../../packages/cli/src/config";
import { deriveResourceNames, parseArgs, SetupUsageError, validatePrefix } from "./args";
import {
  buildIncompleteMultipartLifecycleRules,
  CloudflareClient,
  extractWorkerOrigin,
  parseWorkerRuntimeBindings,
  REPO_ROOT,
  verifyManagementAuth,
  type CommandRunner,
} from "./cloudflare";
import {
  buildCliTokenPolicies,
  buildCopierTokenPolicies,
  deriveR2SecretAccessKey,
  provisionR2Credentials,
  redactSecrets,
  resolveR2PermissionGroupIds,
} from "./r2-tokens";
import { runSetup } from "../setup";
import { manifestPath, readInstallationManifest, writeInstallationManifest } from "./workspace";

const ACCOUNT_A = "0123456789abcdef0123456789abcdef";
const ACCOUNT_B = "fedcba9876543210fedcba9876543210";

const tempDirs: string[] = [];
async function makeTempDir(prefix = "castloop-setup-test-"): Promise<string> {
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
    expect(logs.join("\n")).toContain("Usage: bun run setup");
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
        CASTLOOP_CLI_R2_ACCESS_KEY_ID: "manual-cli-id",
        CASTLOOP_CLI_R2_SECRET_ACCESS_KEY: "manual-cli-secret",
        CASTLOOP_WORKER_R2_ACCESS_KEY_ID: "manual-copier-id",
        CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY: "manual-copier-secret",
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
      if (headers["Castloop-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    await verifyManagementAuth("https://pod-m.sub.workers.dev", "valid-tok", fakeFetch);
    await expect(verifyManagementAuth("https://pod-m.sub.workers.dev", "wrong", fakeFetch)).rejects.toThrow(
      /expected 200/,
    );
  });

  test("cloudflare.config.ts.template stays in parity with all three wrangler*.jsonc files", async () => {
    const template = await readFile(join(import.meta.dir, "cloudflare.config.ts.template"), "utf8");
    const mgmt = JSON.parse(await readFile(join(REPO_ROOT, "packages/worker/wrangler.jsonc"), "utf8"));
    const copier = JSON.parse(await readFile(join(REPO_ROOT, "packages/worker/wrangler.copier.jsonc"), "utf8"));
    const delivery = JSON.parse(await readFile(join(REPO_ROOT, "packages/delivery/wrangler.jsonc"), "utf8"));

    for (const key of Object.keys(mgmt.vars)) expect(template).toContain(key);
    for (const key of mgmt.secrets.required) expect(template).toContain(key);
    for (const r2 of mgmt.r2_buckets) expect(template).toContain(r2.binding);
    for (const svc of mgmt.services) expect(template).toContain(svc.binding);
    for (const dob of mgmt.durable_objects.bindings) expect(template).toContain(dob.name);
    expect(template).toContain('storage: "sqlite"');

    for (const key of Object.keys(copier.vars)) expect(template).toContain(key);
    for (const key of copier.secrets.required) expect(template).toContain(key);
    expect(template).toContain("workersDev: false");

    for (const key of Object.keys(delivery.vars)) expect(template).toContain(key);
    for (const r2 of delivery.r2_buckets) expect(template).toContain(r2.binding);
    for (const svc of delivery.services) expect(template).toContain(svc.binding);
    expect(template).toContain("cache: { enabled: true }");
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
        const runJson = JSON.parse(await readFile(join(opts.cwd, "run.json"), "utf8")) as Record<string, unknown>;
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
    expect(logs.join("\n")).toContain("dry-run");
    expect(logs.join("\n")).toContain("my-pod-m (management)");
    expect(mock.calls.some((c) => c[0] === "deploy" || c.includes("create") || c.includes("replace"))).toBe(false);
    await expect(readInstallationManifest(workspace)).resolves.toBeNull();
  });

  test("create mode provisions resources, writes CLI-compatible config/credentials, and leaks zero secrets", async () => {
    const tmp = await makeTempDir();
    const workspace = join(tmp, "ws");
    const xdg = join(tmp, "xdg");
    const mock = createMockEnvironment();
    const logs: string[] = [];
    const errors: string[] = [];
    const generatedAdmin = "a".repeat(64);
    const expectedCliSecret = deriveR2SecretAccessKey("cli-raw-token-value-xyz");

    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== `Bearer ${generatedAdmin}`) return new Response("unauthorized", { status: 401 });
      if (headers["Castloop-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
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

    expect(errors).toEqual([]);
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

    const stateJson = JSON.parse(await readFile(join(workspace, ".castloop", "state.json"), "utf8"));
    expect(stateJson).toEqual({ version: 1, shows: {} });

    const credDir = join(xdg, "castloop");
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
    const allOutput = [...logs, ...errors, manifestRaw].join("\n");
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
    const credDir = join(xdg, "castloop");
    await setSecret(credDir, "admin_token", "existing-legacy-admin-token");
    await setSecret(credDir, "admin_token", "existing-prod-admin-token", "my-pod");

    const generatedAdmin = "b".repeat(64);
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (!String(url).endsWith("/v1/shows")) return new Response("not found", { status: 404 });
      if (headers?.Authorization !== `Bearer ${generatedAdmin}`) return new Response("unauthorized", { status: 401 });
      if (headers["Castloop-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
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
    const credDir = join(xdg, "castloop");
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
      if (headers["Castloop-Protocol"] !== "4") return new Response("unsupported", { status: 409 });
      return new Response('{"shows":[]}', { status: 200 });
    }) as typeof fetch;

    const code = await runSetup(["--update", "--workspace", workspace], {
      client: new CloudflareClient({ cfBin: "cf", runner: mock.runner, retryDelayMs: 0 }),
      env: { XDG_CONFIG_HOME: xdg },
      log: (msg) => logs.push(msg),
      errorLog: (msg) => errors.push(msg),
      fetchFn: fakeFetch,
    });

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
          const runJson = JSON.parse(await readFile(join(opts.cwd, "run.json"), "utf8")) as { role: string };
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
});
