import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  MANAGEMENT_PROTOCOL,
  MAX_TOML_BYTES,
  cleanupClaimSchema,
  episodeIdPattern,
  mutationV4Schema,
  operationFingerprint,
  showIdPattern,
} from "@podaerie/domain";
import { MAX_OPERATION_BYTES } from "./api";
import { UsageError } from "./errors";
import type { FileBaseline, ShowBaseline } from "./metadata";

export type StatusIssueSeverity = "error" | "warning";

export interface StatusIssue {
  code: string;
  severity: StatusIssueSeverity;
  path: string;
  message: string;
  next_action: string | null;
}

export interface LocalFileChanges {
  new: string[];
  edited: string[];
  missing: string[];
  unchanged_count: number;
}

export interface LocalShowStatus {
  present: boolean;
  baseline: "available" | "none" | "unavailable";
  changes: LocalFileChanges | null;
}

export interface PendingReceiptSummary {
  operation_id: string;
  show_id: string;
  action: string;
  next_action: string;
}

export interface LocalRecoveryStatus {
  required: boolean;
  readable: boolean;
  kind?: "show" | "episode";
  show_id?: string;
  old_id?: string;
  new_id?: string;
  next_action: string | null;
}

export interface LocalShowsInspection {
  baseline: "available" | "unavailable";
  shows: Record<string, LocalShowStatus>;
  issues: StatusIssue[];
}

export interface LocalWorkspaceInspection extends LocalShowsInspection {
  pending_operations: PendingReceiptSummary[];
  local_recovery: LocalRecoveryStatus;
}

interface WorkspaceState {
  version: 1;
  shows: Record<string, ShowBaseline>;
}

const MAX_STATE_BYTES = 10 * 1024 * 1024;
const MAX_LOCAL_TOML_READ_BYTES = Math.max(MAX_TOML_BYTES * 8, 2 * 1024 * 1024);
const MAX_RECEIPT_BYTES = MAX_OPERATION_BYTES + 1024;
const MAX_REIDENTIFY_BYTES = 4 * 1024 * 1024;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex64Pattern = /^[0-9a-f]{64}$/;
const trackedFilePattern = /^(?:show\.toml|e-[0-9abcdefghjkmnpqrstvwxyz]{8}\/episode\.toml)$/;

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validateState(value: unknown): WorkspaceState | null {
  if (!isPlainObject(value) || value.version !== 1 || !isPlainObject(value.shows)) return null;
  const shows: Record<string, ShowBaseline> = {};
  for (const [id, rawShow] of Object.entries(value.shows)) {
    if (!showIdPattern.test(id) || !isPlainObject(rawShow)) return null;
    if (!Number.isSafeInteger(rawShow.revision) || (rawShow.revision as number) < 0 || !isPlainObject(rawShow.files)) {
      return null;
    }
    const files: Record<string, FileBaseline> = {};
    for (const [rel, rawFile] of Object.entries(rawShow.files)) {
      if (!trackedFilePattern.test(rel) || !isPlainObject(rawFile)) return null;
      if (typeof rawFile.sha256 !== "string" || !hex64Pattern.test(rawFile.sha256)) return null;
      if (rawFile.local_sha256 !== undefined && (typeof rawFile.local_sha256 !== "string" || !hex64Pattern.test(rawFile.local_sha256))) {
        return null;
      }
      if (typeof rawFile.deleted !== "boolean" || rawFile.ref !== undefined) return null;
      files[rel] = {
        sha256: rawFile.sha256,
        ...(rawFile.local_sha256 !== undefined ? { local_sha256: rawFile.local_sha256 } : {}),
        deleted: rawFile.deleted,
      };
    }
    shows[id] = { revision: rawShow.revision as number, files };
  }
  return { version: 1, shows };
}

async function readBoundedRegularFile(path: string, maxBytes: number): Promise<
  | { status: "ok"; bytes: Buffer }
  | { status: "missing" }
  | { status: "error" }
> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > maxBytes) return { status: "error" };
    const bytes = await readFile(path);
    if (bytes.length > maxBytes) return { status: "error" };
    return { status: "ok", bytes };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "error" };
  }
}

