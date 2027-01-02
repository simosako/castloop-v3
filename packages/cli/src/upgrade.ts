import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  probeManagementCapabilities,
  sanitizeWorkerVersion,
  type ManagementCapabilitiesProbeResult,
  type ManagementProbeOptions,
} from "./api";
import { credentialsDirectory, readConfig, readSecrets } from "./config";
import { hasInterruptedReidentification } from "./metadata";
import { compareSemver, parseSemver } from "./semver";
import { runSetup } from "./setup";
import { promptConfirm } from "./setup/args";
import { loadPrebuiltManifest, resolveWorkersDir } from "./setup/build-output";
import { redactSecrets } from "./setup/r2-tokens";
import { readInstallationManifest } from "./setup/workspace";
import { PODAERIE_VERSION } from "./version";

const execFileAsync = promisify(execFile);

const DEFAULT_NPM_TIMEOUT_MS = 5_000;
const DEFAULT_TOOL_TIMEOUT_MS = 5_000;
const DEFAULT_MANAGEMENT_TIMEOUT_MS = 10_000;
const UUID_JSON_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i;
const CLEANUP_UUID_JSON_PATTERN = /^cleanup-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i;
const VERSION_EXTRACT_PATTERN = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/;

export interface UpgradeOptions {
  check?: boolean;
  workspace?: string;
  dryRun?: boolean;
  yes?: boolean;
  skipNpmCheck?: boolean;
  json?: boolean;
}

export interface UpgradeIssue {
  code: string;
  severity: "error" | "warning" | "info";
  target: string;
  message: string;
  next_action: string;
}

export interface PackageVersionStatus {
  name: string;
  installed: boolean;
  current_version: string | null;
  latest_version: string | null;
  status: "up_to_date" | "outdated" | "ahead" | "skipped" | "not_installed" | "unknown";
  update_command: string | null;
}

export interface WorkerVersionStatus {
  workspace: string;
  configured: boolean;
  bundled_version: string | null;
  deployed_version: string | null;
  manifest_deployed_version: string | null;
  manifest_deployed_at: string | null;
  source: "header" | "missing_header" | "unavailable" | "no_workspace";
  status: "up_to_date" | "outdated" | "ahead" | "unknown_deployed" | "unavailable" | "no_workspace";
  update_available: boolean;
}

export interface ToolStatus {
  name: string;
  installed: boolean;
  version: string | null;
}

export interface UpgradeData {
  mode: "check" | "dry_run" | "update";
  cli: PackageVersionStatus;
  worker: WorkerVersionStatus;
  transcribe: PackageVersionStatus;
  tools: {
    cf: ToolStatus;
    skills_update_command: string;
  };
  pending_operations: string[];
  interrupted_reidentification: boolean;
  recommended_commands: string[];
  preview?: string[];
  applied: boolean;
}

export interface UpgradeReport {
  version: 1;
  command: "upgrade";
  data: UpgradeData;
  issues: UpgradeIssue[];
  next_action: string | null;
  exit_code: 0 | 1 | 2 | 4;
}

export interface UpgradeDependencies {
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cliVersion?: string;
  workersDir?: string;
  fetchFn?: typeof fetch;
  npmTimeoutMs?: number;
  managementTimeoutMs?: number;
  probeManagement?: (
    origin: string,
    token: string,
    options?: ManagementProbeOptions,
  ) => Promise<ManagementCapabilitiesProbeResult>;
  detectToolVersion?: (binary: "cf" | "podaerie-transcribe") => Promise<string | null>;
  loadBundledVersion?: (workersDir?: string) => Promise<string | null>;
  hasInterruptedReidentification?: (workspace: string) => Promise<boolean>;
  listPendingOperations?: (workspace: string) => Promise<string[]>;
  runSetup?: (
    argv: readonly string[],
    deps?: { env?: Readonly<Record<string, string | undefined>>; log?: (msg: string) => void; errorLog?: (msg: string) => void },
  ) => Promise<number>;
  confirm?: (label: string) => Promise<boolean>;
  onPreview?: (lines: readonly string[]) => void;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
}

function npmLatestUrl(pkg: string): string {
  const encoded = pkg.startsWith("@") ? `@${encodeURIComponent(pkg.slice(1))}` : encodeURIComponent(pkg);
  return `https://registry.npmjs.org/${encoded}/latest`;
}

