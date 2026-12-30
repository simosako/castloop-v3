import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { MANAGEMENT_PROTOCOL } from "../../packages/domain/src/index";
import type { ResourceNames } from "./args";
import {
  redactSecrets,
  type AccountTokenPolicy,
  type CreatedAccountToken,
  type PermissionGroup,
  type R2KeyPair,
  type TokenProvisioner,
} from "./r2-tokens";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "../..");

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<CommandResult>;

export interface WhoamiAccount {
  id: string;
  name?: string;
}

export interface WhoamiResult {
  authenticated: boolean;
  tokenValid: boolean;
  accounts: WhoamiAccount[];
}

export interface WorkerRuntimeVars {
  deliveryBase: string;
  customDeliveryBase: string;
  customZoneId: string;
  emailFrom: string;
  emailTo: string;
  hasZonePurgeToken: boolean;
  emailDestination?: string;
}

export interface CloudflareInventory {
  workers: Set<string>;
  namespaces: Set<string>;
  buckets: Set<string>;
}

export interface CloudflareZone {
  id: string;
  name: string;
  status?: string;
  account?: { id?: string; name?: string };
}

export interface CloudflareDnsRecord {
  id?: string;
  type: string;
  name: string;
  content?: string;
}

export interface R2CustomDomainRecord {
  domain: string;
  enabled: boolean;
  zoneId?: string;
  zoneName?: string;
  minTLS?: string;
  status?: {
    ownership?: string;
    ssl?: string;
  };
}

export interface CloudflareRulesetRule {
  id?: string;
  ref?: string;
  description?: string;
  enabled?: boolean;
  expression?: string;
  action?: string;
  action_parameters?: Record<string, unknown>;
}

export interface CloudflareRuleset {
  id: string;
  name?: string;
  kind?: string;
  phase?: string;
  rules?: CloudflareRulesetRule[];
}

const STRIP_R2_ENV_KEYS = [
  "CASTLOOP_CLI_R2_ACCESS_KEY_ID",
  "CASTLOOP_CLI_R2_SECRET_ACCESS_KEY",
  "CASTLOOP_WORKER_R2_ACCESS_KEY_ID",
  "CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY",
  "CASTLOOP_ADMIN_TOKEN",
  "ZONE_PURGE_TOKEN",
];

export function resolveCfExecutable(repoRoot: string = REPO_ROOT): string {
  const local = join(repoRoot, "node_modules", ".bin", "cf");
  return existsSync(local) ? local : "cf";
}

export const defaultCommandRunner: CommandRunner = (args, options) =>
  new Promise((resolveResult, reject) => {
    const [cmd, ...rest] = args;
    if (!cmd) {
      reject(new Error("Missing command executable"));
      return;
    }
    const timeoutMs = options.timeoutMs ?? 180_000;
    const child = spawn(cmd, rest, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
          killTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          }, 2_000);
          killTimer.unref();
        }, timeoutMs)
      : undefined;
    timer?.unref();

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        const timeoutMsg = `Command timed out after ${timeoutMs}ms`;
        resolveResult({
          code: code ?? 124,
          stdout,
          stderr: stderr ? `${stderr}\n${timeoutMsg}` : timeoutMsg,
        });
        return;
      }
      resolveResult({
        code: code ?? (signal ? 1 : 0),
        stdout,
        stderr,
      });
    });
  });

export function parseCfJson<T = unknown>(output: string): T {
  const trimmed = output.trim();
  if (!trimmed) throw new Error("Empty JSON output from cf CLI");
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Handle optional non-JSON banner lines before the JSON payload.
    const startObj = trimmed.indexOf("{");
    const startArr = trimmed.indexOf("[");
    const start =
      startObj === -1 ? startArr : startArr === -1 ? startObj : Math.min(startObj, startArr);
    if (start >= 0) {
      return JSON.parse(trimmed.slice(start)) as T;
    }
    throw new Error(`Could not parse JSON output from cf CLI: ${trimmed.slice(0, 200)}`);
  }
}