async function readLocalBaseline(root: string): Promise<{ state: WorkspaceState | null; issue: StatusIssue | null }> {
  const path = join(root, ".podaerie", "state.json");
  const file = await readBoundedRegularFile(path, MAX_STATE_BYTES);
  if (file.status === "missing") {
    return {
      state: null,
      issue: {
        code: "baseline_unavailable",
        severity: "error",
        path: ".podaerie/state.json",
        message: "Local push baseline (.podaerie/state.json) is missing; local TOML changes cannot be verified yet.",
        next_action: "Run podaerie pull to initialize the local baseline.",
      },
    };
  }
  if (file.status === "error") {
    return {
      state: null,
      issue: {
        code: "baseline_unavailable",
        severity: "error",
        path: ".podaerie/state.json",
        message: "Local push baseline could not be read; local TOML changes cannot be verified.",
        next_action: "Inspect .podaerie/state.json or check file permissions.",
      },
    };
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
    const validated = validateState(parsed);
    if (!validated) {
      return {
        state: null,
        issue: {
          code: "baseline_unavailable",
          severity: "error",
          path: ".podaerie/state.json",
          message: "Local push baseline is invalid; local TOML changes cannot be verified.",
          next_action: "Inspect .podaerie/state.json or run podaerie pull --show <show>.",
        },
      };
    }
    return { state: validated, issue: null };
  } catch {
    return {
      state: null,
      issue: {
        code: "baseline_unavailable",
        severity: "error",
        path: ".podaerie/state.json",
        message: "Local push baseline could not be parsed; local TOML changes cannot be verified.",
        next_action: "Inspect .podaerie/state.json or run podaerie pull --show <show>.",
      },
    };
  }
}

async function discoverDiskShows(root: string, onlyShow?: string): Promise<{ ids: Set<string>; issues: StatusIssue[] }> {
  const ids = new Set<string>();
  const issues: StatusIssue[] = [];
  if (onlyShow) {
    const showDir = join(root, onlyShow);
    try {
      const dirInfo = await lstat(showDir);
      if (dirInfo.isDirectory()) {
        const showToml = await readBoundedRegularFile(join(showDir, "show.toml"), MAX_LOCAL_TOML_READ_BYTES);
        if (showToml.status === "ok" || showToml.status === "error") {
          ids.add(onlyShow);
        } else {
          // Include Show directory if any Episode TOML exists locally even when show.toml is absent.
          const entries = await readdir(showDir, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isDirectory() || !episodeIdPattern.test(entry.name)) continue;
            const ep = await readBoundedRegularFile(join(showDir, entry.name, "episode.toml"), MAX_LOCAL_TOML_READ_BYTES);
            if (ep.status !== "missing") {
              ids.add(onlyShow);
              break;
            }
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        issues.push({
          code: "local_read_failed",
          severity: "error",
          path: onlyShow,
          message: "Could not inspect local Show directory.",
          next_action: "Check local workspace directory permissions.",
        });
      }
    }
    return { ids, issues };
  }

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ids, issues };
    issues.push({
      code: "local_read_failed",
      severity: "error",
      path: ".",
      message: "Could not inspect workspace directory.",
      next_action: "Check local workspace directory permissions.",
    });
    return { ids, issues };
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !showIdPattern.test(entry.name)) continue;
    const showDir = join(root, entry.name);
    const showToml = await readBoundedRegularFile(join(showDir, "show.toml"), MAX_LOCAL_TOML_READ_BYTES);
    if (showToml.status === "ok" || showToml.status === "error") {
      ids.add(entry.name);
      continue;
    }
    try {
      const subEntries = await readdir(showDir, { withFileTypes: true });
      for (const sub of subEntries) {
        if (!sub.isDirectory() || !episodeIdPattern.test(sub.name)) continue;
        const ep = await readBoundedRegularFile(join(showDir, sub.name, "episode.toml"), MAX_LOCAL_TOML_READ_BYTES);
        if (ep.status !== "missing") {
          ids.add(entry.name);
          break;
        }
      }
    } catch {
      issues.push({
        code: "local_read_failed",
        severity: "error",
        path: entry.name,
        message: "Could not inspect local Show directory.",
        next_action: "Check local workspace directory permissions.",
      });
      ids.add(entry.name);
    }
  }
  return { ids, issues };
}

