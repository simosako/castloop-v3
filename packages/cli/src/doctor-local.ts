import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  credentialsDirectory,
  parseConfigToml,
  parseCredentialsToml,
  resolveProfile,
  type Config,
  type ParsedCredentials,
  type Secrets,
} from "./config";
import {
  buildDiagnosticIssue,
  isNodeVersionSupported,
  REQUIRED_NODE_VERSION,
  type DiagnosticCheck,
  type DiagnosticIssue,
} from "./diagnostics";
import { PODAERIE_VERSION } from "./version";

const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_CREDENTIALS_BYTES = 256 * 1024;
const controlCharPattern = /[\r\n\0]/;

export type CredentialSource = "env" | "env_empty" | "profile" | "legacy" | "missing";

export interface CredentialPresence {
  present: boolean;
  source: CredentialSource;
}

export interface RuntimeInfo {
  cli_version: string;
  node_version: string;
  required_node: string;
  supported: boolean;
}

export interface WorkspaceSummary {
  initialized: boolean;
  config_valid: boolean;
  profile: string | null;
  profile_source: "env" | "config" | "default" | "invalid" | "unknown";
  management_url_configured: boolean;
  r2_configured: boolean;
}

export interface CredentialsSummary {
  file_status: "ok" | "absent" | "unreadable" | "malformed" | "skipped";
  admin_token: CredentialPresence;
  r2_access_key_id: CredentialPresence;
  r2_secret_access_key: CredentialPresence;
}

export interface LocalDoctorInspection {
  runtime: RuntimeInfo;
  workspace: WorkspaceSummary;
  credentials: CredentialsSummary;
  checks: DiagnosticCheck[];
  issues: DiagnosticIssue[];
  /** Validated internal connection parameters; never serialized into output. */
  resolved: {
    config: Config | null;
    secrets: Secrets | null;
    managementReady: boolean;
    managementSkipReason: string | null;
    r2Ready: boolean;
    r2SkipReason: string | null;
  };
}

export interface LocalDoctorDependencies {
  nodeVersion?: string;
  cliVersion?: string;
  env?: Readonly<Record<string, string | undefined>>;
  credentialsDirectory?: typeof credentialsDirectory;
}

async function readBoundedRegularText(
  path: string,
  maxBytes: number,
): Promise<{ status: "ok"; text: string } | { status: "missing" } | { status: "error" }> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > maxBytes) return { status: "error" };
    const bytes = await readFile(path);
    if (bytes.length > maxBytes) return { status: "error" };
    return { status: "ok", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "error" };
  }
}

function resolveSecretEntry(
  envValue: string | undefined,
  fileValue: string | undefined,
  profile: string | null,
): { value: string | undefined; presence: CredentialPresence } {
  if (envValue !== undefined) {
    if (envValue === "") {
      return { value: undefined, presence: { present: false, source: "env_empty" } };
    }
    return { value: envValue, presence: { present: true, source: "env" } };
  }
  if (fileValue !== undefined && fileValue !== "") {
    return { value: fileValue, presence: { present: true, source: profile !== null ? "profile" : "legacy" } };
  }
  return { value: undefined, presence: { present: false, source: "missing" } };
}

function missingCredentialsSummary(fileStatus: CredentialsSummary["file_status"]): CredentialsSummary {
  const missing: CredentialPresence = { present: false, source: "missing" };
  return {
    file_status: fileStatus,
    admin_token: { ...missing },
    r2_access_key_id: { ...missing },
    r2_secret_access_key: { ...missing },
  };
}

