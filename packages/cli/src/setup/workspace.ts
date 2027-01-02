import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { credentialsDirectory, readConfig, readCredentialsFile, setConfigValue, setSecret } from "../config";
import type { ResourceNames } from "./args";

export interface InstallationManifest {
  version: 1;
  account_id: string;
  prefix: string;
  workers: {
    management: string;
    delivery: string;
    copier: string;
  };
  buckets: {
    management: string;
    delivery: string;
  };
  management_url: string;
  delivery_base: string;
  custom_delivery_base?: string;
  custom_zone_id?: string;
  deployed_version?: string;
  deployed_at?: string;
}

const FORBIDDEN_MANIFEST_KEYS = new Set([
  "admin_token",
  "ADMIN_TOKEN",
  "r2_access_key_id",
  "r2_secret_access_key",
  "PODAERIE_CLI_R2_ACCESS_KEY_ID",
  "PODAERIE_CLI_R2_SECRET_ACCESS_KEY",
  "PODAERIE_WORKER_R2_ACCESS_KEY_ID",
  "PODAERIE_WORKER_R2_SECRET_ACCESS_KEY",
  "CLOUDFLARE_API_TOKEN",
  "ZONE_PURGE_TOKEN",
  "zone_purge_token",
  "token",
  "secret",
]);

async function atomicWrite(path: string, contents: string, mode: number): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: "wx", mode });
    await rename(temporary, path);
    if (process.platform !== "win32") {
      await chmod(path, mode);
    }
  } finally {
    await unlink(temporary).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
  }
}

export function manifestPath(workspace: string): string {
  return join(workspace, ".podaerie", "installation.json");
}

export function credentialsFilePath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return join(credentialsDirectory(env), "credentials.toml");
}