export function extractWorkerOrigin(output: string, workerName: string): string {
  const matches = output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/g) ?? [];
  const origin = matches.find((url) => {
    try {
      return new URL(url).hostname.split(".")[0] === workerName;
    } catch {
      return false;
    }
  });
  if (!origin) {
    throw new Error(`Could not extract workers.dev URL for Worker "${workerName}" from cf deploy output`);
  }
  return origin;
}

export function buildIncompleteMultipartLifecycleRules(days = 7) {
  const maxAgeSeconds = days * 86_400;
  return [
    {
      id: `abort-incomplete-multipart-${days}d`,
      enabled: true,
      conditions: { prefix: "" },
      abortMultipartUploadsTransition: {
        condition: {
          maxAge: maxAgeSeconds,
          type: "Age",
        },
      },
    },
  ];
}

export function parseWorkerRuntimeBindings(versionPayload: unknown): WorkerRuntimeVars {
  const state: WorkerRuntimeVars = {
    deliveryBase: "",
    customDeliveryBase: "",
    customZoneId: "",
    emailFrom: "",
    emailTo: "",
    hasZonePurgeToken: false,
  };
  if (!versionPayload || typeof versionPayload !== "object") return state;
  const record = versionPayload as Record<string, unknown>;
  const resources = record.resources && typeof record.resources === "object"
    ? (record.resources as Record<string, unknown>)
    : record;
  const bindings = Array.isArray(resources.bindings)
    ? resources.bindings
    : Array.isArray(record.bindings)
      ? record.bindings
      : [];

  for (const item of bindings) {
    if (!item || typeof item !== "object") continue;
    const binding = item as Record<string, unknown>;
    const name = typeof binding.name === "string" ? binding.name : "";
    const type = typeof binding.type === "string" ? binding.type : "";
    const text = typeof binding.text === "string" ? binding.text : "";

    if (type === "plain_text") {
      if (name === "DELIVERY_BASE") state.deliveryBase = text;
      else if (name === "CUSTOM_DELIVERY_BASE") state.customDeliveryBase = text;
      else if (name === "CUSTOM_ZONE_ID") state.customZoneId = text;
      else if (name === "EMAIL_FROM") state.emailFrom = text;
      else if (name === "EMAIL_TO") state.emailTo = text;
    } else if (type === "secret_text" && name === "ZONE_PURGE_TOKEN") {
      state.hasZonePurgeToken = true;
    } else if (type === "send_email" && name === "EMAIL") {
      if (typeof binding.destination_address === "string" && binding.destination_address) {
        state.emailDestination = binding.destination_address;
      }
    }
  }
  return state;
}

export interface VerifyManagementAuthOptions {
  maxAttempts?: number;
  retryDelayMs?: number;
}

function isTransientRoutePropagationStatus(status: number): boolean {
  return status === 404 || status >= 500;
}

