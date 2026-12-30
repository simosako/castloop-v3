import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

export class SetupUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupUsageError";
  }
}

export interface NormalizedCustomDomain {
  hostname: string;
  origin: string;
}

export interface SetupOptions {
  mode: "create" | "update";
  prefix?: string;
  accountId?: string;
  customDomain?: NormalizedCustomDomain;
  zoneId?: string;
  workspace: string;
  workspaceExplicit: boolean;
  manualR2Keys: boolean;
  dryRun: boolean;
  force: boolean;
  help: boolean;
}

export interface ResourceNames {
  prefix: string;
  managementWorker: string;
  deliveryWorker: string;
  copierWorker: string;
  managementBucket: string;
  deliveryBucket: string;
}

const HEX_32_PATTERN = /^[a-f0-9]{32}$/;
// Max 61 chars so derived "<prefix>-m", "<prefix>-d", "<prefix>-c" are 3..63 chars
// and satisfy both Cloudflare Worker and R2 bucket naming rules.
const PREFIX_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,59}[a-z0-9])?$/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function defaultWorkspacePath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const home = env.HOME || homedir();
  return join(home, "podaerie-workspace");
}

export function validateAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (!HEX_32_PATTERN.test(trimmed)) {
    throw new SetupUsageError("Invalid --account-id: expected 32 lowercase hexadecimal characters");
  }
  return trimmed;
}

export function validateZoneId(zoneId: string): string {
  const trimmed = zoneId.trim();
  if (!HEX_32_PATTERN.test(trimmed)) {
    throw new SetupUsageError("Invalid --zone-id: expected 32 lowercase hexadecimal characters");
  }
  return trimmed;
}

export function normalizeCustomDomain(raw: string): NormalizedCustomDomain {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SetupUsageError("Invalid --custom-domain: hostname cannot be empty");
  }
  if (/\s/.test(trimmed)) {
    throw new SetupUsageError(`Invalid --custom-domain "${raw}": whitespace is not allowed`);
  }

  let candidate = trimmed;
  let hadHttpsOrigin = false;
  if (candidate.includes("://")) {
    if (!/^https:\/\//i.test(candidate)) {
      throw new SetupUsageError(
        `Invalid --custom-domain "${raw}": only bare hostnames or https:// origins are allowed`,
      );
    }
    hadHttpsOrigin = true;
    candidate = candidate.slice("https://".length);
    if (candidate.endsWith("/")) {
      candidate = candidate.slice(0, -1);
    }
  }

  if (/[/?#@:*[\]]/.test(candidate)) {
    throw new SetupUsageError(
      `Invalid --custom-domain "${raw}": paths, queries, fragments, ports, credentials, wildcards, and IP literals are not allowed`,
    );
  }

  const hostname = candidate.toLowerCase();
  if (!hostname || hostname.length > 253) {
    throw new SetupUsageError(`Invalid --custom-domain "${raw}": hostname length must be 1..253 characters`);
  }

  const labels = hostname.split(".");
  if (labels.length < 2) {
    throw new SetupUsageError(
      `Invalid --custom-domain "${raw}": expected a public domain name with at least two labels (e.g. podcasts.example.com)`,
    );
  }
  for (const label of labels) {
    if (!DNS_LABEL_PATTERN.test(label)) {
      throw new SetupUsageError(
        `Invalid --custom-domain "${raw}": invalid DNS label "${label}"`,
      );
    }
  }

  const tld = labels[labels.length - 1]!;
  if (/^\d+$/.test(tld)) {
    throw new SetupUsageError(
      `Invalid --custom-domain "${raw}": IP literals and numeric TLDs are not allowed`,
    );
  }

  if (
    hostname === "workers.dev" ||
    hostname.endsWith(".workers.dev") ||
    hostname === "r2.dev" ||
    hostname.endsWith(".r2.dev")
  ) {
    throw new SetupUsageError(
      `Invalid --custom-domain "${raw}": *.workers.dev and *.r2.dev domains cannot be used as a custom delivery domain`,
    );
  }

  // Confirm WHATWG URL compatibility with the normalized origin.
  const origin = `https://${hostname}`;
  try {
    const parsed = new URL(origin);
    if (parsed.hostname !== hostname || parsed.port !== "" || (hadHttpsOrigin && parsed.pathname !== "/")) {
      throw new Error("mismatch");
    }
  } catch {
    throw new SetupUsageError(`Invalid --custom-domain "${raw}": not a valid HTTPS hostname`);
  }

  return { hostname, origin };
}