/** Read-only local Show and TOML baseline inspection. Never modifies files or prepares a push. */
export async function inspectLocalShows(root: string, onlyShow?: string): Promise<LocalShowsInspection> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) {
    throw new UsageError("Invalid show ID");
  }

  const issues: StatusIssue[] = [];
  const { state, issue: baselineIssue } = await readLocalBaseline(root);
  if (baselineIssue) issues.push(baselineIssue);

  const disk = await discoverDiskShows(root, onlyShow);
  issues.push(...disk.issues);

  const showIds = new Set<string>(disk.ids);
  if (state) {
    for (const [id, entry] of Object.entries(state.shows)) {
      if (onlyShow && id !== onlyShow) continue;
      if (entry.files["show.toml"]?.deleted !== true) showIds.add(id);
    }
  }

  const shows: Record<string, LocalShowStatus> = {};
  for (const showId of [...showIds].sort()) {
    const showBaseline = state?.shows[showId];
    if (!state) {
      shows[showId] = { present: true, baseline: "unavailable", changes: null };
      continue;
    }

    const diskHashes = new Map<string, string>();
    let readFailed = false;
    const showDir = join(root, showId);
    let dirExists = false;
    try {
      const info = await lstat(showDir);
      if (info.isDirectory()) {
        dirExists = true;
      } else {
        readFailed = true;
        issues.push({
          code: "local_read_failed",
          severity: "error",
          path: showId,
          message: "Local Show path is not a regular directory.",
          next_action: "Check the workspace directory layout.",
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        readFailed = true;
        issues.push({
          code: "local_read_failed",
          severity: "error",
          path: showId,
          message: "Could not inspect local Show directory.",
          next_action: "Check local workspace directory permissions.",
        });
      }
    }

    if (dirExists && !readFailed) {
      const showFile = await readBoundedRegularFile(join(showDir, "show.toml"), MAX_LOCAL_TOML_READ_BYTES);
      if (showFile.status === "ok") {
        diskHashes.set("show.toml", sha256Hex(showFile.bytes));
      } else if (showFile.status === "error") {
        readFailed = true;
        issues.push({
          code: "local_read_failed",
          severity: "error",
          path: `${showId}/show.toml`,
          message: "Could not read local Show metadata file.",
          next_action: "Check file permissions and size for this TOML file.",
        });
      }

      try {
        const entries = await readdir(showDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || !episodeIdPattern.test(entry.name)) continue;
          const rel = `${entry.name}/episode.toml`;
          const epFile = await readBoundedRegularFile(join(showDir, rel), MAX_LOCAL_TOML_READ_BYTES);
          if (epFile.status === "ok") {
            diskHashes.set(rel, sha256Hex(epFile.bytes));
          } else if (epFile.status === "error") {
            readFailed = true;
            issues.push({
              code: "local_read_failed",
              severity: "error",
              path: `${showId}/${rel}`,
              message: "Could not read local Episode metadata file.",
              next_action: "Check file permissions and size for this TOML file.",
            });
          }
        }
      } catch {
        readFailed = true;
        issues.push({
          code: "local_read_failed",
          severity: "error",
          path: showId,
          message: "Could not list local Episode directories.",
          next_action: "Check local workspace directory permissions.",
        });
      }
    }

    if (readFailed) {
      shows[showId] = {
        present: true,
        baseline: showBaseline ? "available" : "none",
        changes: null,
      };
      continue;
    }

    const newFiles: string[] = [];
    const editedFiles: string[] = [];
    const missingFiles: string[] = [];
    let unchangedCount = 0;

    for (const [rel, hash] of diskHashes.entries()) {
      const prior = showBaseline?.files[rel];
      if (!prior) {
        newFiles.push(`${showId}/${rel}`);
      } else if (hash === (prior.local_sha256 ?? prior.sha256)) {
        unchangedCount++;
      } else {
        editedFiles.push(`${showId}/${rel}`);
      }
    }

    if (showBaseline) {
      for (const [rel, prior] of Object.entries(showBaseline.files)) {
        if (!prior.deleted && !diskHashes.has(rel)) {
          missingFiles.push(`${showId}/${rel}`);
        }
      }
    }

    newFiles.sort();
    editedFiles.sort();
    missingFiles.sort();

    shows[showId] = {
      present: true,
      baseline: showBaseline ? "available" : "none",
      changes: {
        new: newFiles,
        edited: editedFiles,
        missing: missingFiles,
        unchanged_count: unchangedCount,
      },
    };
  }

  return {
    baseline: state ? "available" : "unavailable",
    shows,
    issues,
  };
}

