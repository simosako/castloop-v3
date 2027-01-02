import { MANAGEMENT_PROTOCOL } from "@podaerie/domain";
import { probeManagementCapabilities, type ManagementCapabilitiesProbeResult, type ManagementProbeOptions } from "./api";
import {
  buildDiagnosticIssue,
  CF_USAGE_NOTE,
  R2_PERMISSION_LIMIT_NOTE,
  type DiagnosticCheck,
  type DiagnosticIssue,
} from "./diagnostics";
import {
  inspectDoctorLocal,
  type CredentialsSummary,
  type LocalDoctorDependencies,
  type RuntimeInfo,
  type WorkspaceSummary,
} from "./doctor-local";
import { probeR2ManagementBucket, type R2BucketProbeResult, type R2ProbeOptions } from "./r2";
import { compareSemver } from "./semver";

export interface DoctorData {
  runtime: RuntimeInfo;
  workspace: WorkspaceSummary;
  credentials: CredentialsSummary;
  checks: DiagnosticCheck[];
  notes: string[];
}

export interface DoctorReport {
  version: 1;
  command: "doctor";
  data: DoctorData;
  issues: DiagnosticIssue[];
  next_action: string | null;
  exit_code: 0 | 1;
}

export interface DoctorOptions {
  json?: boolean;
}

export interface DoctorDependencies extends LocalDoctorDependencies {
  probeManagement?: (origin: string, token: string, options?: ManagementProbeOptions) => Promise<ManagementCapabilitiesProbeResult>;
  probeR2?: typeof probeR2ManagementBucket;
  managementTimeoutMs?: number;
  r2TimeoutMs?: number;
  r2ProbeOptions?: R2ProbeOptions;
  managementTransport?: ManagementProbeOptions["transport"];
}

function mapManagementProbe(
  result: ManagementCapabilitiesProbeResult,
  cliVersion: string,
): { check: DiagnosticCheck; issue?: DiagnosticIssue } {
  switch (result.status) {
    case "ok": {
      const workerVersion = result.worker_version ?? null;
      let warning: DiagnosticIssue | undefined;
      if (workerVersion === null) {
        warning = buildDiagnosticIssue("worker_version_unknown", { cliVersion });
      } else {
        const cmp = compareSemver(workerVersion, cliVersion);
        if (cmp !== null && cmp < 0) {
          warning = buildDiagnosticIssue("worker_version_outdated", { workerVersion, cliVersion });
        } else if (cmp !== null && cmp > 0) {
          warning = buildDiagnosticIssue("cli_version_outdated", { workerVersion, cliVersion });
        }
      }
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "pass",
          summary: workerVersion
            ? `Management API authenticated and compatible (protocol ${result.protocol_version}, Worker ${workerVersion}).`
            : `Management API authenticated and compatible (protocol ${result.protocol_version}, Worker version unknown).`,
          details: {
            authenticated: true,
            protocol_version: result.protocol_version,
            expected_protocol: MANAGEMENT_PROTOCOL,
            worker_version: workerVersion,
          },
        },
        ...(warning ? { issue: warning } : {}),
      };
    }
    case "auth_failed": {
      const issue = buildDiagnosticIssue("management_auth_failed");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status, authenticated: false, protocol_compatible: null },
          issue,
        },
        issue,
      };
    }
    case "forbidden": {
      const issue = buildDiagnosticIssue("management_forbidden");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status, authenticated: false, protocol_compatible: null },
          issue,
        },
        issue,
      };
    }
    case "redirect": {
      const issue = buildDiagnosticIssue("management_redirect");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status, redirected: true },
          issue,
        },
        issue,
      };
    }
    case "capabilities_missing": {
      const issue = buildDiagnosticIssue("management_capabilities_missing");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status },
          issue,
        },
        issue,
      };
    }
    case "protocol_mismatch": {
      const issue = buildDiagnosticIssue("management_protocol_mismatch", {
        observedProtocol: result.observed_protocol,
      });
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: {
            authenticated: true,
            protocol_version: result.observed_protocol,
            expected_protocol: result.expected_protocol,
            protocol_compatible: false,
          },
          issue,
        },
        issue,
      };
    }
    case "malformed_response": {
      const issue = buildDiagnosticIssue("management_malformed_response");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status },
          issue,
        },
        issue,
      };
    }
    case "server_error": {
      const issue = buildDiagnosticIssue("management_server_error", { httpStatus: result.http_status });
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status },
          issue,
        },
        issue,
      };
    }
    case "request_failed": {
      const issue = buildDiagnosticIssue("management_request_failed", { httpStatus: result.http_status });
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { http_status: result.http_status },
          issue,
        },
        issue,
      };
    }
    case "timeout": {
      const issue = buildDiagnosticIssue("management_timeout");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { timed_out: true },
          issue,
        },
        issue,
      };
    }
    case "unreachable":
    default: {
      const issue = buildDiagnosticIssue("management_unreachable");
      return {
        check: {
          id: "management_api",
          target: "management_api",
          status: "fail",
          summary: issue.message,
          details: { reachable: false },
          issue,
        },
        issue,
      };
    }
  }
}

