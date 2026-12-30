import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResourceNames } from "./args";

export type WorkerRole = "placeholder" | "copier" | "management" | "delivery";

export interface PrebuiltRoleManifest {
  file: string;
  compatibilityDate: string;
  compatibilityFlags: string[];
  exports: string[];
}

export interface PrebuiltWorkersManifest {
  producer: string;
  version: string;
  roles: Record<WorkerRole, PrebuiltRoleManifest>;
}

export interface BuildOutputRuntimeVars {
  deliveryBase: string;
  customDeliveryBase: string;
  customZoneId: string;
  emailFrom: string;
  emailTo: string;
  hasZonePurgeToken: boolean;
  emailDestination?: string;
}

export interface BuildOutputFiles {
  rootConfig: Record<string, unknown>;
  workerConfig: Record<string, unknown>;
  bundleFile: string;
}

export const MIN_NODE_VERSION: readonly [number, number, number] = [22, 23, 0];
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const REQUIRED_ROLES: readonly WorkerRole[] = ["placeholder", "copier", "management", "delivery"];

export function isNodeVersionSupported(
  version: string = process.versions.node,
  min: readonly [number, number, number] = MIN_NODE_VERSION,
): boolean {
  const parts = version.replace(/^v/, "").split(".").map((segment) => Number.parseInt(segment, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  if (major !== min[0]) return major > min[0];
  if (minor !== min[1]) return minor > min[1];
  return patch >= min[2];
}

export function resolveWorkersDir(override?: string): string {
  if (override) return resolve(override);
  const sibling = join(MODULE_DIR, "workers");
  if (existsSync(join(sibling, "manifest.json"))) return sibling;
  const fromSource = resolve(MODULE_DIR, "../../../../dist/workers");
  if (existsSync(join(fromSource, "manifest.json"))) return fromSource;
  return sibling;
}

export async function loadPrebuiltManifest(workersDir: string): Promise<PrebuiltWorkersManifest> {
  const manifestPath = join(workersDir, "manifest.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new Error(
        `Prebuilt Worker manifest not found at ${manifestPath}. Reinstall castloop or run \`npm run build:workers\` in a development checkout.`,
      );
    }
    throw error;
  }
  const parsed = JSON.parse(raw) as Partial<PrebuiltWorkersManifest>;
  if (!parsed || typeof parsed !== "object" || !parsed.roles || typeof parsed.roles !== "object") {
    throw new Error(`Invalid prebuilt Worker manifest at ${manifestPath}`);
  }
  if (typeof parsed.version !== "string" || !parsed.version) {
    throw new Error(`Prebuilt Worker manifest at ${manifestPath} is missing version`);
  }
  for (const role of REQUIRED_ROLES) {
    const entry = parsed.roles[role];
    if (!entry || typeof entry.file !== "string" || typeof entry.compatibilityDate !== "string") {
      throw new Error(`Prebuilt Worker manifest at ${manifestPath} is missing metadata for role "${role}"`);
    }
    if (!Array.isArray(entry.compatibilityFlags) || !Array.isArray(entry.exports)) {
      throw new Error(`Prebuilt Worker manifest at ${manifestPath} has invalid flags/exports for role "${role}"`);
    }
  }
  return {
    producer: typeof parsed.producer === "string" && parsed.producer ? parsed.producer : "castloop",
    version: parsed.version,
    roles: parsed.roles as Record<WorkerRole, PrebuiltRoleManifest>,
  };
}