export async function verifyManagementAuth(
  managementUrl: string,
  adminToken?: string,
  fetchFn: typeof fetch = fetch,
  options: VerifyManagementAuthOptions = {},
): Promise<void> {
  const endpoint = `${managementUrl.replace(/\/+$/, "")}/v1/shows`;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 12);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 3_000);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let retryable = false;
    try {
      const unauth = await fetchFn(endpoint, { method: "GET" });
      if (unauth.status !== 401) {
        const err = new Error(
          `Security check failed: unauthenticated GET ${endpoint} returned HTTP ${unauth.status} (expected 401)`,
        );
        if (isTransientRoutePropagationStatus(unauth.status) && attempt < maxAttempts) {
          retryable = true;
        } else {
          throw err;
        }
      }

      if (!retryable && adminToken) {
        const auth = await fetchFn(endpoint, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${adminToken}`,
            "Castloop-Protocol": String(MANAGEMENT_PROTOCOL),
          },
        });
        if (auth.status !== 200) {
          const err = new Error(
            `Authentication check failed: authenticated GET ${endpoint} returned HTTP ${auth.status} (expected 200)`,
          );
          if (isTransientRoutePropagationStatus(auth.status) && attempt < maxAttempts) {
            retryable = true;
          } else {
            throw err;
          }
        }
      }

      if (!retryable) return;
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message.startsWith("Security check failed:") ||
          error.message.startsWith("Authentication check failed:"))
      ) {
        throw error;
      }
      if (attempt >= maxAttempts) throw error;
    }

    if (retryDelayMs > 0) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, retryDelayMs));
    }
  }
}

export class CloudflareClient implements TokenProvisioner {
  private readonly runner: CommandRunner;
  private readonly repoRoot: string;
  private readonly cfBin: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly retryDelayMs: number;
  private accountId?: string;

  constructor(options: {
    runner?: CommandRunner;
    repoRoot?: string;
    cfBin?: string;
    accountId?: string;
    env?: NodeJS.ProcessEnv;
    retryDelayMs?: number;
  } = {}) {
    this.runner = options.runner ?? defaultCommandRunner;
    this.repoRoot = options.repoRoot ?? REPO_ROOT;
    this.cfBin = options.cfBin ?? resolveCfExecutable(this.repoRoot);
    this.accountId = options.accountId;
    this.baseEnv = { ...(options.env ?? process.env) };
    this.retryDelayMs = options.retryDelayMs ?? 4_000;
  }

  setAccountId(accountId: string): void {
    this.accountId = accountId;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.baseEnv, CI: "true" };
    for (const key of STRIP_R2_ENV_KEYS) {
      delete env[key];
    }
    if (this.accountId) {
      env.CLOUDFLARE_ACCOUNT_ID = this.accountId;
    }
    return env;
  }

  async runCf(
    args: string[],
    options: { cwd?: string; combineOutput?: boolean; secrets?: readonly (string | undefined)[] } = {},
  ): Promise<string> {
    const res = await this.runner([this.cfBin, ...args], {
      cwd: options.cwd ?? this.repoRoot,
      env: this.buildEnv(),
    });
    if (res.code !== 0) {
      const snippet = redactSecrets((res.stderr || res.stdout).slice(-900), options.secrets ?? []);
      const label = `cf ${args.slice(0, 3).join(" ")}`;
      throw new Error(`${label} failed (exit ${res.code}): ${snippet}`);
    }
    return options.combineOutput ? `${res.stdout}\n${res.stderr}` : res.stdout;
  }

  async whoami(): Promise<WhoamiResult> {
    const out = await this.runCf(["auth", "whoami", "--json"]);
    const parsed = parseCfJson<Partial<WhoamiResult>>(out);
    return {
      authenticated: Boolean(parsed.authenticated),
      tokenValid: parsed.tokenValid !== false,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
    };
  }

  async resolveAccount(requestedAccountId?: string): Promise<{ accountId: string; accountName?: string }> {
    const info = await this.whoami();
    if (!info.authenticated || !info.tokenValid) {
      throw new Error(
        "Cloudflare authentication is not active or token is invalid. Run `cf auth login` or set CLOUDFLARE_API_TOKEN first.",
      );
    }

    if (requestedAccountId) {
      const matched = info.accounts.find((a) => a.id === requestedAccountId);
      if (info.accounts.length > 0 && !matched) {
        const listed = info.accounts.map((a) => `  - ${a.id}${a.name ? ` (${a.name})` : ""}`).join("\n");
        throw new Error(
          `Requested --account-id ${requestedAccountId} is not accessible by the active Cloudflare credentials.\nAccessible accounts:\n${listed}`,
        );
      }
      this.accountId = requestedAccountId;
      return { accountId: requestedAccountId, accountName: matched?.name };
    }

    if (info.accounts.length === 1) {
      const only = info.accounts[0]!;
      this.accountId = only.id;
      return { accountId: only.id, accountName: only.name };
    }

    if (info.accounts.length > 1) {
      const listed = info.accounts.map((a) => `  - ${a.id}${a.name ? ` (${a.name})` : ""}`).join("\n");
      throw new Error(
        `Multiple Cloudflare accounts are accessible; re-run with --account-id <id>.\nAvailable accounts:\n${listed}`,
      );
    }

    throw new Error(
      "Could not auto-detect a Cloudflare account from `cf auth whoami`. Re-run with --account-id <id>.",
    );
  }

  private async listPaginatedNames(commandPrefix: string[]): Promise<Set<string>> {
    const names = new Set<string>();
    for (let page = 1; ; page++) {
      const out = await this.runCf([...commandPrefix, "list", "--per-page", "100", "--page", String(page)]);
      const items = parseCfJson<unknown>(out);
      if (!Array.isArray(items)) {
        throw new Error(`Unexpected list response from cf ${commandPrefix.join(" ")} list`);
      }
      for (const item of items) {
        if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
          names.add((item as { name: string }).name);
        }
      }
      if (items.length < 100) return names;
    }
  }

  async listR2Buckets(nameContains?: string): Promise<Set<string>> {
    const args = ["r2", "buckets", "list"];
    if (nameContains) args.push("--name-contains", nameContains);
    const out = await this.runCf(args);
    const parsed = parseCfJson<{ buckets?: Array<{ name?: string }> } | Array<{ name?: string }>>(out);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.buckets) ? parsed.buckets : [];
    const names = new Set<string>();
    for (const bucket of list) {
      if (typeof bucket?.name === "string") names.add(bucket.name);
    }
    return names;
  }

  async inventory(names: ResourceNames): Promise<CloudflareInventory> {
    const [workers, namespaces, buckets] = await Promise.all([
      this.listPaginatedNames(["workers"]),
      this.listPaginatedNames(["durable-objects", "namespaces"]),
      this.listR2Buckets(names.prefix),
    ]);
    return { workers, namespaces, buckets };
  }

  async checkCollisions(names: ResourceNames): Promise<string[]> {
    const inv = await this.inventory(names);
    const collisions: string[] = [];
    for (const w of [names.managementWorker, names.deliveryWorker, names.copierWorker]) {
      if (inv.workers.has(w)) collisions.push(`Worker: ${w}`);
    }
    for (const ns of inv.namespaces) {
      if (ns === names.managementWorker || ns.startsWith(`${names.managementWorker}_`) || ns.startsWith(`${names.prefix}-`)) {
        collisions.push(`Durable Object namespace: ${ns}`);
      }
    }
    for (const b of [names.managementBucket, names.deliveryBucket]) {
      if (inv.buckets.has(b)) collisions.push(`R2 bucket: ${b}`);
    }
    return collisions;
  }

  async checkMissingForUpdate(names: ResourceNames): Promise<string[]> {
    const [workers, buckets] = await Promise.all([
      this.listPaginatedNames(["workers"]),
      this.listR2Buckets(),
    ]);
    const missing: string[] = [];
    for (const w of [names.managementWorker, names.deliveryWorker, names.copierWorker]) {
      if (!workers.has(w)) missing.push(`Worker: ${w}`);
    }
    for (const b of [names.managementBucket, names.deliveryBucket]) {
      if (!buckets.has(b)) missing.push(`R2 bucket: ${b}`);
    }
    return missing;
  }

  async createR2Bucket(name: string): Promise<void> {
    await this.runCf(["r2", "buckets", "create", "--name", name]);
  }

  async verifyR2ManagedDomainDisabled(bucketName: string): Promise<void> {
    const out = await this.runCf(["r2", "buckets", "domains", "managed", "get", bucketName]);
    const parsed = parseCfJson<{ enabled?: boolean }>(out);
    if (parsed.enabled === true) {
      throw new Error(
        `Security check failed: R2 bucket "${bucketName}" has r2.dev public access enabled. Disable r2.dev public access before deploying Workers.`,
      );
    }
  }

  async configureIncompleteMultipartLifecycle(bucketName: string, days = 7): Promise<void> {
    const rules = buildIncompleteMultipartLifecycleRules(days);
    await this.runCf([
      "r2",
      "buckets",
      "lifecycle",
      "replace",
      bucketName,
      "--force",
      "--rules",
      JSON.stringify(rules),
    ]);
  }

  async listAccountTokenPermissionGroups(): Promise<PermissionGroup[]> {
    const out = await this.runCf(["accounts", "tokens", "permission-groups", "list"]);
    const parsed = parseCfJson<unknown>(out);
    if (!Array.isArray(parsed)) {
      throw new Error("Unexpected response from cf accounts tokens permission-groups list");
    }
    return parsed as PermissionGroup[];
  }

  async createAccountToken(name: string, policies: AccountTokenPolicy[]): Promise<CreatedAccountToken> {
    const out = await this.runCf([
      "accounts",
      "tokens",
      "create",
      "--name",
      name,
      "--policies",
      JSON.stringify(policies),
    ]);
    const parsed = parseCfJson<Partial<CreatedAccountToken>>(out);
    if (typeof parsed.id !== "string" || typeof parsed.value !== "string") {
      throw new Error(`Cloudflare API did not return id/value when creating token "${name}"`);
    }
    return { id: parsed.id, value: parsed.value, name: parsed.name };
  }

  async listZones(accountId: string, status = "active"): Promise<CloudflareZone[]> {
    const zones: CloudflareZone[] = [];
    for (let page = 1; ; page++) {
      const out = await this.runCf([
        "zones",
        "list",
        "--account-id",
        accountId,
        "--status",
        status,
        "--per-page",
        "50",
        "--page",
        String(page),
      ]);
      const items = parseCfJson<unknown>(out);
      if (!Array.isArray(items)) {
        throw new Error("Unexpected response from cf zones list");
      }
      for (const item of items) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { id?: unknown }).id === "string" &&
          typeof (item as { name?: unknown }).name === "string"
        ) {
          zones.push(item as CloudflareZone);
        }
      }
      if (items.length < 50) return zones;
    }
  }

  async getZone(zoneId: string): Promise<CloudflareZone> {
    const out = await this.runCf(["zones", "get", "--zone", zoneId]);
    const parsed = parseCfJson<Partial<CloudflareZone>>(out);
    if (typeof parsed.id !== "string" || typeof parsed.name !== "string") {
      throw new Error(`Unexpected response from cf zones get --zone ${zoneId}`);
    }
    return parsed as CloudflareZone;
  }

  async listDnsRecordsExact(zoneId: string, name: string): Promise<CloudflareDnsRecord[]> {
    const out = await this.runCf(["dns", "records", "list", "--zone", zoneId, "--name-exact", name]);
    const parsed = parseCfJson<unknown>(out);
    if (!Array.isArray(parsed)) {
      throw new Error(`Unexpected response from cf dns records list for "${name}"`);
    }
    return parsed.filter(
      (item): item is CloudflareDnsRecord =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as { type?: unknown }).type === "string" &&
        typeof (item as { name?: unknown }).name === "string",
    );
  }

  async listR2CustomDomains(bucketName: string): Promise<R2CustomDomainRecord[]> {
    const out = await this.runCf(["r2", "buckets", "domains", "custom", "list", "--bucket-name", bucketName]);
    const parsed = parseCfJson<{ domains?: unknown } | unknown[]>(out);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray(parsed.domains)
        ? parsed.domains
        : [];
    return list.filter(
      (item): item is R2CustomDomainRecord =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as { domain?: unknown }).domain === "string",
    );
  }

  async createR2CustomDomain(options: {
    bucketName: string;
    domain: string;
    zoneId: string;
    minTls?: "1.2" | "1.3";
  }): Promise<R2CustomDomainRecord> {
    const out = await this.runCf([
      "r2",
      "buckets",
      "domains",
      "custom",
      "create",
      options.bucketName,
      "--domain",
      options.domain,
      "--zone-id",
      options.zoneId,
      "--enabled",
      "--min-tls",
      options.minTls ?? "1.2",
    ]);
    const parsed = parseCfJson<Partial<R2CustomDomainRecord>>(out);
    return {
      domain: typeof parsed.domain === "string" ? parsed.domain : options.domain,
      enabled: parsed.enabled !== false,
      zoneId: parsed.zoneId ?? options.zoneId,
      zoneName: parsed.zoneName,
      minTLS: parsed.minTLS ?? (options.minTls ?? "1.2"),
      status: parsed.status,
    };
  }

  async getR2CustomDomain(bucketName: string, domain: string): Promise<R2CustomDomainRecord> {
    const out = await this.runCf([
      "r2",
      "buckets",
      "domains",
      "custom",
      "get",
      domain,
      "--bucket-name",
      bucketName,
    ]);
    const parsed = parseCfJson<Partial<R2CustomDomainRecord>>(out);
    return {
      domain: typeof parsed.domain === "string" ? parsed.domain : domain,
      enabled: parsed.enabled !== false,
      zoneId: parsed.zoneId,
      zoneName: parsed.zoneName,
      minTLS: parsed.minTLS,
      status: parsed.status,
    };
  }

  async getZoneRulesetEntrypoint(zoneId: string, phase: string): Promise<CloudflareRuleset> {
    const out = await this.runCf(["rulesets", "entrypoint", "get", phase, "--zone", zoneId]);
    const parsed = parseCfJson<Partial<CloudflareRuleset>>(out);
    if (typeof parsed.id !== "string") {
      throw new Error(`Unexpected response from cf rulesets entrypoint get ${phase}`);
    }
    return parsed as CloudflareRuleset;
  }

  async listZoneRulesets(zoneId: string): Promise<CloudflareRuleset[]> {
    const out = await this.runCf(["rulesets", "list", "--zone", zoneId]);
    const parsed = parseCfJson<unknown>(out);
    if (!Array.isArray(parsed)) {
      throw new Error("Unexpected response from cf rulesets list");
    }
    return parsed.filter(
      (item): item is CloudflareRuleset =>
        Boolean(item) && typeof item === "object" && typeof (item as { id?: unknown }).id === "string",
    );
  }

  async createZoneRuleset(
    zoneId: string,
    body: { name: string; kind: "zone"; phase: string; rules: CloudflareRulesetRule[] },
  ): Promise<CloudflareRuleset> {
    const out = await this.runCf(["rulesets", "create", "--zone", zoneId, "--body", JSON.stringify(body)]);
    const parsed = parseCfJson<Partial<CloudflareRuleset>>(out);
    if (typeof parsed.id !== "string") {
      throw new Error("Unexpected response from cf rulesets create");
    }
    return parsed as CloudflareRuleset;
  }

  async createZoneRulesetRule(
    zoneId: string,
    rulesetId: string,
    rule: CloudflareRulesetRule,
  ): Promise<CloudflareRuleset> {
    const out = await this.runCf([
      "rulesets",
      "rules",
      "create",
      rulesetId,
      "--zone",
      zoneId,
      "--body",
      JSON.stringify(rule),
    ]);
    const parsed = parseCfJson<Partial<CloudflareRuleset>>(out);
    if (typeof parsed.id !== "string") {
      throw new Error("Unexpected response from cf rulesets rules create");
    }
    return parsed as CloudflareRuleset;
  }

  async updateZoneRulesetRule(
    zoneId: string,
    rulesetId: string,
    ruleId: string,
    rule: CloudflareRulesetRule,
  ): Promise<CloudflareRuleset> {
    const out = await this.runCf([
      "rulesets",
      "rules",
      "update",
      ruleId,
      "--ruleset-id",
      rulesetId,
      "--zone",
      zoneId,
      "--body",
      JSON.stringify(rule),
    ]);
    const parsed = parseCfJson<Partial<CloudflareRuleset>>(out);
    if (typeof parsed.id !== "string") {
      throw new Error("Unexpected response from cf rulesets rules update");
    }
    return parsed as CloudflareRuleset;
  }

  async inspectWorkerRuntime(workerName: string): Promise<WorkerRuntimeVars> {
    const out = await this.runCf(["workers", "versions", "get", "latest", "--worker", workerName]);
    const parsed = parseCfJson<unknown>(out);
    return parseWorkerRuntimeBindings(parsed);
  }

  private async readCompatibilityDate(role: "placeholder" | "copier" | "management" | "delivery"): Promise<string> {
    const file =
      role === "delivery"
        ? "packages/delivery/wrangler.jsonc"
        : role === "copier"
          ? "packages/worker/wrangler.copier.jsonc"
          : "packages/worker/wrangler.jsonc";
    const parsed = JSON.parse(await readFile(join(this.repoRoot, file), "utf8")) as { compatibility_date?: string };
    if (!parsed.compatibility_date) {
      throw new Error(`Missing compatibility_date in ${file}`);
    }
    return parsed.compatibility_date;
  }

  private async withStagingDirectory<T>(fn: (stagingDir: string) => Promise<T>): Promise<T> {
    const stagingDir = await mkdtemp(join(tmpdir(), "castloop-setup-"));
    try {
      await mkdir(join(stagingDir, "node_modules"), { recursive: true });
      const wranglerTarget = join(this.repoRoot, "node_modules", "wrangler");
      if (existsSync(wranglerTarget)) {
        await symlink(wranglerTarget, join(stagingDir, "node_modules", "wrangler"), "dir");
      }
      const cfTarget = join(this.repoRoot, "node_modules", "cf");
      if (existsSync(cfTarget)) {
        await symlink(cfTarget, join(stagingDir, "node_modules", "cf"), "dir");
      }
      const rootPkg = JSON.parse(await readFile(join(this.repoRoot, "package.json"), "utf8")) as {
        devDependencies?: Record<string, string>;
      };
      await writeFile(
        join(stagingDir, "package.json"),
        JSON.stringify({
          type: "module",
          devDependencies: {
            wrangler: rootPkg.devDependencies?.wrangler ?? "latest",
          },
        }),
      );
      await copyFile(
        join(SCRIPT_DIR, "cloudflare.config.ts.template"),
        join(stagingDir, "cloudflare.config.ts"),
      );
      return await fn(stagingDir);
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  private entrySource(stagingDir: string, role: "placeholder" | "copier" | "management" | "delivery"): string {
    if (role === "placeholder") {
      return "export default { fetch() { return new Response(null, { status: 404 }); } };\n";
    }
    const target =
      role === "copier"
        ? join(this.repoRoot, "packages/worker/src/copier")
        : role === "management"
          ? join(this.repoRoot, "packages/worker/src/index")
          : join(this.repoRoot, "packages/delivery/src/index");
    let rel = relative(stagingDir, target).replace(/\\/g, "/");
    if (!rel.startsWith(".")) rel = `./${rel}`;
    if (role === "management") {
      return `export { default, ShowDO, Notifier, Routing } from ${JSON.stringify(rel)};\n`;
    }
    return `export { default } from ${JSON.stringify(rel)};\n`;
  }

  private async deployRole(options: {
    stagingDir: string;
    role: "placeholder" | "copier" | "management" | "delivery";
    accountId: string;
    names: ResourceNames;
    runtime: WorkerRuntimeVars;
    secrets?: Record<string, string>;
    log: (message: string) => void;
  }): Promise<string> {
    const { stagingDir, role, accountId, names, runtime, secrets, log } = options;
    const compatibilityDate = await this.readCompatibilityDate(role);
    await writeFile(
      join(stagingDir, "run.json"),
      JSON.stringify({
        role,
        accountId,
        managementWorker: names.managementWorker,
        deliveryWorker: names.deliveryWorker,
        copierWorker: names.copierWorker,
        managementBucket: names.managementBucket,
        deliveryBucket: names.deliveryBucket,
        deliveryBase: runtime.deliveryBase,
        customDeliveryBase: runtime.customDeliveryBase,
        customZoneId: runtime.customZoneId,
        emailFrom: runtime.emailFrom,
        emailTo: runtime.emailTo,
        compatibilityDate,
        includeZonePurgeToken: runtime.hasZonePurgeToken,
        emailDestination: runtime.emailDestination,
      }),
    );
    await writeFile(join(stagingDir, "entry.ts"), this.entrySource(stagingDir, role));

    const args = ["deploy", "--no-provision"];
    const secretValues = secrets ? Object.values(secrets) : [];
    const secretsPath = join(stagingDir, "secrets.json");
    if (secrets) {
      await writeFile(secretsPath, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
      args.push("--secrets-file", "secrets.json");
    }

    log(`Deploying ${role} Worker...`);
    try {
      await this.runCf([...args, "--dry-run"], { cwd: stagingDir, combineOutput: true, secrets: secretValues });
      try {
        return await this.runCf(args, { cwd: stagingDir, combineOutput: true, secrets: secretValues });
      } catch (error) {
        if (!String(error).includes("[10007]")) throw error;
        log(`Transient Cloudflare lookup error [10007] while deploying ${role}; retrying...`);
        if (this.retryDelayMs > 0) await delay(this.retryDelayMs);
        return await this.runCf(args, { cwd: stagingDir, combineOutput: true, secrets: secretValues });
      }
    } finally {
      if (secrets) {
        await unlink(secretsPath).catch((error) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
      }
    }
  }

  async deployCreate(options: {
    accountId: string;
    names: ResourceNames;
    copierR2: R2KeyPair;
    adminToken: string;
    customDeliveryBase?: string;
    customZoneId?: string;
    zonePurgeToken?: string;
    log?: (message: string) => void;
  }): Promise<{ managementUrl: string; deliveryBase: string }> {
    const log = options.log ?? console.log;
    return this.withStagingDirectory(async (stagingDir) => {
      const emptyRuntime: WorkerRuntimeVars = {
        deliveryBase: "",
        customDeliveryBase: "",
        customZoneId: "",
        emailFrom: "",
        emailTo: "",
        hasZonePurgeToken: false,
      };
      const placeholderOut = await this.deployRole({
        stagingDir,
        role: "placeholder",
        accountId: options.accountId,
        names: options.names,
        runtime: emptyRuntime,
        log,
      });
      const deliveryBase = extractWorkerOrigin(placeholderOut, options.names.deliveryWorker);

      await this.deployRole({
        stagingDir,
        role: "copier",
        accountId: options.accountId,
        names: options.names,
        runtime: { ...emptyRuntime, deliveryBase },
        secrets: {
          CASTLOOP_WORKER_R2_ACCESS_KEY_ID: options.copierR2.accessKeyId,
          CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY: options.copierR2.secretAccessKey,
        },
        log,
      });

      const managementSecrets: Record<string, string> = { ADMIN_TOKEN: options.adminToken };
      if (options.zonePurgeToken) {
        managementSecrets.ZONE_PURGE_TOKEN = options.zonePurgeToken;
      }

      const managementOut = await this.deployRole({
        stagingDir,
        role: "management",
        accountId: options.accountId,
        names: options.names,
        runtime: {
          ...emptyRuntime,
          deliveryBase,
          customDeliveryBase: options.customDeliveryBase ?? "",
          customZoneId: options.customZoneId ?? "",
          hasZonePurgeToken: Boolean(options.zonePurgeToken),
        },
        secrets: managementSecrets,
        log,
      });
      const managementUrl = extractWorkerOrigin(managementOut, options.names.managementWorker);

      await this.deployRole({
        stagingDir,
        role: "delivery",
        accountId: options.accountId,
        names: options.names,
        runtime: {
          ...emptyRuntime,
          deliveryBase,
          customDeliveryBase: options.customDeliveryBase ?? "",
        },
        log,
      });

      return { managementUrl, deliveryBase };
    });
  }

  async deployUpdate(options: {
    accountId: string;
    names: ResourceNames;
    managementRuntime: WorkerRuntimeVars;
    deliveryRuntime: WorkerRuntimeVars;
    zonePurgeToken?: string;
    log?: (message: string) => void;
  }): Promise<{ managementUrl: string; deliveryBase: string }> {
    const log = options.log ?? console.log;
    return this.withStagingDirectory(async (stagingDir) => {
      const mergedRuntime: WorkerRuntimeVars = {
        ...options.managementRuntime,
        customDeliveryBase:
          options.managementRuntime.customDeliveryBase || options.deliveryRuntime.customDeliveryBase,
        hasZonePurgeToken:
          options.managementRuntime.hasZonePurgeToken || Boolean(options.zonePurgeToken),
      };

      await this.deployRole({
        stagingDir,
        role: "copier",
        accountId: options.accountId,
        names: options.names,
        runtime: mergedRuntime,
        log,
      });

      const managementOut = await this.deployRole({
        stagingDir,
        role: "management",
        accountId: options.accountId,
        names: options.names,
        runtime: mergedRuntime,
        secrets: options.zonePurgeToken ? { ZONE_PURGE_TOKEN: options.zonePurgeToken } : undefined,
        log,
      });
      const managementUrl = extractWorkerOrigin(managementOut, options.names.managementWorker);

      const deliveryOut = await this.deployRole({
        stagingDir,
        role: "delivery",
        accountId: options.accountId,
        names: options.names,
        runtime: {
          ...mergedRuntime,
          customDeliveryBase: mergedRuntime.customDeliveryBase,
        },
        log,
      });
      const deliveryBase =
        mergedRuntime.deliveryBase || extractWorkerOrigin(deliveryOut, options.names.deliveryWorker);

      return { managementUrl, deliveryBase };
    });
  }
}