function mapR2Probe(result: R2BucketProbeResult): { check: DiagnosticCheck; issue?: DiagnosticIssue } {
  switch (result.status) {
    case "ok":
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "pass",
          summary: "Management bucket listing (ListObjectsV2) succeeded (does not verify upload or write permission).",
          details: {
            operation: "ListObjectsV2",
            max_keys: 1,
            upload_verified: false,
          },
        },
      };
    case "bucket_not_found": {
      const issue = buildDiagnosticIssue("r2_bucket_not_found");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2" },
          issue,
        },
        issue,
      };
    }
    case "auth_failed": {
      const issue = buildDiagnosticIssue("r2_auth_failed");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2" },
          issue,
        },
        issue,
      };
    }
    case "access_denied": {
      const issue = buildDiagnosticIssue("r2_access_denied");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2" },
          issue,
        },
        issue,
      };
    }
    case "timeout": {
      const issue = buildDiagnosticIssue("r2_timeout");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2", timed_out: true },
          issue,
        },
        issue,
      };
    }
    case "unreachable": {
      const issue = buildDiagnosticIssue("r2_unreachable");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2", reachable: false },
          issue,
        },
        issue,
      };
    }
    case "service_error": {
      const issue = buildDiagnosticIssue("r2_service_error", { httpStatus: result.http_status });
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2", http_status: result.http_status },
          issue,
        },
        issue,
      };
    }
    case "probe_failed":
    default: {
      const issue = buildDiagnosticIssue("r2_probe_failed");
      return {
        check: {
          id: "r2_management_bucket",
          target: "r2_management_bucket",
          status: "fail",
          summary: issue.message,
          details: { operation: "ListObjectsV2" },
          issue,
        },
        issue,
      };
    }
  }
}

