import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { RejectedOperationError } from "./api";

export type DiagnosticSeverity = "error" | "warning" | "info";
export type DiagnosticCheckStatus = "pass" | "fail" | "skip";

export interface DiagnosticIssue {
  code: string;
  severity: DiagnosticSeverity;
  target: string;
  message: string;
  likely_cause: string;
  next_action: string;
}

export interface DiagnosticCheck {
  id: string;
  target: string;
  status: DiagnosticCheckStatus;
  summary: string;
  details?: Record<string, string | number | boolean | null | string[]>;
  issue?: DiagnosticIssue;
  skip_reason?: string;
}

export const REQUIRED_NODE_VERSION = ">=22.23.0";
export const REQUIRED_NODE_TUPLE = [22, 23, 0] as const;

export const CF_USAGE_NOTE =
  "cf is only required for deployment and Worker updates (podaerie setup), not day-to-day CLI operations.";
export const R2_PERMISSION_LIMIT_NOTE =
  "R2 bucket listing (ListObjectsV2) confirms read-only listing access only; it does not verify upload (PutObject), delete, or delivery-bucket permissions.";

export type EnvironmentFailureCategory =
  | "node_version_unsupported"
  | "workspace_not_initialized"
  | "config_unreadable"
  | "config_malformed"
  | "management_url_missing"
  | "r2_config_missing"
  | "profile_invalid"
  | "credentials_unreadable"
  | "credentials_malformed"
  | "admin_token_missing"
  | "admin_token_invalid"
  | "r2_credentials_missing"
  | "r2_credentials_invalid"
  | "management_auth_failed"
  | "management_forbidden"
  | "management_redirect"
  | "management_capabilities_missing"
  | "management_protocol_mismatch"
  | "management_malformed_response"
  | "management_server_error"
  | "management_request_failed"
  | "management_timeout"
  | "management_unreachable"
  | "worker_version_outdated"
  | "cli_version_outdated"
  | "worker_version_unknown"
  | "r2_bucket_not_found"
  | "r2_auth_failed"
  | "r2_access_denied"
  | "r2_timeout"
  | "r2_unreachable"
  | "r2_service_error"
  | "r2_probe_failed";

export interface DiagnosticTemplateParams {
  nodeVersion?: string;
  profile?: string | null;
  missingFields?: readonly string[];
  maskedEnvVars?: readonly string[];
  httpStatus?: number;
  observedProtocol?: number;
  workerVersion?: string | null;
  cliVersion?: string;
}

function safeList(items: readonly string[] | undefined, allowed: ReadonlySet<string>): string[] {
  if (!items) return [];
  return items.filter(item => allowed.has(item));
}

const SAFE_CONFIG_FIELDS = new Set(["management_url", "account_id", "management_bucket", "delivery_bucket", "r2_endpoint", "delivery_base", "profile"]);
const SAFE_CREDENTIAL_FIELDS = new Set(["admin_token", "r2_access_key_id", "r2_secret_access_key"]);
const SAFE_ENV_VARS = new Set([
  "PODAERIE_PROFILE",
  "PODAERIE_ADMIN_TOKEN",
  "PODAERIE_CLI_R2_ACCESS_KEY_ID",
  "PODAERIE_CLI_R2_SECRET_ACCESS_KEY",
]);

function safeProfileLabel(profile: string | null | undefined): string {
  if (!profile) return "the default (legacy) credentials";
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) ? `profile "${profile}"` : "the selected profile";
}