export function buildRoleOutputConfig(options: {
  role: WorkerRole;
  manifest: PrebuiltWorkersManifest;
  accountId: string;
  names: ResourceNames;
  runtime: BuildOutputRuntimeVars;
}): BuildOutputFiles {
  const { role, manifest, accountId, names, runtime } = options;
  const roleMeta = manifest.roles[role];

  const storage: Record<string, unknown> = {
    R2_ACCOUNT_ID: { type: "text", value: accountId },
    R2_MANAGEMENT_BUCKET: { type: "text", value: names.managementBucket },
    R2_DELIVERY_BUCKET: { type: "text", value: names.deliveryBucket },
  };

  let roleConfig: Record<string, unknown>;
  if (role === "placeholder") {
    roleConfig = {
      name: names.deliveryWorker,
      workersDev: true,
      env: {},
    };
  } else if (role === "copier") {
    roleConfig = {
      name: names.copierWorker,
      workersDev: false,
      env: {
        ...storage,
        CASTLOOP_WORKER_R2_ACCESS_KEY_ID: { type: "secret" },
        CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY: { type: "secret" },
      },
    };
  } else if (role === "management") {
    const managementEnv: Record<string, unknown> = {
      ...storage,
      ADMIN_TOKEN: { type: "secret" },
      DELIVERY_BASE: { type: "text", value: runtime.deliveryBase },
      CUSTOM_DELIVERY_BASE: { type: "text", value: runtime.customDeliveryBase },
      CUSTOM_ZONE_ID: { type: "text", value: runtime.customZoneId },
      EMAIL_FROM: { type: "text", value: runtime.emailFrom },
      EMAIL_TO: { type: "text", value: runtime.emailTo },
      MANAGEMENT_BUCKET: { type: "r2", name: names.managementBucket },
      DELIVERY_BUCKET: { type: "r2", name: names.deliveryBucket },
      DELIVERY_SERVICE: { type: "worker", worker: names.deliveryWorker },
      COPIER: { type: "worker", worker: names.copierWorker },
      NOTIFIER: { type: "worker", worker: names.managementWorker, exportName: "Notifier" },
      SHOWS: { type: "durable-object", worker: names.managementWorker, exportName: "ShowDO" },
    };
    if (runtime.hasZonePurgeToken) {
      managementEnv.ZONE_PURGE_TOKEN = { type: "secret" };
    }
    if (runtime.emailDestination) {
      managementEnv.EMAIL = { type: "send-email", destinationAddress: runtime.emailDestination };
    }
    roleConfig = {
      name: names.managementWorker,
      workersDev: true,
      exports: { ShowDO: { type: "durable-object", storage: "sqlite" } },
      env: managementEnv,
    };
  } else {
    roleConfig = {
      name: names.deliveryWorker,
      workersDev: true,
      cache: { enabled: true },
      env: {
        CUSTOM_DELIVERY_BASE: { type: "text", value: runtime.customDeliveryBase },
        DELIVERY_BUCKET: { type: "r2", name: names.deliveryBucket },
        ROUTING: { type: "worker", worker: names.managementWorker, exportName: "Routing" },
      },
    };
  }

  const workerConfig: Record<string, unknown> = {
    compatibilityDate: roleMeta.compatibilityDate,
    ...(roleMeta.compatibilityFlags.length > 0 ? { compatibilityFlags: roleMeta.compatibilityFlags } : {}),
    previewUrls: false,
    observability: { enabled: true },
    ...roleConfig,
    manifest: {
      type: "complete",
      mainModule: roleMeta.file,
      modules: { [roleMeta.file]: { type: "esm" } },
    },
  };

  const rootConfig: Record<string, unknown> = {
    producer: { name: manifest.producer, version: manifest.version },
    settings: { accountId },
    buildContext: { isPreview: false },
  };

  return { rootConfig, workerConfig, bundleFile: roleMeta.file };
}

export async function writePrebuiltBuildOutput(options: {
  stagingDir: string;
  workersDir: string;
  role: WorkerRole;
  accountId: string;
  names: ResourceNames;
  runtime: BuildOutputRuntimeVars;
  manifest?: PrebuiltWorkersManifest;
}): Promise<BuildOutputFiles> {
  const manifest = options.manifest ?? await loadPrebuiltManifest(options.workersDir);
  const built = buildRoleOutputConfig({
    role: options.role,
    manifest,
    accountId: options.accountId,
    names: options.names,
    runtime: options.runtime,
  });

  const sourceBundle = join(options.workersDir, built.bundleFile);
  if (!existsSync(sourceBundle)) {
    throw new Error(
      `Prebuilt Worker bundle not found at ${sourceBundle}. Reinstall castloop or run \`npm run build:workers\`.`,
    );
  }

  const outputRoot = join(options.stagingDir, ".cloudflare", "output", "v1");
  const workerDir = join(outputRoot, "workers", "default");
  const bundleDir = join(workerDir, "bundle");
  await mkdir(bundleDir, { recursive: true });
  await writeFile(join(outputRoot, "config.json"), JSON.stringify(built.rootConfig));
  await writeFile(join(workerDir, "worker.config.json"), JSON.stringify(built.workerConfig));
  await copyFile(sourceBundle, join(bundleDir, built.bundleFile));
  return built;
}