export function validatePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (!trimmed) {
    throw new SetupUsageError("Prefix cannot be empty");
  }
  if (trimmed.length > 61) {
    throw new SetupUsageError(
      `Invalid prefix "${trimmed}": must be at most 61 characters so derived names (<prefix>-m/-d/-c) fit within 63 characters`,
    );
  }
  if (!PREFIX_PATTERN.test(trimmed)) {
    throw new SetupUsageError(
      `Invalid prefix "${trimmed}": use only lowercase letters, digits, and internal hyphens (must start and end with a letter or digit)`,
    );
  }
  return trimmed;
}

export function deriveResourceNames(prefix: string): ResourceNames {
  const valid = validatePrefix(prefix);
  return {
    prefix: valid,
    managementWorker: `${valid}-m`,
    deliveryWorker: `${valid}-d`,
    copierWorker: `${valid}-c`,
    managementBucket: `${valid}-m`,
    deliveryBucket: `${valid}-d`,
  };
}

export function parseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): SetupOptions {
  let mode: "create" | "update" = "create";
  let prefix: string | undefined;
  let accountId: string | undefined;
  let customDomain: NormalizedCustomDomain | undefined;
  let zoneId: string | undefined;
  let workspace = defaultWorkspacePath(env);
  let workspaceExplicit = false;
  let manualR2Keys = false;
  let dryRun = false;
  let force = false;
  let help = false;

  const takeValue = (index: number, flag: string, inline?: string): [string, number] => {
    if (inline !== undefined) {
      if (!inline) throw new SetupUsageError(`Missing value for ${flag}`);
      return [inline, index];
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("-")) {
      throw new SetupUsageError(`Missing value for ${flag}`);
    }
    return [next, index + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : undefined;

    switch (flag) {
      case "-h":
      case "--help":
        help = true;
        break;
      case "--update":
        if (inline !== undefined) throw new SetupUsageError(`${flag} does not take a value`);
        mode = "update";
        break;
      case "--manual-r2-keys":
        if (inline !== undefined) throw new SetupUsageError(`${flag} does not take a value`);
        manualR2Keys = true;
        break;
      case "--dry-run":
        if (inline !== undefined) throw new SetupUsageError(`${flag} does not take a value`);
        dryRun = true;
        break;
      case "--force":
        if (inline !== undefined) throw new SetupUsageError(`${flag} does not take a value`);
        force = true;
        break;
      case "--prefix": {
        const [value, nextIndex] = takeValue(i, flag, inline);
        prefix = validatePrefix(value);
        i = nextIndex;
        break;
      }
      case "--account-id": {
        const [value, nextIndex] = takeValue(i, flag, inline);
        accountId = validateAccountId(value);
        i = nextIndex;
        break;
      }
      case "--custom-domain": {
        const [value, nextIndex] = takeValue(i, flag, inline);
        customDomain = normalizeCustomDomain(value);
        i = nextIndex;
        break;
      }
      case "--zone-id": {
        const [value, nextIndex] = takeValue(i, flag, inline);
        zoneId = validateZoneId(value);
        i = nextIndex;
        break;
      }
      case "--workspace": {
        const [value, nextIndex] = takeValue(i, flag, inline);
        workspace = resolve(value);
        workspaceExplicit = true;
        i = nextIndex;
        break;
      }
      default:
        throw new SetupUsageError(`Unknown argument: ${raw}`);
    }
  }

  if (mode === "update" && manualR2Keys) {
    throw new SetupUsageError("--manual-r2-keys cannot be combined with --update (updates preserve existing secrets)");
  }
  if (zoneId && !customDomain) {
    throw new SetupUsageError("--zone-id requires --custom-domain <host>");
  }

  return {
    mode,
    prefix,
    accountId,
    customDomain,
    zoneId,
    workspace: resolve(workspace),
    workspaceExplicit,
    manualR2Keys,
    dryRun,
    force,
    help,
  };
}

export function usageText(): string {
  return [
    "Usage: podaerie setup [options]",
    "",
    "Provision or update a PodAerie installation on Cloudflare (workers.dev or custom domain).",
    "",
    "Options:",
    "  --prefix <name>          Installation prefix (1-61 chars: a-z, 0-9, internal hyphens).",
    "                           Derives Workers (<prefix>-m, -d, -c) and R2 buckets (<prefix>-m, -d).",
    "  --account-id <id>        Cloudflare Account ID (auto-detected when one account is accessible).",
    "  --custom-domain <host>   Configure an R2 custom delivery domain (bare host or https://<host>),",
    "                           Cache Rule, and zone-scoped ZONE_PURGE_TOKEN (works in create and --update).",
    "  --zone-id <id>           Cloudflare Zone ID for --custom-domain (auto-detected from active zones).",
    "  --workspace <dir>        Local PodAerie CLI workspace directory (default: ~/podaerie-workspace).",
    "  --manual-r2-keys         Provide pre-created R2 S3 credentials via env vars or TTY prompts",
    "                           instead of auto-creating Account Owned API Tokens.",
    "  --update                 Redeploy Workers for an existing installation without recreating",
    "                           buckets or rotating credentials.",
    "  --dry-run                Run preflight checks and print the execution plan without mutating",
    "                           Cloudflare resources or local files.",
    "  --force                  Overwrite existing credentials.toml entries without prompting.",
    "  -h, --help               Show this help message.",
    "",
    "Environment variables for --manual-r2-keys (optional; otherwise prompted on TTY):",
    "  PODAERIE_CLI_R2_ACCESS_KEY_ID",
    "  PODAERIE_CLI_R2_SECRET_ACCESS_KEY",
    "  PODAERIE_WORKER_R2_ACCESS_KEY_ID",
    "  PODAERIE_WORKER_R2_SECRET_ACCESS_KEY",
  ].join("\n");
}

export interface DryRunCustomDomainPlan {
  hostname: string;
  origin: string;
  zoneId: string;
  zoneName?: string;
  r2DomainAction: "attach" | "already-attached";
  dnsCheck: "clear" | "skipped-attached";
  cacheRuleAction: "create-entrypoint" | "add-rule" | "update-rule" | "noop";
  cacheRuleRef: string;
  purgeTokenAction: "create" | "preserve";
}

export interface DryRunPlan {
  mode: "create" | "update";
  accountId: string;
  accountName?: string;
  names: ResourceNames;
  workspace: string;
  credentialMode: "auto" | "manual" | "preserve";
  credentialsPath: string;
  customDomain?: DryRunCustomDomainPlan;
  preservedVars?: {
    deliveryBase: string;
    customDeliveryBase: string;
    customZoneId: string;
    emailFrom: string;
    emailTo: string;
  };
}

function describeCacheRuleAction(action: DryRunCustomDomainPlan["cacheRuleAction"], ref: string): string {
  switch (action) {
    case "create-entrypoint":
      return `create zone http_request_cache_settings entrypoint with rule ${ref}`;
    case "add-rule":
      return `append single rule ${ref} (preserving existing Cache Rules)`;
    case "update-rule":
      return `update single rule ${ref} in place (preserving existing Cache Rules)`;
    case "noop":
      return `already up to date (${ref})`;
  }
}

export function formatDryRunPlan(plan: DryRunPlan): string {
  const accountLabel = plan.accountName ? `${plan.accountId} (${plan.accountName})` : plan.accountId;
  const lines = [
    `PodAerie setup plan (${plan.mode} mode, dry-run)`,
    `  Account:           ${accountLabel}`,
    `  Prefix:            ${plan.names.prefix}`,
    `  Workers:           ${plan.names.managementWorker} (management), ${plan.names.deliveryWorker} (delivery), ${plan.names.copierWorker} (copier)`,
    `  R2 Buckets:        ${plan.names.managementBucket} (management), ${plan.names.deliveryBucket} (delivery)`,
    `  R2 Credentials:    ${plan.credentialMode === "auto" ? "auto (least-privilege Account Owned API Tokens)" : plan.credentialMode === "manual" ? "manual (env vars / TTY prompt)" : "preserve existing Worker secrets"}`,
    `  Workspace:         ${plan.workspace}`,
    `  Credentials file:  ${plan.credentialsPath}`,
  ];
  if (plan.customDomain) {
    const cd = plan.customDomain;
    const zoneLabel = cd.zoneName ? `${cd.zoneId} (${cd.zoneName})` : cd.zoneId;
    lines.push(
      `  Custom domain:     ${cd.origin}`,
      `  Zone:              ${zoneLabel}`,
      `  DNS preflight:     ${cd.dnsCheck === "clear" ? `clear (no existing DNS record at ${cd.hostname})` : `skipped (${cd.hostname} already attached to ${plan.names.deliveryBucket})`}`,
      `  R2 custom domain:  ${cd.r2DomainAction === "attach" ? `attach ${cd.hostname} to ${plan.names.deliveryBucket} (enabled, min TLS 1.2)` : `already attached to ${plan.names.deliveryBucket} (idempotent)`}`,
      `  Cache Rule:        ${describeCacheRuleAction(cd.cacheRuleAction, cd.cacheRuleRef)}`,
      `  ZONE_PURGE_TOKEN:  ${cd.purgeTokenAction === "create" ? `create zone-scoped Cache Purge token (${plan.names.prefix}-zone-purge) on management Worker` : "preserve existing management Worker secret"}`,
    );
  }
  if (plan.mode === "create") {
    lines.push("  Actions:");
    let step = 1;
    lines.push(
      `    ${step++}. Create management & delivery R2 buckets, verify r2.dev disabled, apply 7-day incomplete-multipart rule.`,
      `    ${step++}. Provision CLI and Copier R2 S3 credentials and generate ADMIN_TOKEN.`,
    );
    if (plan.customDomain) {
      lines.push(
        `    ${step++}. Attach R2 custom domain ${plan.customDomain.hostname}, reconcile Cache Rule (${plan.customDomain.cacheRuleRef}), and provision zone-scoped ZONE_PURGE_TOKEN.`,
      );
    }
    lines.push(
      `    ${step++}. Deploy placeholder -> copier -> management -> delivery Workers${plan.customDomain ? " with CUSTOM_DELIVERY_BASE, CUSTOM_ZONE_ID, and ZONE_PURGE_TOKEN" : ""}.`,
      `    ${step++}. Verify HTTP 401 unauthenticated and HTTP 200 authenticated management checks.`,
      `    ${step++}. Write .podaerie/config.toml (keeping workers.dev delivery_base), .podaerie/installation.json, and credentials.toml.`,
    );
  } else {
    lines.push("  Actions:");
    let step = 1;
    if (plan.customDomain) {
      lines.push(
        `    ${step++}. Reconcile R2 custom domain ${plan.customDomain.hostname}, Cache Rule (${plan.customDomain.cacheRuleRef}), and ZONE_PURGE_TOKEN (${plan.customDomain.purgeTokenAction}).`,
      );
    }
    lines.push(
      `    ${step++}. Preserve existing runtime variables and secrets on Cloudflare.`,
      `    ${step++}. Redeploy copier -> management -> delivery Workers in order${plan.customDomain ? ` with CUSTOM_DELIVERY_BASE=${plan.customDomain.origin} and CUSTOM_ZONE_ID=${plan.customDomain.zoneId}` : ""}.`,
      `    ${step++}. Verify management endpoint reachability and update .podaerie/installation.json.`,
    );
    if (plan.preservedVars) {
      lines.push(
        `  Preserved DELIVERY_BASE:        ${plan.preservedVars.deliveryBase || "(empty)"}`,
        `  Preserved CUSTOM_DELIVERY_BASE: ${plan.preservedVars.customDeliveryBase || "(empty)"}`,
      );
    }
  }
  if (plan.customDomain) {
    lines.push(
      `  Note: Existing Shows remain on workers.dev until you run \`podaerie delivery migrate --to ${plan.customDomain.origin}\`.`,
    );
  }
  lines.push("Dry-run complete: no Cloudflare resources or local files were modified.");
  return lines.join("\n");
}

export async function promptText(
  label: string,
  defaultValue?: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  if (!(input as NodeJS.ReadStream).isTTY || !(output as NodeJS.WriteStream).isTTY) {
    throw new SetupUsageError(`A terminal is required to prompt for ${label}; pass the corresponding CLI flag instead`);
  }
  const rl = createInterface({ input, output });
  try {
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    const answer = (await rl.question(`${label}${suffix}: `)).trim();
    return answer || defaultValue || "";
  } finally {
    rl.close();
  }
}

export async function promptConfirm(
  label: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<boolean> {
  if (!(input as NodeJS.ReadStream).isTTY || !(output as NodeJS.WriteStream).isTTY) {
    return false;
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`${label} [y/N]: `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}