function safeStatus(status: number | undefined): number | null {
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

export function buildDiagnosticIssue(
  category: EnvironmentFailureCategory,
  params: DiagnosticTemplateParams = {},
): DiagnosticIssue {
  switch (category) {
    case "node_version_unsupported": {
      const observed = params.nodeVersion && /^v?\d+\.\d+\.\d+/.test(params.nodeVersion) ? params.nodeVersion : "unknown";
      return {
        code: "node_version_unsupported",
        severity: "error",
        target: "runtime",
        message: `Node.js ${observed} does not satisfy the required version (${REQUIRED_NODE_VERSION}).`,
        likely_cause: "An older Node.js runtime is active on PATH.",
        next_action: `Install Node.js ${REQUIRED_NODE_VERSION} (Node 22 LTS or Node 24 LTS) and verify with node -v.`,
      };
    }
    case "workspace_not_initialized":
      return {
        code: "workspace_not_initialized",
        severity: "error",
        target: ".podaerie/config.toml",
        message: "Workspace configuration (.podaerie/config.toml) was not found in the current directory.",
        likely_cause: "This directory is not an initialized PodAerie workspace, or the command was run from the wrong folder.",
        next_action: "Change to your workspace directory (containing .podaerie/config.toml), or initialize one with podaerie init or podaerie setup.",
      };
    case "config_unreadable":
      return {
        code: "config_unreadable",
        severity: "error",
        target: ".podaerie/config.toml",
        message: "Workspace configuration (.podaerie/config.toml) could not be read.",
        likely_cause: "File permissions, a non-regular file, or an oversized file prevented reading .podaerie/config.toml.",
        next_action: "Check file permissions and confirm .podaerie/config.toml is a readable regular file.",
      };
    case "config_malformed":
      return {
        code: "config_malformed",
        severity: "error",
        target: ".podaerie/config.toml",
        message: "Workspace configuration (.podaerie/config.toml) is malformed or contains invalid values.",
        likely_cause: "Invalid TOML syntax, an unknown key, or an invalid origin URL, account ID, bucket name, or profile name in .podaerie/config.toml.",
        next_action: "Inspect .podaerie/config.toml and fix invalid entries using podaerie config set <key> <value>.",
      };
    case "management_url_missing":
      return {
        code: "management_url_missing",
        severity: "error",
        target: ".podaerie/config.toml",
        message: "management_url is not configured in .podaerie/config.toml.",
        likely_cause: "The workspace was initialized locally without setting the deployed management Worker origin.",
        next_action: "Run podaerie config set management_url <https-origin> or copy .podaerie/config.toml from your setup workspace.",
      };
    case "r2_config_missing": {
      const missing = safeList(params.missingFields, SAFE_CONFIG_FIELDS);
      const fieldText = missing.length > 0 ? missing.join(" and ") : "account_id and management_bucket";
      return {
        code: "r2_config_missing",
        severity: "error",
        target: ".podaerie/config.toml",
        message: `R2 workspace settings are incomplete (missing ${fieldText}).`,
        likely_cause: "account_id or management_bucket has not been set in .podaerie/config.toml.",
        next_action: `Set the missing values with podaerie config set ${missing[0] ?? "account_id"} <value> or copy .podaerie/config.toml from your setup workspace.`,
      };
    }
    case "profile_invalid":
      return {
        code: "profile_invalid",
        severity: "error",
        target: "profile",
        message: "Selected credential profile name is invalid.",
        likely_cause: "PODAERIE_PROFILE contains unsupported characters or exceeds 64 characters.",
        next_action: "Set PODAERIE_PROFILE to a valid profile name (lowercase letters, digits, '.', '_' or '-') or unset it and check podaerie auth list.",
      };
    case "credentials_unreadable":
      return {
        code: "credentials_unreadable",
        severity: "error",
        target: "credentials.toml",
        message: "Credentials file (credentials.toml) could not be read.",
        likely_cause: "File permissions, a non-regular file, or an oversized credentials.toml prevented reading credentials.",
        next_action: "Check permissions on ~/.config/podaerie/credentials.toml (or $XDG_CONFIG_HOME/podaerie/credentials.toml) and run podaerie auth list.",
      };
    case "credentials_malformed":
      return {
        code: "credentials_malformed",
        severity: "error",
        target: "credentials.toml",
        message: "Credentials file (credentials.toml) is malformed or contains invalid entries.",
        likely_cause: "Invalid TOML syntax, an unknown credential key, or an invalid [profiles.<name>] table in credentials.toml.",
        next_action: "Fix ~/.config/podaerie/credentials.toml (without printing secrets) and verify with podaerie auth list.",
      };
    case "admin_token_missing": {
      const masked = safeList(params.maskedEnvVars, SAFE_ENV_VARS);
      const profileText = safeProfileLabel(params.profile);
      return {
        code: "admin_token_missing",
        severity: "error",
        target: "credentials",
        message: masked.length > 0
          ? "admin_token is empty because PODAERIE_ADMIN_TOKEN is set to an empty value."
          : `admin_token is not configured for ${profileText}.`,
        likely_cause: masked.length > 0
          ? "An empty PODAERIE_ADMIN_TOKEN environment variable takes precedence over credentials.toml."
          : `No admin_token was found in ${profileText} or PODAERIE_ADMIN_TOKEN.`,
        next_action: masked.length > 0
          ? "Unset PODAERIE_ADMIN_TOKEN or assign the valid token, then verify with podaerie auth list."
          : "Run podaerie auth set admin_token, set PODAERIE_ADMIN_TOKEN, or inspect active profiles with podaerie auth list.",
      };
    }
    case "admin_token_invalid":
      return {
        code: "admin_token_invalid",
        severity: "error",
        target: "credentials",
        message: "admin_token contains unsupported control characters.",
        likely_cause: "The configured admin_token includes a newline, carriage return, or NUL byte.",
        next_action: "Re-enter admin_token with podaerie auth set admin_token or fix PODAERIE_ADMIN_TOKEN without trailing control characters.",
      };
    case "r2_credentials_missing": {
      const missing = safeList(params.missingFields, SAFE_CREDENTIAL_FIELDS);
      const masked = safeList(params.maskedEnvVars, SAFE_ENV_VARS);
      const fieldText = missing.length > 0 ? missing.join(" and ") : "r2_access_key_id and r2_secret_access_key";
      const profileText = safeProfileLabel(params.profile);
      return {
        code: "r2_credentials_missing",
        severity: "error",
        target: "credentials",
        message: masked.length > 0
          ? `R2 credentials are incomplete (${fieldText}; empty environment override: ${masked.join(", ")}).`
          : `R2 credentials are missing for ${profileText} (${fieldText}).`,
        likely_cause: masked.length > 0
          ? "An empty PODAERIE_CLI_R2_* environment variable overrides credentials.toml."
          : `The selected profile does not define ${fieldText}; PodAerie does not borrow keys from other profiles or legacy top-level entries.`,
        next_action: masked.length > 0
          ? `Unset ${masked.join(" and ")} or set valid values, then check podaerie auth list.`
          : "Run podaerie auth list to verify the active profile, then set missing keys with podaerie auth set r2_access_key_id and podaerie auth set r2_secret_access_key.",
      };
    }
    case "r2_credentials_invalid":
      return {
        code: "r2_credentials_invalid",
        severity: "error",
        target: "credentials",
        message: "R2 credentials contain unsupported control characters.",
        likely_cause: "r2_access_key_id or r2_secret_access_key includes a newline, carriage return, or NUL byte.",
        next_action: "Re-enter R2 credentials with podaerie auth set or fix the PODAERIE_CLI_R2_* environment variables.",
      };
    case "management_auth_failed":
      return {
        code: "management_auth_failed",
        severity: "error",
        target: "management_api",
        message: "Management API rejected the configured admin_token (HTTP 401).",
        likely_cause: "admin_token is invalid, revoked, expired, or belongs to a different profile or installation.",
        next_action: "Check the active profile with podaerie auth list and update admin_token with podaerie auth set admin_token (or check PODAERIE_ADMIN_TOKEN).",
      };
    case "management_forbidden":
      return {
        code: "management_forbidden",
        severity: "error",
        target: "management_api",
        message: "Management API denied the request (HTTP 403).",
        likely_cause: "A Cloudflare Access policy, WAF/firewall rule, or mismatched endpoint blocked access to the management Worker.",
        next_action: "Verify management_url in .podaerie/config.toml and check any Cloudflare Access or WAF rules in front of the management Worker.",
      };
    case "management_redirect":
      return {
        code: "management_redirect",
        severity: "error",
        target: "management_api",
        message: "Management API returned an HTTP redirect; PodAerie refused to follow it.",
        likely_cause: "management_url points to a host or route that redirects requests (for example HTTP-to-HTTPS, Access login, or a different service).",
        next_action: "Verify management_url in .podaerie/config.toml points directly to the management Worker origin.",
      };
    case "management_capabilities_missing":
      return {
        code: "management_capabilities_missing",
        severity: "error",
        target: "management_api",
        message: "Management capabilities endpoint (/v1/capabilities) returned HTTP 404.",
        likely_cause: "management_url may point to the wrong Worker, a newly deployed workers.dev route may still be propagating, or the Worker version may not match this CLI.",
        next_action: "Verify management_url in .podaerie/config.toml; if you just deployed, wait 30–60 seconds and retry, or check that the CLI and management Worker versions match.",
      };
    case "management_protocol_mismatch": {
      const observed =
        typeof params.observedProtocol === "number" && Number.isSafeInteger(params.observedProtocol)
          ? String(params.observedProtocol)
          : "different";
      return {
        code: "management_protocol_mismatch",
        severity: "error",
        target: "management_api",
        message: `Management Worker protocol version (${observed}) is incompatible with this CLI (expected protocol ${MANAGEMENT_PROTOCOL}).`,
        likely_cause: "The installed CLI and deployed management Worker are from different protocol versions.",
        next_action: "Update the CLI (npm install -g @podaerie/cli@latest) or update the Workers (podaerie setup --update) so both use matching versions.",
      };
    }
    case "management_malformed_response":
      return {
        code: "management_malformed_response",
        severity: "error",
        target: "management_api",
        message: "Management API returned an invalid or unexpected capabilities response.",
        likely_cause: "management_url may point to a non-PodAerie service, an intermediary proxy altered the response, or the Worker version does not match.",
        next_action: "Verify management_url in .podaerie/config.toml and confirm the deployed management Worker matches this CLI version.",
      };
    case "management_server_error": {
      const status = safeStatus(params.httpStatus);
      return {
        code: "management_server_error",
        severity: "error",
        target: "management_api",
        message: `Management API returned a server error${status ? ` (HTTP ${status})` : ""}.`,
        likely_cause: "The management Worker failed transiently or is misconfigured in Cloudflare.",
        next_action: "Retry shortly and inspect Cloudflare Workers Logs for the management Worker if the error persists.",
      };
    }
    case "management_request_failed": {
      const status = safeStatus(params.httpStatus);
      return {
        code: "management_request_failed",
        severity: "error",
        target: "management_api",
        message: `Management API returned an unexpected response${status ? ` (HTTP ${status})` : ""}.`,
        likely_cause: "The endpoint rejected the request or returned an unexpected HTTP status.",
        next_action: "Verify management_url in .podaerie/config.toml and inspect Cloudflare Workers Logs.",
      };
    }
    case "management_timeout":
      return {
        code: "management_timeout",
        severity: "error",
        target: "management_api",
        message: "Management API request timed out before receiving a response.",
        likely_cause: "Network latency, firewall filtering, or an unresponsive management Worker prevented completion within the timeout.",
        next_action: "Check network connectivity and management_url in .podaerie/config.toml, then retry podaerie doctor.",
      };
    case "management_unreachable":
      return {
        code: "management_unreachable",
        severity: "error",
        target: "management_api",
        message: "Could not connect to the management API.",
        likely_cause: "No network access, DNS resolution failure, TLS error, or an incorrect management_url.",
        next_action: "Check network connectivity and verify management_url in .podaerie/config.toml.",
      };
    case "worker_version_outdated": {
      const workerVersion = params.workerVersion ?? "older";
      const cliVersion = params.cliVersion ?? "current";
      return {
        code: "worker_version_outdated",
        severity: "warning",
        target: "management_api",
        message: `Deployed management Worker (${workerVersion}) is older than this CLI (${cliVersion}).`,
        likely_cause: "@podaerie/cli was updated without redeploying the Cloudflare Workers.",
        next_action: "Run podaerie upgrade (or podaerie setup --update) on your deployment machine to update the Workers.",
      };
    }
    case "cli_version_outdated": {
      const workerVersion = params.workerVersion ?? "newer";
      const cliVersion = params.cliVersion ?? "current";
      return {
        code: "cli_version_outdated",
        severity: "warning",
        target: "management_api",
        message: `Local CLI (${cliVersion}) is older than the deployed management Worker (${workerVersion}).`,
        likely_cause: "The Cloudflare Workers were updated from another machine or a newer CLI release.",
        next_action: "Update the local CLI with npm install -g @podaerie/cli@latest.",
      };
    }
    case "worker_version_unknown": {
      const cliVersion = params.cliVersion ?? "current";
      return {
        code: "worker_version_unknown",
        severity: "warning",
        target: "management_api",
        message: `Deployed management Worker did not report a PodAerie-Worker-Version header (local CLI is ${cliVersion}).`,
        likely_cause: "The management Worker was deployed with a release prior to version-header support (or a proxy stripped the header).",
        next_action: "Run podaerie upgrade (or podaerie setup --update) on your deployment machine to deploy a versioned Worker.",
      };
    }
    case "r2_bucket_not_found":
      return {
        code: "r2_bucket_not_found",
        severity: "error",
        target: "r2_management_bucket",
        message: "Configured R2 management bucket was not found.",
        likely_cause: "management_bucket or account_id in .podaerie/config.toml does not match an existing R2 bucket.",
        next_action: "Verify account_id and management_bucket in .podaerie/config.toml against your Cloudflare R2 buckets.",
      };
    case "r2_auth_failed":
      return {
        code: "r2_auth_failed",
        severity: "error",
        target: "r2_management_bucket",
        message: "R2 rejected the configured S3 credentials.",
        likely_cause: "r2_access_key_id or r2_secret_access_key is invalid, expired, revoked, or mismatched with account_id.",
        next_action: "Check the active profile with podaerie auth list and verify r2_access_key_id, r2_secret_access_key, and account_id.",
      };
    case "r2_access_denied":
      return {
        code: "r2_access_denied",
        severity: "error",
        target: "r2_management_bucket",
        message: "R2 denied bucket listing (ListObjectsV2) on the configured management bucket.",
        likely_cause: "The R2 token lacks read/list permission or is scoped to a different bucket.",
        next_action: "Check the R2 API token bucket scope and permissions for the management bucket without modifying objects.",
      };
    case "r2_timeout":
      return {
        code: "r2_timeout",
        severity: "error",
        target: "r2_management_bucket",
        message: "R2 bucket listing request timed out.",
        likely_cause: "Network latency, firewall filtering, or an unreachable R2 endpoint prevented completion within the timeout.",
        next_action: "Check network connectivity and account_id / r2_endpoint in .podaerie/config.toml, then retry podaerie doctor.",
      };
    case "r2_unreachable":
      return {
        code: "r2_unreachable",
        severity: "error",
        target: "r2_management_bucket",
        message: "Could not connect to the R2 S3 endpoint.",
        likely_cause: "No network access, DNS failure, TLS error, or an invalid r2_endpoint / account_id.",
        next_action: "Check network connectivity and verify account_id (and optional r2_endpoint) in .podaerie/config.toml.",
      };
    case "r2_service_error": {
      const status = safeStatus(params.httpStatus);
      return {
        code: "r2_service_error",
        severity: "error",
        target: "r2_management_bucket",
        message: `R2 returned a service error${status ? ` (HTTP ${status})` : ""} during bucket listing.`,
        likely_cause: "Cloudflare R2 encountered a transient service error.",
        next_action: "Retry podaerie doctor shortly and check Cloudflare status if the failure continues.",
      };
    }
    case "r2_probe_failed":
    default:
      return {
        code: "r2_probe_failed",
        severity: "error",
        target: "r2_management_bucket",
        message: "R2 bucket listing check failed for an undetermined reason.",
        likely_cause: "The R2 endpoint returned an unexpected error or network interruption.",
        next_action: "Verify account_id, management_bucket, r2_endpoint, and R2 credentials (podaerie auth list), then retry podaerie doctor.",
      };
  }
}

export function isNodeVersionSupported(versionString: string): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(versionString.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const [reqMajor, reqMinor, reqPatch] = REQUIRED_NODE_TUPLE;
  if (major !== reqMajor) return major > reqMajor;
  if (minor !== reqMinor) return minor > reqMinor;
  return patch >= reqPatch;
}

export interface SharedEnvironmentGuidance {
  category: EnvironmentFailureCategory;
  message: string;
  likely_cause: string;
  next_action: string;
}

/** Classify a known management/environment error into safe, allowlisted troubleshooting guidance. */
export function classifyManagementErrorForGuidance(error: unknown): SharedEnvironmentGuidance | null {
  if (error instanceof RejectedOperationError) {
    if (error.code === "unsupported_worker") {
      const issue = buildDiagnosticIssue("management_protocol_mismatch");
      return {
        category: "management_protocol_mismatch",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
    if (error.status === 401) {
      const issue = buildDiagnosticIssue("management_auth_failed");
      return {
        category: "management_auth_failed",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
    if (error.status === 403) {
      const issue = buildDiagnosticIssue("management_forbidden");
      return {
        category: "management_forbidden",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
    if (error.status >= 500 && error.status <= 599) {
      const issue = buildDiagnosticIssue("management_server_error", { httpStatus: error.status });
      return {
        category: "management_server_error",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
    return null;
  }
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      const issue = buildDiagnosticIssue("management_timeout");
      return {
        category: "management_timeout",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
    const checkStatusMatch = /^Check request failed \(HTTP (\d{3})\)$/.exec(error.message);
    if (checkStatusMatch) {
      const status = Number(checkStatusMatch[1]);
      if (status === 401) {
        const issue = buildDiagnosticIssue("management_auth_failed");
        return { category: "management_auth_failed", message: issue.message, likely_cause: issue.likely_cause, next_action: issue.next_action };
      }
      if (status === 403) {
        const issue = buildDiagnosticIssue("management_forbidden");
        return { category: "management_forbidden", message: issue.message, likely_cause: issue.likely_cause, next_action: issue.next_action };
      }
      if (status >= 500 && status <= 599) {
        const issue = buildDiagnosticIssue("management_server_error", { httpStatus: status });
        return { category: "management_server_error", message: issue.message, likely_cause: issue.likely_cause, next_action: issue.next_action };
      }
    }
    if (error.name === "TypeError" || /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(error.message)) {
      const issue = buildDiagnosticIssue("management_unreachable");
      return {
        category: "management_unreachable",
        message: issue.message,
        likely_cause: issue.likely_cause,
        next_action: issue.next_action,
      };
    }
  }
  return null;
}

export function formatEnvironmentGuidanceText(issue: DiagnosticIssue, includeDoctorHint = true): string {
  const doctorHint = includeDoctorHint && !issue.next_action.includes("podaerie doctor")
    ? " Run podaerie doctor for full environment diagnostics."
    : "";
  return `${issue.message} ${issue.next_action}${doctorHint}`;
}

export function wrapCheckEnvironmentError(error: unknown, stage: "config" | "credentials" | "remote"): Error | null {
  if (stage === "config") {
    const isMissing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
    const issue = buildDiagnosticIssue(isMissing ? "workspace_not_initialized" : "config_malformed");
    return new Error(formatEnvironmentGuidanceText(issue));
  }
  if (stage === "credentials") {
    const isInvalidProfile = error instanceof Error && error.message.includes("profile must be");
    const issue = buildDiagnosticIssue(isInvalidProfile ? "profile_invalid" : "credentials_malformed");
    return new Error(formatEnvironmentGuidanceText(issue));
  }
  const guidance = classifyManagementErrorForGuidance(error);
  if (!guidance) return null;
  const issue = buildDiagnosticIssue(guidance.category, {
    httpStatus: error instanceof RejectedOperationError ? error.status : undefined,
  });
  const text = formatEnvironmentGuidanceText(issue);
  if (error instanceof RejectedOperationError) {
    return new RejectedOperationError(text, error.status, error.code, error.path, error.operationMatched);
  }
  return new Error(text);
}