/** Enumerate active pending receipts in .podaerie/pending/ using bounded, validated reads. */
export async function inspectPendingOperations(
  root: string,
  onlyShow?: string,
): Promise<{ pending: PendingReceiptSummary[]; issues: StatusIssue[] }> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) {
    throw new UsageError("Invalid show ID");
  }

  const pendingDir = join(root, ".podaerie", "pending");
  const pending: PendingReceiptSummary[] = [];
  const issues: StatusIssue[] = [];

  let entries;
  try {
    entries = await readdir(pendingDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { pending, issues };
    issues.push({
      code: "pending_directory_unreadable",
      severity: "error",
      path: ".podaerie/pending",
      message: "Could not read pending operations directory.",
      next_action: "Check permissions on .podaerie/pending/.",
    });
    return { pending, issues };
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;

    const isOperationReceipt = uuidPattern.test(entry.name.slice(0, -5));
    const isCleanupReceipt =
      entry.name.startsWith("cleanup-") && uuidPattern.test(entry.name.slice("cleanup-".length, -5));
    const safePath = isOperationReceipt || isCleanupReceipt ? `.podaerie/pending/${entry.name}` : ".podaerie/pending";

    if (!entry.isFile()) {
      issues.push({
        code: "pending_receipt_unreadable",
        severity: "error",
        path: safePath,
        message: "Pending receipt entry is not a regular file; contents were omitted.",
        next_action: "Inspect .podaerie/pending/ manually and verify remote state before retrying or abandoning.",
      });
      continue;
    }

    if (!isOperationReceipt && !isCleanupReceipt) {
      issues.push({
        code: "pending_receipt_unreadable",
        severity: "error",
        path: ".podaerie/pending",
        message: "An unrecognized or malformed receipt file exists in .podaerie/pending/; contents were omitted.",
        next_action: "Inspect .podaerie/pending/ manually without replaying unknown files.",
      });
      continue;
    }

    const file = await readBoundedRegularFile(join(pendingDir, entry.name), MAX_RECEIPT_BYTES);
    if (file.status !== "ok") {
      issues.push({
        code: "pending_receipt_unreadable",
        severity: "error",
        path: safePath,
        message: "Pending operation receipt could not be read; contents were omitted.",
        next_action: "Check file permissions and inspect .podaerie/pending/ before retrying or abandoning.",
      });
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
      if (!isPlainObject(parsed)) throw new Error("invalid");

      if (isOperationReceipt) {
        const expectedId = entry.name.slice(0, -5);
        if (
          parsed.version !== 2 ||
          typeof parsed.show_id !== "string" ||
          !showIdPattern.test(parsed.show_id) ||
          typeof parsed.fingerprint !== "string"
        ) {
          throw new Error("invalid");
        }
        const rawOp = parsed.operation;
        if (!isPlainObject(rawOp) || rawOp.protocol_version !== MANAGEMENT_PROTOCOL) {
          throw new Error("incompatible");
        }
        const operation = mutationV4Schema.parse(rawOp);
        if (operation.operation_id !== expectedId) throw new Error("mismatch");
        if ((await operationFingerprint(parsed.show_id, operation)) !== parsed.fingerprint) {
          throw new Error("fingerprint");
        }
        const localHash = parsed.local_hash;
        if (localHash !== undefined && localHash !== null && (typeof localHash !== "string" || !hex64Pattern.test(localHash))) {
          throw new Error("local_hash");
        }
        if (!onlyShow || parsed.show_id === onlyShow) {
          pending.push({
            operation_id: expectedId,
            show_id: parsed.show_id,
            action: operation.action,
            next_action: `podaerie operation retry ${expectedId}`,
          });
        }
      } else {
        const expectedId = entry.name.slice("cleanup-".length, -5);
        if (parsed.version !== 1 || typeof parsed.show_id !== "string" || !showIdPattern.test(parsed.show_id)) {
          throw new Error("invalid");
        }
        const request = cleanupClaimSchema.parse(parsed.request);
        if (request.operation_id !== expectedId) throw new Error("mismatch");
        if (!onlyShow || parsed.show_id === onlyShow) {
          pending.push({
            operation_id: expectedId,
            show_id: parsed.show_id,
            action: "cleanup.claim",
            next_action: `podaerie cleanup --show ${parsed.show_id} --older-than ${request.older_than_days}`,
          });
        }
      }
    } catch {
      issues.push({
        code: "pending_receipt_unreadable",
        severity: "error",
        path: safePath,
        message: "Pending operation receipt could not be validated; contents were omitted.",
        next_action: "Inspect the receipt file manually or confirm remote state before retrying or abandoning.",
      });
    }
  }

  return { pending, issues };
}

