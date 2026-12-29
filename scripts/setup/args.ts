import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

export class SetupUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupUsageError";
  }
}

export interface SetupOptions {
  mode: "create" | "update";
  prefix?: string;
  accountId?: string;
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

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/;
// Max 61 chars so derived "<prefix>-m", "<prefix>-d", "<prefix>-c" are 3..63 chars
// and satisfy both Cloudflare Worker and R2 bucket naming rules.
const PREFIX_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,59}[a-z0-9])?$/;

export function defaultWorkspacePath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const home = env.HOME || homedir();
  return join(home, "castloop-workspace");
}

export function validateAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (!ACCOUNT_ID_PATTERN.test(trimmed)) {
    throw new SetupUsageError("Invalid --account-id: expected 32 lowercase hexadecimal characters");
  }
  return trimmed;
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

  return {
    mode,
    prefix,
    accountId,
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
    "Usage: bun run setup [options]",
    "",
    "Provision or update a Castloop installation on Cloudflare (workers.dev).",
    "",
    "Options:",
    "  --prefix <name>       Installation prefix (1-61 chars: a-z, 0-9, internal hyphens).",
    "                        Derives Workers (<prefix>-m, -d, -c) and R2 buckets (<prefix>-m, -d).",
    "  --account-id <id>     Cloudflare Account ID (auto-detected when one account is accessible).",
    "  --workspace <dir>     Local Castloop CLI workspace directory (default: ~/castloop-workspace).",
    "  --manual-r2-keys      Provide pre-created R2 S3 credentials via env vars or TTY prompts",
    "                        instead of auto-creating Account Owned API Tokens.",
    "  --update              Redeploy Workers for an existing installation without recreating",
    "                        buckets or rotating credentials.",
    "  --dry-run             Run preflight checks and print the execution plan without mutating",
    "                        Cloudflare resources or local files.",
    "  --force               Overwrite existing credentials.toml entries without prompting.",
    "  -h, --help            Show this help message.",
    "",
    "Environment variables for --manual-r2-keys (optional; otherwise prompted on TTY):",
    "  CASTLOOP_CLI_R2_ACCESS_KEY_ID",
    "  CASTLOOP_CLI_R2_SECRET_ACCESS_KEY",
    "  CASTLOOP_WORKER_R2_ACCESS_KEY_ID",
    "  CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY",
  ].join("\n");
}

export interface DryRunPlan {
  mode: "create" | "update";
  accountId: string;
  accountName?: string;
  names: ResourceNames;
  workspace: string;
  credentialMode: "auto" | "manual" | "preserve";
  credentialsPath: string;
  preservedVars?: {
    deliveryBase: string;
    customDeliveryBase: string;
    customZoneId: string;
    emailFrom: string;
    emailTo: string;
  };
}

export function formatDryRunPlan(plan: DryRunPlan): string {
  const accountLabel = plan.accountName ? `${plan.accountId} (${plan.accountName})` : plan.accountId;
  const lines = [
    `Castloop setup plan (${plan.mode} mode, dry-run)`,
    `  Account:           ${accountLabel}`,
    `  Prefix:            ${plan.names.prefix}`,
    `  Workers:           ${plan.names.managementWorker} (management), ${plan.names.deliveryWorker} (delivery), ${plan.names.copierWorker} (copier)`,
    `  R2 Buckets:        ${plan.names.managementBucket} (management), ${plan.names.deliveryBucket} (delivery)`,
    `  R2 Credentials:    ${plan.credentialMode === "auto" ? "auto (least-privilege Account Owned API Tokens)" : plan.credentialMode === "manual" ? "manual (env vars / TTY prompt)" : "preserve existing Worker secrets"}`,
    `  Workspace:         ${plan.workspace}`,
    `  Credentials file:  ${plan.credentialsPath}`,
  ];
  if (plan.mode === "create") {
    lines.push(
      "  Actions:",
      "    1. Create management & delivery R2 buckets, verify r2.dev disabled, apply 7-day incomplete-multipart rule.",
      "    2. Provision CLI and Copier R2 S3 credentials and generate ADMIN_TOKEN.",
      "    3. Deploy placeholder -> copier -> management -> delivery Workers.",
      "    4. Verify HTTP 401 unauthenticated and HTTP 200 authenticated management checks.",
      "    5. Write .castloop/config.toml, .castloop/installation.json, and credentials.toml.",
    );
  } else {
    lines.push(
      "  Actions:",
      "    1. Preserve existing runtime variables and secrets on Cloudflare.",
      "    2. Redeploy copier -> management -> delivery Workers in order.",
      "    3. Verify management endpoint reachability.",
    );
    if (plan.preservedVars) {
      lines.push(
        `  Preserved DELIVERY_BASE:        ${plan.preservedVars.deliveryBase || "(empty)"}`,
        `  Preserved CUSTOM_DELIVERY_BASE: ${plan.preservedVars.customDeliveryBase || "(empty)"}`,
      );
    }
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