export async function readInstallationManifest(workspace: string): Promise<InstallationManifest | null> {
  try {
    const raw = JSON.parse(await readFile(manifestPath(workspace), "utf8")) as Partial<InstallationManifest>;
    if (
      raw.version !== 1 ||
      typeof raw.account_id !== "string" ||
      typeof raw.prefix !== "string" ||
      typeof raw.management_url !== "string" ||
      typeof raw.delivery_base !== "string" ||
      !raw.workers ||
      !raw.buckets ||
      typeof raw.workers.management !== "string" ||
      typeof raw.workers.delivery !== "string" ||
      typeof raw.workers.copier !== "string" ||
      typeof raw.buckets.management !== "string" ||
      typeof raw.buckets.delivery !== "string" ||
      (raw.custom_delivery_base !== undefined && typeof raw.custom_delivery_base !== "string") ||
      (raw.custom_zone_id !== undefined && typeof raw.custom_zone_id !== "string") ||
      (raw.deployed_version !== undefined && typeof raw.deployed_version !== "string") ||
      (raw.deployed_at !== undefined && typeof raw.deployed_at !== "string")
    ) {
      throw new Error(`Invalid installation manifest at ${manifestPath(workspace)}`);
    }
    return raw as InstallationManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writeInstallationManifest(workspace: string, manifest: InstallationManifest): Promise<void> {
  for (const key of Object.keys(manifest)) {
    if (FORBIDDEN_MANIFEST_KEYS.has(key)) {
      throw new Error(`Refusing to write secret key "${key}" to installation manifest`);
    }
  }
  await mkdir(join(workspace, ".podaerie"), { recursive: true });
  await atomicWrite(manifestPath(workspace), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
}

export async function initializeWorkspaceFiles(
  workspace: string,
  config: {
    managementUrl: string;
    accountId: string;
    managementBucket: string;
    deliveryBucket: string;
    deliveryBase?: string;
    profile?: string;
  },
): Promise<void> {
  const dir = join(workspace, ".podaerie");
  await mkdir(dir, { recursive: true });

  const configPath = join(dir, "config.toml");
  try {
    await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(configPath, "# Nonsecret installation configuration\n", { flag: "wx", mode: 0o600 });
  }

  const statePath = join(dir, "state.json");
  try {
    await readFile(statePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(statePath, '{"version":1,"shows":{}}\n', { flag: "wx", mode: 0o600 });
  }

  await setConfigValue(workspace, "management_url", config.managementUrl);
  await setConfigValue(workspace, "account_id", config.accountId);
  await setConfigValue(workspace, "management_bucket", config.managementBucket);
  await setConfigValue(workspace, "delivery_bucket", config.deliveryBucket);
  if (config.deliveryBase) await setConfigValue(workspace, "delivery_base", config.deliveryBase);
  if (config.profile) await setConfigValue(workspace, "profile", config.profile);
}

export async function readWorkspaceFallbackConfig(workspace: string): Promise<{
  accountId?: string;
  managementUrl?: string;
  managementBucket?: string;
  deliveryBucket?: string;
  deliveryBase?: string;
  profile?: string;
} | null> {
  try {
    const cfg = await readConfig(workspace);
    return {
      accountId: cfg.account_id,
      managementUrl: cfg.management_url,
      managementBucket: cfg.management_bucket,
      deliveryBucket: cfg.delivery_bucket,
      deliveryBase: cfg.delivery_base,
      profile: cfg.profile,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readRawCredentialsFile(
  credDir: string,
  profile?: string,
): Promise<Partial<Record<"admin_token" | "r2_access_key_id" | "r2_secret_access_key", string>>> {
  const parsed = await readCredentialsFile(credDir);
  return profile !== undefined ? (parsed.profiles[profile] ?? {}) : parsed.legacy;
}

export async function writeLocalCredentials(options: {
  credDir: string;
  profile?: string;
  secrets: {
    admin_token: string;
    r2_access_key_id: string;
    r2_secret_access_key: string;
  };
  force: boolean;
  confirmOverwrite?: (path: string) => Promise<boolean>;
}): Promise<{ written: boolean; path: string }> {
  const path = join(options.credDir, "credentials.toml");
  const existing = await readRawCredentialsFile(options.credDir, options.profile);
  const hasExisting = Boolean(existing.admin_token || existing.r2_access_key_id || existing.r2_secret_access_key);
  const differs =
    hasExisting &&
    (existing.admin_token !== options.secrets.admin_token ||
      existing.r2_access_key_id !== options.secrets.r2_access_key_id ||
      existing.r2_secret_access_key !== options.secrets.r2_secret_access_key);

  if (differs && !options.force) {
    const confirmed = options.confirmOverwrite ? await options.confirmOverwrite(path) : false;
    if (!confirmed) {
      const target = options.profile ? `profile "${options.profile}" in ${path}` : path;
      throw new Error(
        `Refusing to overwrite existing credentials for ${target}. Re-run with --force to replace them, or set PODAERIE_ADMIN_TOKEN / PODAERIE_CLI_R2_* environment variables manually.`,
      );
    }
  }

  await setSecret(options.credDir, "admin_token", options.secrets.admin_token, options.profile);
  await setSecret(options.credDir, "r2_access_key_id", options.secrets.r2_access_key_id, options.profile);
  await setSecret(options.credDir, "r2_secret_access_key", options.secrets.r2_secret_access_key, options.profile);
  return { written: true, path };
}

export function buildManifest(options: {
  accountId: string;
  names: ResourceNames;
  managementUrl: string;
  deliveryBase: string;
  customDeliveryBase?: string;
  customZoneId?: string;
  deployedVersion?: string;
  deployedAt?: string;
}): InstallationManifest {
  const manifest: InstallationManifest = {
    version: 1,
    account_id: options.accountId,
    prefix: options.names.prefix,
    workers: {
      management: options.names.managementWorker,
      delivery: options.names.deliveryWorker,
      copier: options.names.copierWorker,
    },
    buckets: {
      management: options.names.managementBucket,
      delivery: options.names.deliveryBucket,
    },
    management_url: options.managementUrl,
    delivery_base: options.deliveryBase,
  };
  if (options.customDeliveryBase) {
    manifest.custom_delivery_base = options.customDeliveryBase;
  }
  if (options.customZoneId) {
    manifest.custom_zone_id = options.customZoneId;
  }
  if (options.deployedVersion) {
    manifest.deployed_version = options.deployedVersion;
  }
  if (options.deployedAt) {
    manifest.deployed_at = options.deployedAt;
  }
  return manifest;
}

export function formatSetupSummary(options: {
  mode: "create" | "update";
  manifest: InstallationManifest;
  workspace: string;
  credentialsPath: string;
  credentialMode?: "auto" | "manual";
}): string {
  const { manifest } = options;
  const heading =
    options.mode === "create"
      ? "PodAerie installation complete."
      : "PodAerie Worker update complete.";
  const lines = [
    heading,
    `  Account ID:      ${manifest.account_id}`,
    `  Prefix:          ${manifest.prefix}`,
    ...(manifest.deployed_version ? [`  Version:         ${manifest.deployed_version}`] : []),
    `  Workers:         ${manifest.workers.management}, ${manifest.workers.delivery}, ${manifest.workers.copier}`,
    `  R2 Buckets:      ${manifest.buckets.management}, ${manifest.buckets.delivery}`,
    `  Management URL:  ${manifest.management_url}`,
    `  Delivery base:   ${manifest.delivery_base}`,
    `  Feed URL format: ${manifest.delivery_base}/<show-id>/feed.xml`,
  ];
  if (manifest.custom_delivery_base) {
    lines.push(`  Custom delivery: ${manifest.custom_delivery_base}`);
    if (manifest.custom_zone_id) {
      lines.push(`  Custom zone ID:  ${manifest.custom_zone_id}`);
    }
    lines.push(`  Custom feed URL: ${manifest.custom_delivery_base}/<show-id>/feed.xml (after delivery migrate)`);
  }
  lines.push(`  Workspace:       ${options.workspace}`);
  if (options.mode === "create") {
    lines.push(
      `  Profile:         ${manifest.prefix}`,
      `  Credentials:     ${options.credentialsPath} [profiles.${manifest.prefix}] (mode 0600, R2 mode: ${options.credentialMode ?? "auto"})`,
      "",
      "Next steps:",
      `  cd ${options.workspace}`,
      "  podaerie show list",
    );
    if (manifest.custom_delivery_base) {
      lines.push(
        "  # After creating a Show and publishing at least one Episode:",
        `  podaerie delivery migrate --to ${manifest.custom_delivery_base}`,
        "  podaerie check --delivery",
      );
    }
  } else if (manifest.custom_delivery_base) {
    lines.push(
      "",
      "Next steps (once a Show has at least one published Episode):",
      `  cd ${options.workspace}`,
      `  podaerie delivery migrate --to ${manifest.custom_delivery_base}`,
      "  podaerie check --delivery",
    );
  }
  return lines.join("\n");
}