/** Perform read-only local runtime, workspace configuration, profile, and credential checks. */
export async function inspectDoctorLocal(
  root: string,
  deps: LocalDoctorDependencies = {},
): Promise<LocalDoctorInspection> {
  const nodeVersion = deps.nodeVersion ?? process.version;
  const cliVersion = deps.cliVersion ?? PODAERIE_VERSION;
  const env = deps.env ?? process.env;
  const credsDirFn = deps.credentialsDirectory ?? credentialsDirectory;

  const checks: DiagnosticCheck[] = [];
  const issues: DiagnosticIssue[] = [];

  // 1. Runtime check (CLI + Node version)
  const nodeSupported = isNodeVersionSupported(nodeVersion);
  const runtime: RuntimeInfo = {
    cli_version: cliVersion,
    node_version: nodeVersion,
    required_node: REQUIRED_NODE_VERSION,
    supported: nodeSupported,
  };
  if (nodeSupported) {
    checks.push({
      id: "runtime",
      target: "runtime",
      status: "pass",
      summary: `PodAerie CLI ${cliVersion} on Node.js ${nodeVersion} (requires ${REQUIRED_NODE_VERSION}).`,
      details: {
        cli_version: cliVersion,
        node_version: nodeVersion,
        required_node: REQUIRED_NODE_VERSION,
      },
    });
  } else {
    const issue = buildDiagnosticIssue("node_version_unsupported", { nodeVersion });
    issues.push(issue);
    checks.push({
      id: "runtime",
      target: "runtime",
      status: "fail",
      summary: issue.message,
      details: {
        cli_version: cliVersion,
        node_version: nodeVersion,
        required_node: REQUIRED_NODE_VERSION,
      },
      issue,
    });
  }

  // 2. Workspace configuration check (.podaerie/config.toml)
  const configPath = join(root, ".podaerie", "config.toml");
  const configFile = await readBoundedRegularText(configPath, MAX_CONFIG_BYTES);

  if (configFile.status === "missing") {
    const issue = buildDiagnosticIssue("workspace_not_initialized");
    issues.push(issue);
    checks.push({
      id: "workspace_config",
      target: ".podaerie/config.toml",
      status: "fail",
      summary: issue.message,
      issue,
    });
    const skipReason = "Skipped because workspace configuration (.podaerie/config.toml) is missing.";
    checks.push({
      id: "credentials",
      target: "credentials",
      status: "skip",
      summary: "Credential and profile checks were skipped.",
      skip_reason: skipReason,
    });
    return {
      runtime,
      workspace: {
        initialized: false,
        config_valid: false,
        profile: null,
        profile_source: "unknown",
        management_url_configured: false,
        r2_configured: false,
      },
      credentials: missingCredentialsSummary("skipped"),
      checks,
      issues,
      resolved: {
        config: null,
        secrets: null,
        managementReady: false,
        managementSkipReason: skipReason,
        r2Ready: false,
        r2SkipReason: skipReason,
      },
    };
  }

  if (configFile.status === "error") {
    const issue = buildDiagnosticIssue("config_unreadable");
    issues.push(issue);
    checks.push({
      id: "workspace_config",
      target: ".podaerie/config.toml",
      status: "fail",
      summary: issue.message,
      issue,
    });
    const skipReason = "Skipped because workspace configuration (.podaerie/config.toml) could not be read.";
    checks.push({
      id: "credentials",
      target: "credentials",
      status: "skip",
      summary: "Credential and profile checks were skipped.",
      skip_reason: skipReason,
    });
    return {
      runtime,
      workspace: {
        initialized: true,
        config_valid: false,
        profile: null,
        profile_source: "unknown",
        management_url_configured: false,
        r2_configured: false,
      },
      credentials: missingCredentialsSummary("skipped"),
      checks,
      issues,
      resolved: {
        config: null,
        secrets: null,
        managementReady: false,
        managementSkipReason: skipReason,
        r2Ready: false,
        r2SkipReason: skipReason,
      },
    };
  }

  let config: Config;
  try {
    config = parseConfigToml(configFile.text);
  } catch {
    const issue = buildDiagnosticIssue("config_malformed");
    issues.push(issue);
    checks.push({
      id: "workspace_config",
      target: ".podaerie/config.toml",
      status: "fail",
      summary: issue.message,
      issue,
    });
    const skipReason = "Skipped because workspace configuration (.podaerie/config.toml) is malformed.";
    checks.push({
      id: "credentials",
      target: "credentials",
      status: "skip",
      summary: "Credential and profile checks were skipped.",
      skip_reason: skipReason,
    });
    return {
      runtime,
      workspace: {
        initialized: true,
        config_valid: false,
        profile: null,
        profile_source: "unknown",
        management_url_configured: false,
        r2_configured: false,
      },
      credentials: missingCredentialsSummary("skipped"),
      checks,
      issues,
      resolved: {
        config: null,
        secrets: null,
        managementReady: false,
        managementSkipReason: skipReason,
        r2Ready: false,
        r2SkipReason: skipReason,
      },
    };
  }

  const managementUrlConfigured = Boolean(config.management_url);
  const missingR2ConfigFields: string[] = [];
  if (!config.account_id) missingR2ConfigFields.push("account_id");
  if (!config.management_bucket) missingR2ConfigFields.push("management_bucket");
  const r2Configured = missingR2ConfigFields.length === 0;

  const configIssues: DiagnosticIssue[] = [];
  if (!managementUrlConfigured) configIssues.push(buildDiagnosticIssue("management_url_missing"));
  if (!r2Configured) configIssues.push(buildDiagnosticIssue("r2_config_missing", { missingFields: missingR2ConfigFields }));
  issues.push(...configIssues);

  // Resolve effective profile following exact config.ts precedence
  let effectiveProfile: string | null = null;
  let profileSource: WorkspaceSummary["profile_source"] = "default";
  let profileValid = true;
  try {
    const resolved = resolveProfile(config, env);
    effectiveProfile = resolved ?? null;
    if (env.PODAERIE_PROFILE) profileSource = "env";
    else if (config.profile) profileSource = "config";
    else profileSource = "default";
  } catch {
    profileValid = false;
    profileSource = "invalid";
  }

  const workspaceSummary: WorkspaceSummary = {
    initialized: true,
    config_valid: true,
    profile: effectiveProfile,
    profile_source: profileSource,
    management_url_configured: managementUrlConfigured,
    r2_configured: r2Configured,
  };

  if (configIssues.length === 0) {
    checks.push({
      id: "workspace_config",
      target: ".podaerie/config.toml",
      status: "pass",
      summary: `Workspace configuration is valid (profile: ${effectiveProfile ?? "(default)"}).`,
      details: {
        management_url_configured: true,
        r2_configured: true,
        profile: effectiveProfile,
        profile_source: profileSource,
        r2_endpoint_custom: Boolean(config.r2_endpoint),
        delivery_base_configured: Boolean(config.delivery_base),
      },
    });
  } else {
    checks.push({
      id: "workspace_config",
      target: ".podaerie/config.toml",
      status: "fail",
      summary: configIssues.map(item => item.message).join(" "),
      details: {
        management_url_configured: managementUrlConfigured,
        r2_configured: r2Configured,
        profile: effectiveProfile,
        profile_source: profileSource,
      },
      issue: configIssues[0],
    });
  }

  // 3. Profile & credentials check
  if (!profileValid) {
    const issue = buildDiagnosticIssue("profile_invalid");
    issues.push(issue);
    checks.push({
      id: "credentials",
      target: "profile",
      status: "fail",
      summary: issue.message,
      issue,
    });
    const skipReason = "Skipped because the selected credential profile name is invalid.";
    return {
      runtime,
      workspace: workspaceSummary,
      credentials: missingCredentialsSummary("skipped"),
      checks,
      issues,
      resolved: {
        config,
        secrets: null,
        managementReady: false,
        managementSkipReason: managementUrlConfigured ? skipReason : "Skipped because management_url is not configured.",
        r2Ready: false,
        r2SkipReason: r2Configured ? skipReason : "Skipped because R2 workspace settings are incomplete.",
      },
    };
  }

  const credsPath = join(credsDirFn(env), "credentials.toml");
  const credsFile = await readBoundedRegularText(credsPath, MAX_CREDENTIALS_BYTES);
  let parsedCreds: ParsedCredentials;
  let fileStatus: CredentialsSummary["file_status"];

  if (credsFile.status === "missing") {
    parsedCreds = { legacy: {}, profiles: {} };
    fileStatus = "absent";
  } else if (credsFile.status === "error") {
    const issue = buildDiagnosticIssue("credentials_unreadable");
    issues.push(issue);
    checks.push({
      id: "credentials",
      target: "credentials.toml",
      status: "fail",
      summary: issue.message,
      issue,
    });
    const skipReason = "Skipped because credentials.toml could not be read.";
    return {
      runtime,
      workspace: workspaceSummary,
      credentials: missingCredentialsSummary("unreadable"),
      checks,
      issues,
      resolved: {
        config,
        secrets: null,
        managementReady: false,
        managementSkipReason: managementUrlConfigured ? skipReason : "Skipped because management_url is not configured.",
        r2Ready: false,
        r2SkipReason: r2Configured ? skipReason : "Skipped because R2 workspace settings are incomplete.",
      },
    };
  } else {
    try {
      parsedCreds = parseCredentialsToml(credsFile.text);
      fileStatus = "ok";
    } catch {
      const issue = buildDiagnosticIssue("credentials_malformed");
      issues.push(issue);
      checks.push({
        id: "credentials",
        target: "credentials.toml",
        status: "fail",
        summary: issue.message,
        issue,
      });
      const skipReason = "Skipped because credentials.toml is malformed.";
      return {
        runtime,
        workspace: workspaceSummary,
        credentials: missingCredentialsSummary("malformed"),
        checks,
        issues,
        resolved: {
          config,
          secrets: null,
          managementReady: false,
          managementSkipReason: managementUrlConfigured ? skipReason : "Skipped because management_url is not configured.",
          r2Ready: false,
          r2SkipReason: r2Configured ? skipReason : "Skipped because R2 workspace settings are incomplete.",
        },
      };
    }
  }

  // Strict profile isolation: never borrow from legacy or another profile when effectiveProfile is set.
  const selectedTable: Secrets =
    effectiveProfile !== null ? (parsedCreds.profiles[effectiveProfile] ?? {}) : parsedCreds.legacy;

  const adminToken = resolveSecretEntry(env.PODAERIE_ADMIN_TOKEN, selectedTable.admin_token, effectiveProfile);
  const r2AccessKey = resolveSecretEntry(env.PODAERIE_CLI_R2_ACCESS_KEY_ID, selectedTable.r2_access_key_id, effectiveProfile);
  const r2SecretKey = resolveSecretEntry(env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY, selectedTable.r2_secret_access_key, effectiveProfile);

  const credentialsSummary: CredentialsSummary = {
    file_status: fileStatus,
    admin_token: adminToken.presence,
    r2_access_key_id: r2AccessKey.presence,
    r2_secret_access_key: r2SecretKey.presence,
  };

  const credIssues: DiagnosticIssue[] = [];
  let adminTokenUsable = false;
  let adminTokenProblem: string | null = null;

  if (!adminToken.presence.present || !adminToken.value) {
    const issue = buildDiagnosticIssue("admin_token_missing", {
      profile: effectiveProfile,
      maskedEnvVars: adminToken.presence.source === "env_empty" ? ["PODAERIE_ADMIN_TOKEN"] : [],
    });
    credIssues.push(issue);
    adminTokenProblem = "Skipped because admin_token is not configured.";
  } else if (controlCharPattern.test(adminToken.value)) {
    const issue = buildDiagnosticIssue("admin_token_invalid");
    credIssues.push(issue);
    adminTokenProblem = "Skipped because admin_token contains invalid control characters.";
  } else {
    adminTokenUsable = true;
  }

  const missingR2Creds: string[] = [];
  const maskedR2Env: string[] = [];
  if (!r2AccessKey.presence.present || !r2AccessKey.value) {
    missingR2Creds.push("r2_access_key_id");
    if (r2AccessKey.presence.source === "env_empty") maskedR2Env.push("PODAERIE_CLI_R2_ACCESS_KEY_ID");
  }
  if (!r2SecretKey.presence.present || !r2SecretKey.value) {
    missingR2Creds.push("r2_secret_access_key");
    if (r2SecretKey.presence.source === "env_empty") maskedR2Env.push("PODAERIE_CLI_R2_SECRET_ACCESS_KEY");
  }

  let r2CredsUsable = false;
  let r2CredsProblem: string | null = null;
  if (missingR2Creds.length > 0) {
    const issue = buildDiagnosticIssue("r2_credentials_missing", {
      profile: effectiveProfile,
      missingFields: missingR2Creds,
      maskedEnvVars: maskedR2Env,
    });
    credIssues.push(issue);
    r2CredsProblem = `Skipped because R2 credentials are missing (${missingR2Creds.join(", ")}).`;
  } else if (controlCharPattern.test(r2AccessKey.value!) || controlCharPattern.test(r2SecretKey.value!)) {
    const issue = buildDiagnosticIssue("r2_credentials_invalid");
    credIssues.push(issue);
    r2CredsProblem = "Skipped because R2 credentials contain invalid control characters.";
  } else {
    r2CredsUsable = true;
  }

  issues.push(...credIssues);

  const credDetails: Record<string, string | number | boolean | null | string[]> = {
    profile: effectiveProfile,
    profile_source: profileSource,
    credentials_file: fileStatus,
    admin_token_present: adminToken.presence.present,
    admin_token_source: adminToken.presence.source,
    r2_access_key_id_present: r2AccessKey.presence.present,
    r2_access_key_id_source: r2AccessKey.presence.source,
    r2_secret_access_key_present: r2SecretKey.presence.present,
    r2_secret_access_key_source: r2SecretKey.presence.source,
  };

  if (credIssues.length === 0) {
    checks.push({
      id: "credentials",
      target: "credentials",
      status: "pass",
      summary: `Required credentials are present for ${effectiveProfile ? `profile "${effectiveProfile}"` : "default (legacy) profile"}.`,
      details: credDetails,
    });
  } else {
    checks.push({
      id: "credentials",
      target: "credentials",
      status: "fail",
      summary: credIssues.map(item => item.message).join(" "),
      details: credDetails,
      issue: credIssues[0],
    });
  }

  const managementReady = managementUrlConfigured && adminTokenUsable;
  const managementSkipReason = !managementUrlConfigured
    ? "Skipped because management_url is not configured."
    : adminTokenProblem;

  const r2Ready = r2Configured && r2CredsUsable;
  const r2SkipReason = !r2Configured
    ? `Skipped because R2 workspace settings are incomplete (${missingR2ConfigFields.join(", ")}).`
    : r2CredsProblem;

  return {
    runtime,
    workspace: workspaceSummary,
    credentials: credentialsSummary,
    checks,
    issues,
    resolved: {
      config,
      secrets: {
        admin_token: adminTokenUsable ? adminToken.value : undefined,
        r2_access_key_id: r2CredsUsable ? r2AccessKey.value : undefined,
        r2_secret_access_key: r2CredsUsable ? r2SecretKey.value : undefined,
      },
      managementReady,
      managementSkipReason,
      r2Ready,
      r2SkipReason,
    },
  };
}
