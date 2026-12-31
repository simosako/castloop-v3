import { episodeStatusSchema, showIdPattern, type EpisodeStatus } from "@podaerie/domain";
import { fetchShows, managementRequest, RejectedOperationError, requireGuards } from "./api";
import { credentialsDirectory, readConfig, readSecrets } from "./config";
import { buildDiagnosticIssue, classifyManagementErrorForGuidance } from "./diagnostics";
import { MixedRevisionError, paginateEpisodes } from "./management";
import { deliveryCheck } from "./operations";
import {
  inspectLocalWorkspace,
  type LocalRecoveryStatus,
  type LocalShowStatus,
  type PendingReceiptSummary,
  type StatusIssue,
} from "./status-local";

export type EpisodeCounts = Record<EpisodeStatus, number>;

export interface NextRelease {
  episode_id: string;
  published_at_ms: number;
  published_at: string;
  timezone: "UTC";
}

export interface RemoteShowStatus {
  state: "available" | "local_only" | "deleted" | "skipped" | "unavailable";
  revision: number | null;
  observed_at_ms: number | null;
  observed_at: string | null;
  publish: boolean | null;
  restore_hold: boolean | null;
  withdrawal: "pending" | "blocked" | "failed" | "applied" | null;
  counts: EpisodeCounts | null;
  overdue_episode_ids: string[] | null;
  error_episode_ids: string[] | null;
  next_release: NextRelease | null;
  next_checks: string[];
}

export interface ShowStatusEntry {
  show_id: string;
  local: LocalShowStatus;
  remote: RemoteShowStatus;
}

export interface WorkspaceStatusData {
  mode: "online" | "local";
  selected_show: string | null;
  empty: boolean;
  delivery_note: string;
  remote: {
    state: "complete" | "partial" | "failed" | "skipped";
    discovery: "complete" | "incomplete" | "failed" | "skipped" | "direct";
  };
  local: {
    baseline: "available" | "unavailable";
    pending_operations: PendingReceiptSummary[];
    pending_note: string;
    local_recovery: LocalRecoveryStatus;
  };
  shows: ShowStatusEntry[];
}

export interface WorkspaceStatusReport {
  version: 1;
  command: "status";
  data: WorkspaceStatusData | null;
  issues: StatusIssue[];
  next_action: string | null;
  exit_code: 0 | 1 | 2;
}

export interface StatusOptions {
  show?: string;
  local?: boolean;
  json?: boolean;
}

export interface StatusDependencies {
  readConfig?: typeof readConfig;
  readSecrets?: typeof readSecrets;
  credentialsDirectory?: typeof credentialsDirectory;
  env?: Readonly<Record<string, string | undefined>>;
  requireGuards?: typeof requireGuards;
  fetchShows?: typeof fetchShows;
  managementRequest?: typeof managementRequest;
}

export const DELIVERY_NOTE =
  "Recorded publication status does not verify live delivery; run podaerie check --show <show> --delivery to probe the public feed and audio.";
export const PENDING_NOTE =
  "A retained pending receipt does not prove whether the server accepted or rejected the operation. See docs/operations.md before retrying or abandoning.";

function emptyCounts(): EpisodeCounts {
  return Object.fromEntries(episodeStatusSchema.options.map(status => [status, 0])) as EpisodeCounts;
}

function emptyRemote(state: Exclude<RemoteShowStatus["state"], "available">, next_checks: string[] = []): RemoteShowStatus {
  return {
    state,
    revision: null,
    observed_at_ms: null,
    observed_at: null,
    publish: null,
    restore_hold: null,
    withdrawal: null,
    counts: null,
    overdue_episode_ids: null,
    error_episode_ids: null,
    next_release: null,
    next_checks,
  };
}

function absentLocal(baselineAvailable: boolean): LocalShowStatus {
  return {
    present: false,
    baseline: baselineAvailable ? "none" : "unavailable",
    changes: null,
  };
}