export async function collectDoctorReport(root: string, deps: DoctorDependencies = {}): Promise<DoctorReport> {
  const local = await inspectDoctorLocal(root, deps);
  const checks: DiagnosticCheck[] = [...local.checks];
  const issues: DiagnosticIssue[] = [...local.issues];

  const probeManagementFn = deps.probeManagement ?? probeManagementCapabilities;
  const probeR2Fn = deps.probeR2 ?? probeR2ManagementBucket;

  const managementPromise: Promise<{ check: DiagnosticCheck; issue?: DiagnosticIssue }> =
    local.resolved.managementReady && local.resolved.config?.management_url && local.resolved.secrets?.admin_token
      ? probeManagementFn(local.resolved.config.management_url, local.resolved.secrets.admin_token, {
          timeoutMs: deps.managementTimeoutMs,
          transport: deps.managementTransport,
        }).then(result => mapManagementProbe(result, local.runtime.cli_version))
      : Promise.resolve({
          check: {
            id: "management_api",
            target: "management_api",
            status: "skip",
            summary: "Management API check was skipped.",
            skip_reason: local.resolved.managementSkipReason ?? "Skipped because prerequisites are missing.",
          },
        });

  const r2Promise: Promise<{ check: DiagnosticCheck; issue?: DiagnosticIssue }> =
    local.resolved.r2Ready &&
    local.resolved.config?.account_id &&
    local.resolved.config?.management_bucket &&
    local.resolved.secrets?.r2_access_key_id &&
    local.resolved.secrets?.r2_secret_access_key
      ? probeR2Fn(
          {
            accountId: local.resolved.config.account_id,
            bucket: local.resolved.config.management_bucket,
            endpoint: local.resolved.config.r2_endpoint,
            accessKeyId: local.resolved.secrets.r2_access_key_id,
            secretAccessKey: local.resolved.secrets.r2_secret_access_key,
          },
          {
            ...deps.r2ProbeOptions,
            timeoutMs: deps.r2TimeoutMs ?? deps.r2ProbeOptions?.timeoutMs,
          },
        ).then(mapR2Probe)
      : Promise.resolve({
          check: {
            id: "r2_management_bucket",
            target: "r2_management_bucket",
            status: "skip",
            summary: "R2 management bucket listing check was skipped.",
            skip_reason: local.resolved.r2SkipReason ?? "Skipped because prerequisites are missing.",
          },
        });

  const [managementResult, r2Result] = await Promise.all([managementPromise, r2Promise]);

  checks.push(managementResult.check);
  if (managementResult.issue) issues.push(managementResult.issue);

  checks.push(r2Result.check);
  if (r2Result.issue) issues.push(r2Result.issue);

  const allPassed = checks.every(check => check.status === "pass") && issues.every(issue => issue.severity !== "error");
  const firstError = issues.find(issue => issue.severity === "error") ?? null;

  return {
    version: 1,
    command: "doctor",
    data: {
      runtime: local.runtime,
      workspace: local.workspace,
      credentials: local.credentials,
      checks,
      notes: [CF_USAGE_NOTE, R2_PERMISSION_LIMIT_NOTE],
    },
    issues,
    next_action: firstError ? firstError.next_action : null,
    exit_code: allPassed ? 0 : 1,
  };
}

export function renderDoctorText(report: DoctorReport): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const { data } = report;

  const passed = data.checks.filter(c => c.status === "pass").length;
  const failed = data.checks.filter(c => c.status === "fail").length;
  const skipped = data.checks.filter(c => c.status === "skip").length;

  const warningCount = report.issues.filter(i => i.severity === "warning").length;
  stdout.push(
    report.exit_code === 0
      ? `PodAerie doctor — OK (${passed} passed${warningCount > 0 ? `, ${warningCount} warning${warningCount === 1 ? "" : "s"}` : ""})`
      : `PodAerie doctor — issues found (${passed} passed, ${failed} failed, ${skipped} skipped${warningCount > 0 ? `, ${warningCount} warning${warningCount === 1 ? "" : "s"}` : ""})`,
  );
  stdout.push(
    `Runtime: PodAerie CLI ${data.runtime.cli_version}, Node.js ${data.runtime.node_version} (requires ${data.runtime.required_node})`,
  );
  if (data.workspace.initialized && data.workspace.config_valid) {
    stdout.push(
      `Profile: ${data.workspace.profile ?? "(default)"} (source: ${data.workspace.profile_source})`,
    );
  }
  stdout.push("");

  for (const check of data.checks) {
    const badge = check.status === "pass" ? "PASS" : check.status === "fail" ? "FAIL" : "SKIP";
    stdout.push(`[${badge}] ${check.id}: ${check.summary}`);
    if (check.status === "skip" && check.skip_reason) {
      stdout.push(`  Reason: ${check.skip_reason}`);
    }
  }

  stdout.push("");
  for (const note of data.notes) {
    stdout.push(`Note: ${note}`);
  }

  for (const issue of report.issues) {
    const prefix = issue.severity === "warning" ? "WARN " : "";
    stderr.push(`${prefix}${issue.code} (${issue.target}): ${issue.message}`);
    stderr.push(`  Likely cause: ${issue.likely_cause}`);
    stderr.push(`  Next: ${issue.next_action}`);
  }

  return { stdout, stderr };
}

export async function runDoctorCommand(root: string, options: DoctorOptions = {}): Promise<DoctorReport> {
  const report = await collectDoctorReport(root);
  process.exitCode = report.exit_code;
  if (options.json) {
    console.log(JSON.stringify(report));
  } else {
    const rendered = renderDoctorText(report);
    for (const line of rendered.stdout) console.log(line);
    for (const line of rendered.stderr) console.error(line);
  }
  return report;
}