async function fetchNpmLatestVersion(
  pkg: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(npmLatestUrl(pkg), {
      method: "GET",
      headers: { Accept: "application/vnd.npm.install-v1+json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const body = (await response.json()) as { version?: unknown };
    if (typeof body?.version !== "string") return null;
    const cleaned = sanitizeWorkerVersion(body.version);
    return cleaned && parseSemver(cleaned) ? cleaned : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function defaultDetectToolVersion(
  binary: "cf" | "podaerie-transcribe",
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, ["--version"], {
      env: { ...env, CI: "true" } as unknown as NodeJS.ProcessEnv,
      timeout: DEFAULT_TOOL_TIMEOUT_MS,
      windowsHide: true,
    });
    const combined = `${stdout ?? ""}\n${stderr ?? ""}`.trim();
    if (!combined) return null;
    const semverMatch = VERSION_EXTRACT_PATTERN.exec(combined);
    if (semverMatch?.[1]) return semverMatch[1];
    const firstLine = combined.split(/\r?\n/, 1)[0] ?? "";
    return sanitizeWorkerVersion(firstLine) ?? "installed";
  } catch {
    return null;
  }
}

async function defaultLoadBundledVersion(workersDir?: string): Promise<string | null> {
  try {
    const manifest = await loadPrebuiltManifest(resolveWorkersDir(workersDir));
    return sanitizeWorkerVersion(manifest.version);
  } catch {
    return null;
  }
}

async function defaultListPendingOperations(workspace: string): Promise<string[]> {
  try {
    const entries = await readdir(join(workspace, ".podaerie", "pending"));
    const items: string[] = [];
    for (const name of entries.sort()) {
      if (!name.endsWith(".json")) continue;
      if (UUID_JSON_PATTERN.test(name) || CLEANUP_UUID_JSON_PATTERN.test(name)) {
        items.push(name.slice(0, -5));
      } else {
        items.push("unrecognized-receipt");
      }
    }
    return items;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function classifyPackageStatus(
  current: string | null,
  latest: string | null,
  skipped: boolean,
): PackageVersionStatus["status"] {
  if (!current) return "not_installed";
  if (skipped) return "skipped";
  if (!latest) return "unknown";
  const cmp = compareSemver(current, latest);
  if (cmp === null) return "unknown";
  if (cmp < 0) return "outdated";
  if (cmp > 0) return "ahead";
  return "up_to_date";
}

function classifyWorkerStatus(
  deployed: string | null,
  bundled: string | null,
  probeOk: boolean,
): { status: WorkerVersionStatus["status"]; updateAvailable: boolean } {
  if (!probeOk) return { status: "unavailable", updateAvailable: false };
  if (deployed === null) return { status: "unknown_deployed", updateAvailable: true };
  if (!bundled) return { status: "unavailable", updateAvailable: false };
  const cmp = compareSemver(deployed, bundled);
  if (cmp === null) {
    return deployed === bundled
      ? { status: "up_to_date", updateAvailable: false }
      : { status: "unavailable", updateAvailable: false };
  }
  if (cmp < 0) return { status: "outdated", updateAvailable: true };
  if (cmp > 0) return { status: "ahead", updateAvailable: false };
  return { status: "up_to_date", updateAvailable: false };
}

function formatWorkerTransition(deployed: string | null, bundled: string | null): string {
  const from = deployed ?? "unknown (pre-version header)";
  const to = bundled ?? "unknown";
  return `Worker version: ${from} -> ${to}`;
}

function quoteCliPath(path: string): string {
  return /^[A-Za-z0-9_./:@+-]+$/.test(path) ? path : JSON.stringify(path);
}

function upgradeCommandFor(workspace: string, cwd: string): string {
  return resolve(workspace) === resolve(cwd)
    ? "podaerie upgrade"
    : `podaerie upgrade --workspace ${quoteCliPath(workspace)}`;
}

function buildRecommendedCommands(params: {
  cli: PackageVersionStatus;
  worker: WorkerVersionStatus;
  transcribe: PackageVersionStatus;
  cf: ToolStatus;
  workspace: string;
  cwd: string;
}): string[] {
  const commands: string[] = [];
  const needsWorkerUpdate =
    params.worker.configured && (params.cli.status === "outdated" || params.worker.update_available);

  if (params.cli.status === "outdated" && params.cli.update_command) {
    commands.push(params.cli.update_command);
  }
  if (needsWorkerUpdate) {
    if (!params.cf.installed) {
      commands.push("npm install -g cf");
    }
    commands.push(upgradeCommandFor(params.workspace, params.cwd));
  }
  if (params.transcribe.installed && params.transcribe.status === "outdated" && params.transcribe.update_command) {
    commands.push(params.transcribe.update_command);
  }
  if (params.cli.status === "outdated" || needsWorkerUpdate) {
    commands.push("npx skills update");
  }
  return commands;
}

async function inspectUpgradeState(
  options: UpgradeOptions,
  deps: UpgradeDependencies,
): Promise<{
  workspace: string;
  cwd: string;
  cli: PackageVersionStatus;
  worker: WorkerVersionStatus;
  transcribe: PackageVersionStatus;
  cf: ToolStatus;
  pendingOperations: string[];
  pendingOperationsUnreadable: boolean;
  interruptedReidentification: boolean;
  issues: UpgradeIssue[];
  secretsToRedact: Array<string | undefined>;
}> {
  const cwd = deps.cwd ?? process.cwd();
  const workspace = resolve(options.workspace ?? cwd);
  const env = deps.env ?? process.env;
  const cliVersion = deps.cliVersion ?? PODAERIE_VERSION;
  const fetchFn = deps.fetchFn ?? fetch;
  const npmTimeoutMs = deps.npmTimeoutMs ?? DEFAULT_NPM_TIMEOUT_MS;
  const managementTimeoutMs = deps.managementTimeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS;
  const probeManagementFn = deps.probeManagement ?? probeManagementCapabilities;
  const detectTool = deps.detectToolVersion ?? ((binary: "cf" | "podaerie-transcribe") => defaultDetectToolVersion(binary, env));
  const loadBundled = deps.loadBundledVersion ?? defaultLoadBundledVersion;
  const checkReidentify = deps.hasInterruptedReidentification ?? hasInterruptedReidentification;
  const listPending = deps.listPendingOperations ?? defaultListPendingOperations;
  const skipNpm = Boolean(options.skipNpmCheck);

  const issues: UpgradeIssue[] = [];
  const secretsToRedact: Array<string | undefined> = [
    env.CLOUDFLARE_API_TOKEN,
    env.PODAERIE_ADMIN_TOKEN,
    env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY,
    env.PODAERIE_WORKER_R2_SECRET_ACCESS_KEY,
    env.ZONE_PURGE_TOKEN,
  ];

  // Detect local tools and bundled Worker version concurrently
  const [cfVersion, transcribeVersion, bundledVersion, cliLatest] = await Promise.all([
    detectTool("cf"),
    detectTool("podaerie-transcribe"),
    loadBundled(deps.workersDir),
    skipNpm ? Promise.resolve(null) : fetchNpmLatestVersion("@podaerie/cli", fetchFn, npmTimeoutMs),
  ]);

  const transcribeLatest =
    !skipNpm && transcribeVersion
      ? await fetchNpmLatestVersion("@podaerie/transcribe", fetchFn, npmTimeoutMs)
      : null;

  const cf: ToolStatus = { name: "cf", installed: cfVersion !== null, version: cfVersion };

  const cliStatus = classifyPackageStatus(cliVersion, cliLatest, skipNpm);
  const cli: PackageVersionStatus = {
    name: "@podaerie/cli",
    installed: true,
    current_version: cliVersion,
    latest_version: cliLatest,
    status: cliStatus,
    update_command: cliStatus === "outdated" ? "npm install -g @podaerie/cli@latest" : null,
  };

  if (!skipNpm && cliLatest === null) {
    issues.push({
      code: "npm_check_unavailable",
      severity: "warning",
      target: "@podaerie/cli",
      message: "Could not check the latest @podaerie/cli version from the npm registry.",
      next_action: "Check network connectivity and retry, or pass --skip-npm-check to skip the npm lookup.",
    });
  } else if (cliStatus === "outdated") {
    issues.push({
      code: "cli_update_available",
      severity: "warning",
      target: "@podaerie/cli",
      message: `A newer @podaerie/cli release is available (${cliVersion} -> ${cliLatest}).`,
      next_action: "Run npm install -g @podaerie/cli@latest first, then run podaerie upgrade.",
    });
  }

  const transcribeStatus = classifyPackageStatus(transcribeVersion, transcribeLatest, skipNpm);
  const transcribe: PackageVersionStatus = {
    name: "@podaerie/transcribe",
    installed: transcribeVersion !== null,
    current_version: transcribeVersion,
    latest_version: transcribeLatest,
    status: transcribeStatus,
    update_command: transcribeStatus === "outdated" ? "npm install -g @podaerie/transcribe@latest" : null,
  };
  if (transcribe.installed && transcribeStatus === "outdated") {
    issues.push({
      code: "transcribe_update_available",
      severity: "info",
      target: "@podaerie/transcribe",
      message: `A newer @podaerie/transcribe release is available (${transcribeVersion} -> ${transcribeLatest}).`,
      next_action: "Run npm install -g @podaerie/transcribe@latest to update the optional local transcription tool.",
    });
  }

  // Inspect workspace config, manifest, pending operations, and deployed Worker
  let config: Awaited<ReturnType<typeof readConfig>> | null = null;
  let configFound = false;
  try {
    config = await readConfig(workspace);
    configFound = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      issues.push({
        code: "workspace_config_invalid",
        severity: "warning",
        target: ".podaerie/config.toml",
        message: "Workspace configuration (.podaerie/config.toml) could not be parsed.",
        next_action: "Run podaerie doctor to diagnose the workspace configuration.",
      });
    }
  }

  let manifest: Awaited<ReturnType<typeof readInstallationManifest>> = null;
  try {
    manifest = await readInstallationManifest(workspace);
  } catch {
    issues.push({
      code: "installation_manifest_invalid",
      severity: "warning",
      target: ".podaerie/installation.json",
      message: "Installation manifest (.podaerie/installation.json) could not be parsed.",
      next_action: "Run podaerie setup --update only after confirming the workspace configuration.",
    });
  }

  const configured = configFound || manifest !== null;
  let pendingOperations: string[] = [];
  let pendingOperationsUnreadable = false;
  let interruptedReidentification = false;
  if (configured) {
    try {
      pendingOperations = await listPending(workspace);
    } catch {
      pendingOperationsUnreadable = true;
      issues.push({
        code: "pending_operations_unreadable",
        severity: "warning",
        target: ".podaerie/pending",
        message: "Could not read .podaerie/pending to check for unresolved operations.",
        next_action: "Inspect .podaerie/pending permissions and run podaerie status --local.",
      });
    }
    try {
      interruptedReidentification = await checkReidentify(workspace);
    } catch {
      interruptedReidentification = true;
    }
  }

  let worker: WorkerVersionStatus;
  if (!configured) {
    worker = {
      workspace,
      configured: false,
      bundled_version: bundledVersion,
      deployed_version: null,
      manifest_deployed_version: null,
      manifest_deployed_at: null,
      source: "no_workspace",
      status: "no_workspace",
      update_available: false,
    };
  } else {
    const managementUrl = config?.management_url ?? manifest?.management_url;
    let adminToken: string | undefined;
    try {
      const secrets = await readSecrets(credentialsDirectory(env), env, config?.profile);
      adminToken = secrets.admin_token;
      secretsToRedact.push(adminToken, secrets.r2_secret_access_key);
    } catch {
      adminToken = undefined;
    }

    if (!managementUrl || !adminToken) {
      worker = {
        workspace,
        configured: true,
        bundled_version: bundledVersion,
        deployed_version: null,
        manifest_deployed_version: manifest?.deployed_version ?? null,
        manifest_deployed_at: manifest?.deployed_at ?? null,
        source: "unavailable",
        status: "unavailable",
        update_available: false,
      };
      issues.push({
        code: "worker_probe_unavailable",
        severity: "warning",
        target: "management_api",
        message: "Could not probe the deployed management Worker because management_url or admin_token is missing.",
        next_action: "Run podaerie doctor to verify workspace configuration and credentials.",
      });
    } else {
      let probe: ManagementCapabilitiesProbeResult;
      try {
        probe = await probeManagementFn(managementUrl, adminToken, { timeoutMs: managementTimeoutMs });
      } catch {
        probe = { status: "unreachable" };
      }

      if (probe.status === "ok") {
        const deployedVersion = probe.worker_version ?? null;
        const classified = classifyWorkerStatus(deployedVersion, bundledVersion, true);
        worker = {
          workspace,
          configured: true,
          bundled_version: bundledVersion,
          deployed_version: deployedVersion,
          manifest_deployed_version: manifest?.deployed_version ?? null,
          manifest_deployed_at: manifest?.deployed_at ?? null,
          source: deployedVersion !== null ? "header" : "missing_header",
          status: classified.status,
          update_available: classified.updateAvailable,
        };
        if (classified.status === "unknown_deployed") {
          issues.push({
            code: "worker_version_unknown",
            severity: "warning",
            target: "management_api",
            message: `Deployed management Worker did not report a PodAerie-Worker-Version header (bundled version is ${bundledVersion ?? cliVersion}).`,
            next_action: cf.installed
              ? upgradeCommandFor(workspace, cwd)
              : `Install cf (npm install -g cf) and run ${upgradeCommandFor(workspace, cwd)} on your deployment machine.`,
          });
        } else if (classified.status === "outdated") {
          issues.push({
            code: "worker_version_outdated",
            severity: "warning",
            target: "management_api",
            message: `Deployed management Worker (${deployedVersion}) is older than the bundled version (${bundledVersion}).`,
            next_action: cf.installed
              ? upgradeCommandFor(workspace, cwd)
              : `Install cf (npm install -g cf) and run ${upgradeCommandFor(workspace, cwd)} on your deployment machine.`,
          });
        } else if (classified.status === "ahead") {
          issues.push({
            code: "worker_version_ahead",
            severity: "warning",
            target: "management_api",
            message: `Deployed management Worker (${deployedVersion}) is newer than this CLI's bundled version (${bundledVersion}).`,
            next_action: "Update @podaerie/cli with npm install -g @podaerie/cli@latest.",
          });
        }
      } else {
        worker = {
          workspace,
          configured: true,
          bundled_version: bundledVersion,
          deployed_version: null,
          manifest_deployed_version: manifest?.deployed_version ?? null,
          manifest_deployed_at: manifest?.deployed_at ?? null,
          source: "unavailable",
          status: "unavailable",
          update_available: false,
        };
        issues.push({
          code: "worker_probe_unavailable",
          severity: "warning",
          target: "management_api",
          message: `Could not verify the deployed management Worker version (${probe.status}).`,
          next_action: "Run podaerie doctor to inspect management API connectivity and credentials.",
        });
      }
    }
  }

  return {
    workspace,
    cwd,
    cli,
    worker,
    transcribe,
    cf,
    pendingOperations,
    pendingOperationsUnreadable,
    interruptedReidentification,
    issues,
    secretsToRedact,
  };
}

export async function executeUpgrade(
  options: UpgradeOptions = {},
  deps: UpgradeDependencies = {},
): Promise<UpgradeReport> {
  const mode: UpgradeData["mode"] = options.check ? "check" : options.dryRun ? "dry_run" : "update";
  const state = await inspectUpgradeState(options, deps);
  const recommendedCommands = buildRecommendedCommands({
    cli: state.cli,
    worker: state.worker,
    transcribe: state.transcribe,
    cf: state.cf,
    workspace: state.workspace,
    cwd: state.cwd,
  });

  const makeReport = (
    exitCode: 0 | 1 | 2 | 4,
    issues: UpgradeIssue[],
    extra: { applied?: boolean; preview?: string[]; nextAction?: string | null } = {},
  ): UpgradeReport => {
    const firstError = issues.find((issue) => issue.severity === "error");
    return {
      version: 1,
      command: "upgrade",
      data: {
        mode,
        cli: state.cli,
        worker: state.worker,
        transcribe: state.transcribe,
        tools: {
          cf: state.cf,
          skills_update_command: "npx skills update",
        },
        pending_operations: state.pendingOperations,
        interrupted_reidentification: state.interruptedReidentification,
        recommended_commands: recommendedCommands,
        ...(extra.preview ? { preview: extra.preview } : {}),
        applied: Boolean(extra.applied),
      },
      issues,
      next_action: extra.nextAction !== undefined ? extra.nextAction : firstError?.next_action ?? recommendedCommands[0] ?? null,
      exit_code: exitCode,
    };
  };

  // Read-only --check mode always succeeds with exit 0 while preserving partial results and warnings.
  if (options.check) {
    return makeReport(0, state.issues);
  }

  // Execution mode safety guards
  const issues = [...state.issues];

  if (!state.worker.configured) {
    issues.push({
      code: "workspace_not_initialized",
      severity: "error",
      target: ".podaerie/config.toml",
      message: `No PodAerie workspace found at ${state.workspace}.`,
      next_action: "Change to your workspace directory or pass --workspace <dir>.",
    });
    return makeReport(1, issues);
  }

  // Guard 1: Pending operations or interrupted local recovery block upgrade execution
  if (state.interruptedReidentification) {
    issues.push({
      code: "local_recovery_required",
      severity: "error",
      target: ".podaerie/reidentify.json",
      message: "An ID change was interrupted in this workspace; resolve it before upgrading Workers.",
      next_action: "Run podaerie status --local and podaerie operation recover-local first.",
    });
    return makeReport(1, issues);
  }
  if (state.pendingOperationsUnreadable) {
    const filtered = issues.filter((issue) => issue.code !== "pending_operations_unreadable");
    filtered.push({
      code: "pending_operations_unreadable",
      severity: "error",
      target: ".podaerie/pending",
      message: "Could not verify .podaerie/pending; refusing to upgrade Workers while pending state is unreadable.",
      next_action: "Check permissions on .podaerie/pending and run podaerie status --local before retrying.",
    });
    return makeReport(1, filtered);
  }
  if (state.pendingOperations.length > 0) {
    issues.push({
      code: "pending_operations",
      severity: "error",
      target: ".podaerie/pending",
      message: `${state.pendingOperations.length} unresolved pending operation receipt(s) found; resolve them before upgrading Workers.`,
      next_action: "Run podaerie status --local and resolve pending items with podaerie operation retry or abandon first.",
    });
    return makeReport(1, issues);
  }

  // Guard 2: Stale CLI or failed npm check blocks Worker redeployment unless --skip-npm-check is set
  if (!options.skipNpmCheck) {
    if (state.cli.latest_version === null) {
      issues.push({
        code: "npm_check_failed",
        severity: "error",
        target: "@podaerie/cli",
        message: "Could not confirm whether @podaerie/cli is the latest npm release.",
        next_action: "Check network connectivity and retry, or pass --skip-npm-check to deploy the current local bundle intentionally.",
      });
      return makeReport(1, issues);
    }
    if (state.cli.status === "outdated") {
      issues.push({
        code: "cli_outdated_blocked",
        severity: "error",
        target: "@podaerie/cli",
        message: `Local @podaerie/cli (${state.cli.current_version}) is older than npm latest (${state.cli.latest_version}); aborting to avoid redeploying an old Worker bundle.`,
        next_action: `Run npm install -g @podaerie/cli@latest and then re-run ${upgradeCommandFor(state.workspace, state.cwd)} (or pass --skip-npm-check to deploy the current local bundle).`,
      });
      return makeReport(1, issues);
    }
  }

  // Guard 3: Compare deployed vs bundled Worker version
  if (state.worker.status === "unavailable") {
    issues.push({
      code: "worker_version_unavailable",
      severity: "error",
      target: "management_api",
      message: "Could not verify the deployed management Worker version before upgrading.",
      next_action: "Run podaerie doctor to fix connectivity or credentials, or use podaerie setup --update for an explicit redeployment.",
    });
    return makeReport(1, issues);
  }
  if (state.worker.status === "up_to_date") {
    return makeReport(0, issues, {
      applied: false,
      nextAction: "podaerie setup --update",
    });
  }
  if (state.worker.status === "ahead") {
    issues.push({
      code: "worker_downgrade_blocked",
      severity: "error",
      target: "management_api",
      message: `Refusing to downgrade deployed management Worker (${state.worker.deployed_version}) to older bundled version (${state.worker.bundled_version}).`,
      next_action: "Update @podaerie/cli with npm install -g @podaerie/cli@latest.",
    });
    return makeReport(1, issues);
  }

  // Guard 4: Require cf before mutating Cloudflare
  if (!state.cf.installed) {
    issues.push({
      code: "cf_not_installed",
      severity: "error",
      target: "cf",
      message: "The Cloudflare CLI (cf) is required to update Workers but was not found on PATH.",
      next_action: `Install cf with npm install -g cf or run ${upgradeCommandFor(state.workspace, state.cwd)} on your deployment machine.`,
    });
    return makeReport(1, issues);
  }

  // Step 4: Preview via setup --update --dry-run
  const runSetupFn = deps.runSetup ?? runSetup;
  const transitionLine = formatWorkerTransition(state.worker.deployed_version, state.worker.bundled_version);
  const previewLines: string[] = [transitionLine];
  const setupErrors: string[] = [];

  const dryRunCode = await runSetupFn(
    ["--update", "--workspace", state.workspace, "--dry-run"],
    {
      env: deps.env,
      log: (line) => previewLines.push(redactSecrets(line, state.secretsToRedact)),
      errorLog: (line) => setupErrors.push(redactSecrets(line, state.secretsToRedact)),
    },
  );
  if (dryRunCode !== 0) {
    issues.push({
      code: "worker_preview_failed",
      severity: "error",
      target: "setup",
      message: setupErrors.join("\n").trim() || "Worker update dry-run preview failed.",
      next_action: "Inspect the error above and run podaerie doctor or podaerie setup --update --dry-run.",
    });
    return makeReport(dryRunCode === 2 ? 2 : 1, issues, { preview: previewLines });
  }

  if (options.dryRun) {
    return makeReport(0, issues, { preview: previewLines, applied: false });
  }

  // Step 5: Explicit confirmation gate
  const confirmFn = deps.confirm ?? ((label: string) => promptConfirm(label));
  if (options.json && !options.yes) {
    issues.push({
      code: "confirmation_required",
      severity: "error",
      target: "upgrade",
      message: "Updating Cloudflare Workers requires --yes in JSON mode.",
      next_action: `Review ${upgradeCommandFor(state.workspace, state.cwd)} --dry-run, then re-run with --yes.`,
    });
    return makeReport(4, issues, { preview: previewLines });
  }
  if (!options.yes) {
    deps.onPreview?.(previewLines);
    const approved = await confirmFn(`Apply Worker update (${transitionLine})?`);
    if (!approved) {
      issues.push({
        code: "confirmation_required",
        severity: "error",
        target: "upgrade",
        message: "Worker update cancelled.",
        next_action: `Run ${upgradeCommandFor(state.workspace, state.cwd)} when you are ready to update Workers.`,
      });
      return makeReport(4, issues, { preview: previewLines });
    }
  }

  // Step 6: Execute in-place Worker redeployment via runSetup(["--update", ...])
  const updateLogs: string[] = [];
  const updateErrors: string[] = [];
  const updateCode = await runSetupFn(
    ["--update", "--workspace", state.workspace],
    {
      env: deps.env,
      log: (line) => updateLogs.push(redactSecrets(line, state.secretsToRedact)),
      errorLog: (line) => updateErrors.push(redactSecrets(line, state.secretsToRedact)),
    },
  );
  if (updateCode !== 0) {
    issues.push({
      code: "worker_update_failed",
      severity: "error",
      target: "setup",
      message: updateErrors.join("\n").trim() || "Worker update failed.",
      next_action: "Review the error above; re-running podaerie upgrade or podaerie setup --update is safe and idempotent.",
    });
    return makeReport(updateCode === 2 ? 2 : 1, issues, { preview: [...previewLines, ...updateLogs] });
  }

  return makeReport(0, issues, {
    applied: true,
    preview: [transitionLine, ...updateLogs],
    nextAction: "npx skills update",
  });
}

export function renderUpgradeText(report: UpgradeReport): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const { data } = report;

  if (data.mode === "check") {
    stdout.push("PodAerie upgrade check:");
    stdout.push(
      `  CLI (@podaerie/cli): local ${data.cli.current_version}, npm latest ${data.cli.latest_version ?? (data.cli.status === "skipped" ? "skipped" : "unknown")} (${data.cli.status})`,
    );
    if (!data.worker.configured) {
      stdout.push("  Workers:             skipped (no workspace configured)");
    } else {
      const deployedText =
        data.worker.source === "missing_header"
          ? "unknown (pre-version header)"
          : data.worker.deployed_version ?? "unavailable";
      const manifestNote = data.worker.manifest_deployed_version
        ? `, last recorded ${data.worker.manifest_deployed_version}`
        : "";
      stdout.push(
        `  Workers:             deployed ${deployedText}, bundled ${data.worker.bundled_version ?? "unknown"}${manifestNote} (${data.worker.status})`,
      );
    }
    stdout.push(
      `  cf CLI:              ${data.tools.cf.installed ? `installed (${data.tools.cf.version})` : "not installed (only needed to update Workers)"}`,
    );
    if (data.transcribe.installed) {
      stdout.push(
        `  Transcribe:          local ${data.transcribe.current_version}, npm latest ${data.transcribe.latest_version ?? (data.transcribe.status === "skipped" ? "skipped" : "unknown")} (${data.transcribe.status})`,
      );
    } else {
      stdout.push("  Transcribe:          not installed (optional)");
    }
    if (data.interrupted_reidentification) {
      stdout.push("  Local recovery:      interrupted ID change detected (.podaerie/reidentify.json)");
    }
    if (data.pending_operations.length > 0) {
      stdout.push(`  Pending operations:  ${data.pending_operations.length} unresolved receipt(s)`);
    }
    if (data.recommended_commands.length > 0) {
      stdout.push("");
      stdout.push("Recommended steps (run manually):");
      for (let i = 0; i < data.recommended_commands.length; i++) {
        stdout.push(`  ${i + 1}. ${data.recommended_commands[i]}`);
      }
    } else if (data.worker.configured && data.worker.status === "up_to_date" && data.cli.status === "up_to_date") {
      stdout.push("");
      stdout.push("PodAerie CLI and deployed Workers are up to date.");
      stdout.push(`Optional: run ${data.tools.skills_update_command} to update agent skills.`);
    }
  } else if (data.mode === "dry_run") {
    if (data.preview && data.preview.length > 0) {
      stdout.push(...data.preview);
    } else if (data.worker.status === "up_to_date") {
      stdout.push(
        `Workers are already up to date (${data.worker.deployed_version}). Run \`podaerie setup --update\` for a forced redeployment.`,
      );
    }
  } else if (data.applied) {
    if (data.preview && data.preview.length > 0) {
      stdout.push(...data.preview);
    }
    stdout.push("");
    stdout.push(`Optional: run ${data.tools.skills_update_command} to update agent skills.`);
    if (data.transcribe.installed && data.transcribe.status === "outdated" && data.transcribe.update_command) {
      stdout.push(`Optional: run ${data.transcribe.update_command} to update @podaerie/transcribe.`);
    }
  } else if (report.exit_code === 0 && data.worker.status === "up_to_date") {
    stdout.push(
      `Workers are already up to date (${data.worker.deployed_version}). Run \`podaerie setup --update\` for a forced redeployment.`,
    );
  }

  for (const issue of report.issues) {
    const prefix = issue.severity === "warning" ? "WARN " : issue.severity === "info" ? "INFO " : "";
    stderr.push(`${prefix}${issue.code} (${issue.target}): ${issue.message}`);
    stderr.push(`  Next: ${issue.next_action}`);
  }

  return { stdout, stderr };
}

export async function runUpgradeCommand(
  options: UpgradeOptions = {},
  deps: UpgradeDependencies = {},
): Promise<UpgradeReport> {
  const log = deps.log ?? console.log;
  const errorLog = deps.errorLog ?? console.error;
  const report = await executeUpgrade(options, {
    ...deps,
    onPreview:
      deps.onPreview ??
      (!options.json
        ? (lines) => {
            for (const line of lines) log(line);
          }
        : undefined),
  });
  process.exitCode = report.exit_code;
  if (options.json) {
    log(JSON.stringify(report));
  } else {
    const rendered = renderUpgradeText(report);
    for (const line of rendered.stdout) log(line);
    for (const line of rendered.stderr) errorLog(line);
  }
  return report;
}