function sanitizeRemoteError(error: unknown, path: string, showId?: string): StatusIssue {
  if (error instanceof MixedRevisionError) {
    return {
      code: "mixed_revision",
      severity: "error",
      path,
      message: "Show revision changed while reading Episode pages; counts are unavailable.",
      next_action: showId ? `podaerie status --show ${showId}` : "podaerie status",
    };
  }
  if (error instanceof RejectedOperationError) {
    if (error.code === "unsupported_worker") {
      const guidance = buildDiagnosticIssue("management_protocol_mismatch");
      return {
        code: "unsupported_worker",
        severity: "error",
        path,
        message: "Management Worker version does not match this CLI (protocol 4 required).",
        next_action: `${guidance.next_action} Run podaerie doctor to verify environment compatibility.`,
      };
    }
    if (error.status === 401 || error.status === 403) {
      const guidance = buildDiagnosticIssue(error.status === 401 ? "management_auth_failed" : "management_forbidden");
      return {
        code: "authentication_failed",
        severity: "error",
        path,
        message: guidance.message,
        next_action: `${guidance.next_action} Run podaerie doctor to verify credentials and connectivity.`,
      };
    }
    if (error.status === 404) {
      return {
        code: "show_not_found",
        severity: "error",
        path,
        message: "Show was not found on the management API.",
        next_action: "Run podaerie show list to confirm remote Shows.",
      };
    }
    if (error.status === 409) {
      return {
        code: "selection_changed",
        severity: "error",
        path,
        message: "Show state changed while reading Episodes; counts are unavailable.",
        next_action: showId ? `podaerie status --show ${showId}` : "podaerie status",
      };
    }
    if (error.status >= 500 && error.status <= 599) {
      const guidance = buildDiagnosticIssue("management_server_error", { httpStatus: error.status });
      return {
        code: "remote_request_failed",
        severity: "error",
        path,
        message: guidance.message,
        next_action: showId ? `podaerie check --show ${showId}` : `${guidance.next_action} Or run podaerie status --local.`,
      };
    }
    return {
      code: "remote_request_failed",
      severity: "error",
      path,
      message: `Management API request failed (HTTP ${error.status}).`,
      next_action: showId ? `podaerie check --show ${showId}` : "Retry podaerie status or run podaerie status --local.",
    };
  }
  if (error instanceof Error && (error.name === "ZodError" || error.message.includes("Invalid") || error.message.includes("Duplicate"))) {
    const guidance = buildDiagnosticIssue("management_malformed_response");
    return {
      code: "invalid_remote_response",
      severity: "error",
      path,
      message: "Management API returned an unexpected response; counts are unavailable.",
      next_action: `${guidance.next_action} Run podaerie doctor to verify the endpoint.`,
    };
  }
  const shared = classifyManagementErrorForGuidance(error);
  const guidance = shared ?? buildDiagnosticIssue("management_unreachable");
  return {
    code: "remote_unavailable",
    severity: "error",
    path,
    message: guidance.message,
    next_action: `${guidance.next_action} Run podaerie doctor or podaerie status --local.`,
  };
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

async function aggregateRemoteShow(
  origin: string,
  token: string,
  showId: string,
  request: typeof managementRequest,
): Promise<{ remote: RemoteShowStatus; warnings: StatusIssue[] }> {
  const counts = emptyCounts();
  const overdueIds: string[] = [];
  const errorIds: string[] = [];
  const seenIds = new Set<string>();
  let nextCandidate: { episode_id: string; published_at_ms: number } | null = null;

  const first = await paginateEpisodes(
    origin,
    token,
    showId,
    {},
    (firstPage, rows) => {
      const observedAtMs = firstPage.observed_at_ms;
      for (const row of rows) {
        if (seenIds.has(row.episode_id)) throw new Error("Duplicate Episode in pagination");
        seenIds.add(row.episode_id);
        counts[row.status]++;
        if (row.status === "error") {
          errorIds.push(row.episode_id);
        }
        if (row.status === "scheduled" && row.published_at_ms !== null) {
          if (row.published_at_ms < observedAtMs) {
            overdueIds.push(row.episode_id);
          } else if (
            !nextCandidate ||
            row.published_at_ms < nextCandidate.published_at_ms ||
            (row.published_at_ms === nextCandidate.published_at_ms && row.episode_id < nextCandidate.episode_id)
          ) {
            nextCandidate = { episode_id: row.episode_id, published_at_ms: row.published_at_ms };
          }
        }
      }
    },
    request,
  );

  overdueIds.sort();
  errorIds.sort();

  const next_release: NextRelease | null = nextCandidate
    ? {
        episode_id: (nextCandidate as { episode_id: string; published_at_ms: number }).episode_id,
        published_at_ms: (nextCandidate as { episode_id: string; published_at_ms: number }).published_at_ms,
        published_at: new Date((nextCandidate as { episode_id: string; published_at_ms: number }).published_at_ms).toISOString(),
        timezone: "UTC",
      }
    : null;

  const warnings: StatusIssue[] = [];
  const nextChecks: string[] = [];

  if (first.restore_hold) {
    nextChecks.push(`podaerie restore ${showId} --status`);
    warnings.push({
      code: "restore_hold_active",
      severity: "warning",
      path: showId,
      message: `Show ${showId} has an active restore hold; publication is paused until resumed or undone.`,
      next_action: `podaerie restore ${showId} --status`,
    });
  }

  if (first.withdrawal && first.withdrawal !== "applied") {
    nextChecks.push(`podaerie check --show ${showId}`);
    nextChecks.push(`podaerie recover ${showId}`);
    warnings.push({
      code: "withdrawal_incomplete",
      severity: "warning",
      path: showId,
      message: `Show ${showId} withdrawal is ${first.withdrawal}; public content may remain accessible.`,
      next_action: `podaerie check --show ${showId}`,
    });
  }

  if (!first.publish) {
    warnings.push({
      code: "show_stopped",
      severity: "warning",
      path: showId,
      message: `Show ${showId} publication is stopped (unpublished).`,
      next_action: `podaerie show info ${showId}`,
    });
  }

  if (errorIds.length > 0) {
    nextChecks.push(`podaerie check --show ${showId}`);
    warnings.push({
      code: "episode_errors",
      severity: "warning",
      path: showId,
      message: `Show ${showId} has ${errorIds.length} Episode(s) in error status (${errorIds.join(", ")}).`,
      next_action: `podaerie check --show ${showId}`,
    });
  }

  if (overdueIds.length > 0) {
    nextChecks.push(`podaerie show info ${showId}`);
    nextChecks.push(deliveryCheck(showId));
    warnings.push({
      code: "overdue_releases",
      severity: "warning",
      path: showId,
      message: `Show ${showId} has ${overdueIds.length} overdue scheduled Episode(s) (${overdueIds.join(", ")}); inspect the Show and delivery before taking action.`,
      next_action: `Inspect the Show (podaerie show info ${showId}) and delivery (${deliveryCheck(showId)}) before taking action.`,
    });
  }

  if (counts.published > 0 || counts.publishing > 0) {
    nextChecks.push(deliveryCheck(showId));
  }

  return {
    remote: {
      state: "available",
      revision: first.revision,
      observed_at_ms: first.observed_at_ms,
      observed_at: new Date(first.observed_at_ms).toISOString(),
      publish: first.publish,
      restore_hold: first.restore_hold,
      withdrawal: first.withdrawal,
      counts,
      overdue_episode_ids: overdueIds,
      error_episode_ids: errorIds,
      next_release,
      next_checks: dedupe(nextChecks),
    },
    warnings,
  };
}

function pickNextAction(issues: StatusIssue[], shows: ShowStatusEntry[], pending: PendingReceiptSummary[]): string | null {
  const firstError = issues.find(item => item.severity === "error" && item.next_action);
  if (firstError) return firstError.next_action;
  const firstWarning = issues.find(item => item.severity === "warning" && item.next_action);
  if (firstWarning) return firstWarning.next_action;
  if (pending.length > 0) return pending[0]!.next_action;
  for (const show of shows) {
    if (show.remote.next_checks.length > 0) return show.remote.next_checks[0]!;
  }
  return null;
}

export async function collectWorkspaceStatus(
  root: string,
  options: StatusOptions = {},
  deps: StatusDependencies = {},
): Promise<WorkspaceStatusReport> {
  const selectedShow = options.show;
  if (selectedShow !== undefined && !showIdPattern.test(selectedShow)) {
    const issue: StatusIssue = {
      code: "invalid_show_id",
      severity: "error",
      path: "--show",
      message: "Invalid show ID",
      next_action: "Provide a valid Show ID (for example s-01234567) or omit --show.",
    };
    return {
      version: 1,
      command: "status",
      data: null,
      issues: [issue],
      next_action: issue.next_action,
      exit_code: 2,
    };
  }

  const local = await inspectLocalWorkspace(root, selectedShow);
  const issues: StatusIssue[] = [...local.issues];
  const baselineAvailable = local.baseline === "available";

  if (local.pending_operations.length > 0) {
    issues.push({
      code: "pending_operations",
      severity: "warning",
      path: ".podaerie/pending",
      message: `${local.pending_operations.length} active pending operation receipt(s) found.`,
      next_action: local.pending_operations[0]!.next_action,
    });
  }

  const localOnly = !!options.local;
  if (localOnly) {
    const showIds = Object.keys(local.shows).sort();
    const shows: ShowStatusEntry[] = showIds.map(showId => ({
      show_id: showId,
      local: local.shows[showId]!,
      remote: emptyRemote("skipped"),
    }));
    const exitCode: 0 | 1 = issues.some(item => item.severity === "error") ? 1 : 0;
    return {
      version: 1,
      command: "status",
      data: {
        mode: "local",
        selected_show: selectedShow ?? null,
        empty: shows.length === 0 && baselineAvailable,
        delivery_note: DELIVERY_NOTE,
        remote: { state: "skipped", discovery: "skipped" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: exitCode,
    };
  }

  const readConfigFn = deps.readConfig ?? readConfig;
  const readSecretsFn = deps.readSecrets ?? readSecrets;
  const credsDirFn = deps.credentialsDirectory ?? credentialsDirectory;
  const env = deps.env ?? process.env;
  const requireGuardsFn = deps.requireGuards ?? requireGuards;
  const fetchShowsFn = deps.fetchShows ?? fetchShows;
  const requestFn = deps.managementRequest ?? managementRequest;

  const unavailableShows = (): ShowStatusEntry[] => {
    const ids = new Set<string>(Object.keys(local.shows));
    if (selectedShow) ids.add(selectedShow);
    return [...ids].sort().map(showId => ({
      show_id: showId,
      local: local.shows[showId] ?? absentLocal(baselineAvailable),
      remote: emptyRemote("unavailable"),
    }));
  };

  let config;
  try {
    config = await readConfigFn(root);
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
    const guidance = buildDiagnosticIssue(isMissing ? "workspace_not_initialized" : "config_malformed");
    issues.push({
      code: "config_unavailable",
      severity: "error",
      path: ".podaerie/config.toml",
      message: `${guidance.message} Remote status is unavailable.`,
      next_action: `${guidance.next_action} Or run podaerie doctor / podaerie status --local.`,
    });
    const shows = unavailableShows();
    return {
      version: 1,
      command: "status",
      data: {
        mode: "online",
        selected_show: selectedShow ?? null,
        empty: false,
        delivery_note: DELIVERY_NOTE,
        remote: { state: "failed", discovery: selectedShow ? "direct" : "failed" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: 1,
    };
  }

  let secrets;
  try {
    secrets = await readSecretsFn(credsDirFn(env), env, config.profile);
  } catch (error) {
    const isInvalidProfile = error instanceof Error && error.message.includes("profile must be");
    const guidance = buildDiagnosticIssue(isInvalidProfile ? "profile_invalid" : "credentials_malformed");
    issues.push({
      code: "credentials_unavailable",
      severity: "error",
      path: "credentials.toml",
      message: `${guidance.message} Remote status is unavailable.`,
      next_action: `${guidance.next_action} Or run podaerie doctor / podaerie status --local.`,
    });
    const shows = unavailableShows();
    return {
      version: 1,
      command: "status",
      data: {
        mode: "online",
        selected_show: selectedShow ?? null,
        empty: false,
        delivery_note: DELIVERY_NOTE,
        remote: { state: "failed", discovery: selectedShow ? "direct" : "failed" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: 1,
    };
  }

  const origin = config.management_url;
  const token = secrets.admin_token;
  if (!origin || !token) {
    if (!origin) {
      const guidance = buildDiagnosticIssue("management_url_missing");
      issues.push({
        code: "management_url_missing",
        severity: "error",
        path: ".podaerie/config.toml",
        message: `${guidance.message} Remote status is unavailable.`,
        next_action: `${guidance.next_action} Or run podaerie doctor / podaerie status --local.`,
      });
    }
    if (!token) {
      const guidance = buildDiagnosticIssue("admin_token_missing", {
        profile: env.PODAERIE_PROFILE || config.profile || null,
        maskedEnvVars: env.PODAERIE_ADMIN_TOKEN === "" ? ["PODAERIE_ADMIN_TOKEN"] : [],
      });
      issues.push({
        code: "credentials_missing",
        severity: "error",
        path: "credentials",
        message: `${guidance.message} Remote status is unavailable.`,
        next_action: `${guidance.next_action} Or run podaerie doctor / podaerie status --local.`,
      });
    }
    const shows = unavailableShows();
    return {
      version: 1,
      command: "status",
      data: {
        mode: "online",
        selected_show: selectedShow ?? null,
        empty: false,
        delivery_note: DELIVERY_NOTE,
        remote: { state: "failed", discovery: selectedShow ? "direct" : "failed" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: 1,
    };
  }

  // Explicit --show mode: query only the selected Show directly without workspace-wide discovery.
  if (selectedShow) {
    const localShow = local.shows[selectedShow] ?? absentLocal(baselineAvailable);
    let remote: RemoteShowStatus;
    let remoteState: WorkspaceStatusData["remote"]["state"] = "complete";

    try {
      await requireGuardsFn(origin, token, selectedShow);
      const aggregated = await aggregateRemoteShow(origin, token, selectedShow, requestFn);
      remote = aggregated.remote;
      issues.push(...aggregated.warnings);
    } catch (error) {
      if (
        error instanceof RejectedOperationError &&
        error.status === 404 &&
        error.code === "not_found" &&
        localShow.present &&
        localShow.baseline === "none"
      ) {
        remote = emptyRemote("local_only", [`podaerie push --show ${selectedShow}`]);
      } else {
        remote = emptyRemote("unavailable");
        remoteState = "failed";
        issues.push(sanitizeRemoteError(error, selectedShow, selectedShow));
      }
    }

    const shows: ShowStatusEntry[] = [{ show_id: selectedShow, local: localShow, remote }];
    const exitCode: 0 | 1 = issues.some(item => item.severity === "error") ? 1 : 0;
    return {
      version: 1,
      command: "status",
      data: {
        mode: "online",
        selected_show: selectedShow,
        empty: false,
        delivery_note: DELIVERY_NOTE,
        remote: { state: remoteState, discovery: "direct" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: exitCode,
    };
  }

  // Workspace-wide online mode: discover Shows, merge with local Shows, and inspect sequentially.
  let discovered: Awaited<ReturnType<typeof fetchShows>>;
  try {
    discovered = await fetchShowsFn(origin, token);
  } catch (error) {
    issues.push(sanitizeRemoteError(error, ""));
    const shows = unavailableShows();
    return {
      version: 1,
      command: "status",
      data: {
        mode: "online",
        selected_show: null,
        empty: false,
        delivery_note: DELIVERY_NOTE,
        remote: { state: "failed", discovery: "failed" },
        local: {
          baseline: local.baseline,
          pending_operations: local.pending_operations,
          pending_note: PENDING_NOTE,
          local_recovery: local.local_recovery,
        },
        shows,
      },
      issues,
      next_action: pickNextAction(issues, shows, local.pending_operations),
      exit_code: 1,
    };
  }

  const discoveryIncomplete = discovered.issues.length > 0;
  for (const item of discovered.issues) {
    issues.push({
      code: "remote_discovery_incomplete",
      severity: "error",
      path: showIdPattern.test(item.path) ? item.path : "",
      message: "Remote Show discovery was incomplete; some Shows may be missing.",
      next_action: "Run podaerie show list or retry podaerie status.",
    });
  }

  const activeRemoteIds = new Set<string>(discovered.shows.filter(show => !show.deleted).map(show => show.show_id));
  const deletedRemoteIds = new Set<string>(discovered.shows.filter(show => show.deleted).map(show => show.show_id));
  const allShowIds = [...new Set<string>([...Object.keys(local.shows), ...activeRemoteIds])].sort();

  const shows: ShowStatusEntry[] = [];
  let remoteSucceeded = 0;
  let remoteFailed = 0;

  for (const showId of allShowIds) {
    const localShow = local.shows[showId] ?? absentLocal(baselineAvailable);
    if (activeRemoteIds.has(showId)) {
      try {
        const aggregated = await aggregateRemoteShow(origin, token, showId, requestFn);
        shows.push({ show_id: showId, local: localShow, remote: aggregated.remote });
        issues.push(...aggregated.warnings);
        remoteSucceeded++;
      } catch (error) {
        shows.push({ show_id: showId, local: localShow, remote: emptyRemote("unavailable") });
        issues.push(sanitizeRemoteError(error, showId, showId));
        remoteFailed++;
      }
    } else if (!discoveryIncomplete) {
      if (deletedRemoteIds.has(showId)) {
        shows.push({
          show_id: showId,
          local: localShow,
          remote: emptyRemote("deleted", ["podaerie show list --include-deleted"]),
        });
        issues.push({
          code: "remote_show_deleted",
          severity: "warning",
          path: showId,
          message: `Show ${showId} is deleted remotely; local files remain in the workspace.`,
          next_action: "podaerie show list --include-deleted",
        });
      } else {
        shows.push({
          show_id: showId,
          local: localShow,
          remote: emptyRemote("local_only", [`podaerie push --show ${showId}`]),
        });
      }
    } else {
      shows.push({
        show_id: showId,
        local: localShow,
        remote: emptyRemote("unavailable", [`podaerie status --show ${showId}`]),
      });
    }
  }

  const remoteState: WorkspaceStatusData["remote"]["state"] =
    discoveryIncomplete || remoteFailed > 0 ? (remoteSucceeded > 0 ? "partial" : "failed") : "complete";
  const exitCode: 0 | 1 = issues.some(item => item.severity === "error") ? 1 : 0;

  return {
    version: 1,
    command: "status",
    data: {
      mode: "online",
      selected_show: null,
      empty: shows.length === 0 && !discoveryIncomplete && baselineAvailable,
      delivery_note: DELIVERY_NOTE,
      remote: {
        state: remoteState,
        discovery: discoveryIncomplete ? "incomplete" : "complete",
      },
      local: {
        baseline: local.baseline,
        pending_operations: local.pending_operations,
        pending_note: PENDING_NOTE,
        local_recovery: local.local_recovery,
      },
      shows,
    },
    issues,
    next_action: pickNextAction(issues, shows, local.pending_operations),
    exit_code: exitCode,
  };
}

export function renderWorkspaceStatusText(report: WorkspaceStatusReport): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];

  if (!report.data) {
    for (const issue of report.issues) {
      stderr.push(`${issue.code}${issue.path ? ` (${issue.path})` : ""}: ${issue.message}${issue.next_action ? ` Next: ${issue.next_action}` : ""}`);
    }
    return { stdout, stderr };
  }

  const { data } = report;
  const scope = data.selected_show ? ` (${data.selected_show})` : "";
  if (data.mode === "local") {
    stdout.push(`Workspace status${scope} — local only (remote inspection skipped)`);
  } else {
    stdout.push(`Workspace status${scope} — remote ${data.remote.state}`);
    stdout.push(`Note: ${data.delivery_note}`);
  }

  if (data.empty) {
    stdout.push(
      data.mode === "local"
        ? "Empty workspace: no local Shows found (remote inspection skipped)."
        : "Empty workspace: no local or remote Shows found.",
    );
  }

  for (const show of data.shows) {
    const flags: string[] = [];
    if (show.remote.state === "available") {
      flags.push(show.remote.publish ? "enabled" : "stopped (unpublished)");
      if (show.remote.revision !== null) flags.push(`rev ${show.remote.revision}`);
      if (show.remote.restore_hold) flags.push("restore hold");
      if (show.remote.withdrawal && show.remote.withdrawal !== "applied") {
        flags.push(`withdrawal: ${show.remote.withdrawal} (incomplete)`);
      } else if (show.remote.withdrawal === "applied" && !show.remote.publish) {
        flags.push("withdrawal: applied");
      }
    } else if (show.remote.state === "local_only") {
      flags.push("local draft only (absent from remote discovery)");
    } else if (show.remote.state === "deleted") {
      flags.push("deleted remotely (local files remain)");
    } else if (show.remote.state === "skipped") {
      flags.push("remote skipped");
    } else {
      flags.push("remote unavailable (counts unknown)");
    }

    stdout.push("");
    stdout.push(`${show.show_id}  ${flags.join(", ")}`);

    if (show.remote.state === "available" && show.remote.counts) {
      const c = show.remote.counts;
      stdout.push(
        `  Recorded Episodes (${show.remote.observed_at} UTC): published=${c.published} scheduled=${c.scheduled} publishing=${c.publishing} unpublished=${c.unpublished} draft=${c.draft} error=${c.error}`,
      );
      if (show.remote.next_release) {
        stdout.push(
          `  Next release: ${show.remote.next_release.episode_id} at ${show.remote.next_release.published_at} (${show.remote.next_release.timezone})`,
        );
      } else {
        stdout.push("  Next release: none");
      }
      if (show.remote.overdue_episode_ids && show.remote.overdue_episode_ids.length > 0) {
        stdout.push(`  Overdue scheduled Episodes: ${show.remote.overdue_episode_ids.join(", ")}`);
      }
      if (show.remote.error_episode_ids && show.remote.error_episode_ids.length > 0) {
        stdout.push(`  Failed Episodes (error): ${show.remote.error_episode_ids.join(", ")}`);
      }
    } else if (show.remote.state === "unavailable") {
      stdout.push("  Recorded Episodes: unknown (remote status unavailable)");
    }

    if (show.local.present) {
      if (show.local.baseline === "unavailable" || show.local.changes === null) {
        stdout.push("  Local metadata: unknown (baseline unavailable)");
      } else {
        const ch = show.local.changes;
        if (!ch.new.length && !ch.edited.length && !ch.missing.length) {
          stdout.push(`  Local metadata: clean (${ch.unchanged_count} unchanged)`);
        } else {
          if (ch.new.length) stdout.push(`  Local new: ${ch.new.join(", ")}`);
          if (ch.edited.length) stdout.push(`  Local edited: ${ch.edited.join(", ")}`);
          if (ch.missing.length) stdout.push(`  Local missing (does not imply remote deletion): ${ch.missing.join(", ")}`);
          if (ch.unchanged_count > 0) stdout.push(`  Local unchanged: ${ch.unchanged_count}`);
        }
      }
    } else {
      stdout.push("  Local metadata: not pulled to this workspace");
    }

    if (show.remote.next_checks.length > 0) {
      stdout.push(`  Next check: ${show.remote.next_checks.join("; ")}`);
    }
  }

  if (data.local.pending_operations.length > 0) {
    stdout.push("");
    stdout.push(`Pending operations (${data.local.pending_operations.length}):`);
    stdout.push(`  Note: ${data.local.pending_note}`);
    for (const op of data.local.pending_operations) {
      stdout.push(`  ${op.operation_id}  show=${op.show_id}  action=${op.action}  next: ${op.next_action}`);
    }
  }

  if (data.local.local_recovery.required) {
    const rec = data.local.local_recovery;
    stdout.push("");
    stdout.push("Interrupted local ID recovery:");
    if (rec.readable && rec.kind && rec.show_id && rec.old_id && rec.new_id) {
      stdout.push(`  Interrupted ${rec.kind} ID change in ${rec.show_id}: ${rec.old_id} -> ${rec.new_id}`);
    } else if (rec.readable) {
      stdout.push("  An interrupted local ID change exists in this workspace.");
    } else {
      stdout.push("  .podaerie/reidentify.json could not be read; contents were omitted.");
    }
    if (rec.next_action) stdout.push(`  Next action: ${rec.next_action}`);
  }

  const errorIssues = report.issues.filter(item => item.severity === "error");
  if (errorIssues.length > 0) {
    for (const issue of errorIssues) {
      stderr.push(
        `${issue.code}${issue.path ? ` (${issue.path})` : ""}: ${issue.message}${issue.next_action ? ` Next: ${issue.next_action}` : ""}`,
      );
    }
  }

  return { stdout, stderr };
}

export async function runStatusCommand(root: string, options: StatusOptions = {}): Promise<WorkspaceStatusReport> {
  const report = await collectWorkspaceStatus(root, options);
  process.exitCode = report.exit_code;
  if (options.json) {
    console.log(JSON.stringify(report));
  } else {
    const rendered = renderWorkspaceStatusText(report);
    for (const line of rendered.stdout) console.log(line);
    for (const line of rendered.stderr) console.error(line);
  }
  return report;
}