/** Read-only check for an interrupted local ID-change recovery journal (.podaerie/reidentify.json). */
export async function inspectInterruptedReidentification(
  root: string,
  onlyShow?: string,
): Promise<{ recovery: LocalRecoveryStatus; issues: StatusIssue[] }> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) {
    throw new UsageError("Invalid show ID");
  }

  const journalFile = join(root, ".podaerie", "reidentify.json");
  const file = await readBoundedRegularFile(journalFile, MAX_REIDENTIFY_BYTES);
  if (file.status === "missing") {
    return {
      recovery: { required: false, readable: true, next_action: null },
      issues: [],
    };
  }
  if (file.status === "error") {
    return {
      recovery: {
        required: true,
        readable: false,
        next_action: "Inspect .podaerie/reidentify.json and run podaerie operation recover-local",
      },
      issues: [
        {
          code: "local_recovery_unreadable",
          severity: "error",
          path: ".podaerie/reidentify.json",
          message: "Interrupted ID-change recovery record could not be read; contents were omitted.",
          next_action: "Inspect .podaerie/reidentify.json before running podaerie operation recover-local.",
        },
      ],
    };
  }

  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes));
    if (!isPlainObject(parsed) || parsed.version !== 1) throw new Error("invalid");
    const kind = parsed.kind;
    const showId = parsed.showId;
    const oldId = parsed.oldId;
    const newId = parsed.newId;
    const files = parsed.files;
    if (
      typeof showId !== "string" ||
      !showIdPattern.test(showId) ||
      !Array.isArray(files) ||
      files.length === 0 ||
      typeof oldId !== "string" ||
      typeof newId !== "string" ||
      oldId === newId
    ) {
      throw new Error("invalid");
    }
    if (kind === "show") {
      if (!showIdPattern.test(oldId) || !showIdPattern.test(newId) || showId !== oldId) throw new Error("invalid");
    } else if (kind === "episode") {
      if (!episodeIdPattern.test(oldId) || !episodeIdPattern.test(newId)) throw new Error("invalid");
    } else {
      throw new Error("invalid");
    }

    const matchesFilter = !onlyShow || showId === onlyShow || (kind === "show" && newId === onlyShow);
    if (matchesFilter) {
      return {
        recovery: {
          required: true,
          readable: true,
          kind,
          show_id: showId,
          old_id: oldId,
          new_id: newId,
          next_action: "podaerie operation recover-local",
        },
        issues: [
          {
            code: "local_recovery_required",
            severity: "warning",
            path: ".podaerie/reidentify.json",
            message: `Interrupted local ${kind} ID change (${oldId} -> ${newId}) must be resolved before write commands.`,
            next_action: "podaerie operation recover-local",
          },
        ],
      };
    }

    return {
      recovery: {
        required: true,
        readable: true,
        next_action: "podaerie operation recover-local",
      },
      issues: [
        {
          code: "local_recovery_required",
          severity: "warning",
          path: ".podaerie/reidentify.json",
          message: "An interrupted local ID change exists in this workspace and must be resolved before write commands.",
          next_action: "podaerie operation recover-local",
        },
      ],
    };
  } catch {
    return {
      recovery: {
        required: true,
        readable: false,
        next_action: "Inspect .podaerie/reidentify.json and run podaerie operation recover-local",
      },
      issues: [
        {
          code: "local_recovery_unreadable",
          severity: "error",
          path: ".podaerie/reidentify.json",
          message: "Interrupted ID-change recovery record is invalid; contents were omitted.",
          next_action: "Inspect .podaerie/reidentify.json before running podaerie operation recover-local.",
        },
      ],
    };
  }
}

export async function inspectLocalWorkspace(root: string, onlyShow?: string): Promise<LocalWorkspaceInspection> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) {
    throw new UsageError("Invalid show ID");
  }
  const [showsResult, pendingResult, recoveryResult] = await Promise.all([
    inspectLocalShows(root, onlyShow),
    inspectPendingOperations(root, onlyShow),
    inspectInterruptedReidentification(root, onlyShow),
  ]);
  return {
    baseline: showsResult.baseline,
    shows: showsResult.shows,
    pending_operations: pendingResult.pending,
    local_recovery: recoveryResult.recovery,
    issues: [...showsResult.issues, ...pendingResult.issues, ...recoveryResult.issues],
  };
}
