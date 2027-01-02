import { constants } from "node:fs";
import { copyFile, link, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MANAGEMENT_PROTOCOL, mutationV4Schema, episodeIdPattern, newId, operationFingerprint, showIdPattern, showSchema, parseToml, type MutationV4 as Operation } from "@podaerie/domain";
import { episodeTemplate, showTemplate } from "./templates";
import { MAX_OPERATION_BYTES, operationBody, type RejectedOperationError } from "./api";
import { UsageError } from "./errors";

async function assertWorkspace(root: string): Promise<void> {
  try { await readFile(join(root, ".podaerie", "config.toml")); }
  catch { throw new Error("Workspace not initialized; run podaerie init first"); }
}

export async function initWorkspace(root: string): Promise<void> {
  const dir = join(root, ".podaerie");
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).some(name => name !== "import")) throw new Error("Workspace already exists");
  await writeFile(join(root, ".podaerie", "config.toml"), "# Nonsecret installation configuration\n", { flag: "wx" });
  await writeFile(join(root, ".podaerie", "state.json"), '{"version":1,"shows":{}}\n', { flag: "wx" });
}

export interface FileBaseline { sha256: string; local_sha256?: string; deleted: boolean }
export interface ShowBaseline { revision: number; files: Record<string, FileBaseline> }
export interface WorkspaceState { version: 1; shows: Record<string, ShowBaseline> }

export const MISSING_BASELINE_MESSAGE = "Local baseline (.podaerie/state.json) is missing; run podaerie pull first.";
export const MISSING_PUSH_BASELINE_MESSAGE = "Local baseline (.podaerie/state.json) is missing; run podaerie pull before pushing.";

export function parseWorkspaceState(value: unknown): WorkspaceState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace state");
  const state = value as Record<string, unknown>;
  if (state.version !== 1 || !state.shows || typeof state.shows !== "object" || Array.isArray(state.shows)) throw new Error("Invalid workspace state");
  for (const [id, value] of Object.entries(state.shows)) {
    if (!showIdPattern.test(id) || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace show state");
    const show = value as Record<string, unknown>;
    if (!Number.isSafeInteger(show.revision) || (show.revision as number) < 0 || !show.files || typeof show.files !== "object" || Array.isArray(show.files)) throw new Error("Invalid workspace show state");
    for (const [path, item] of Object.entries(show.files)) {
      if (!(path === "show.toml" || /^e-[0-9abcdefghjkmnpqrstvwxyz]{8}\/episode\.toml$/.test(path)) || !item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid workspace file state");
      const file = item as Record<string, unknown>;
      if (file.local_sha256 !== undefined && (typeof file.local_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.local_sha256))) throw new Error("Invalid local baseline");
      if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256) || typeof file.deleted !== "boolean" || file.ref !== undefined) throw new Error("Invalid workspace file state");
    }
  }
  return state as unknown as WorkspaceState;
}

export async function readWorkspaceState(
  root: string,
  options: { allowMissing?: boolean; missingMessage?: string } = {},
): Promise<WorkspaceState> {
  const statePath = join(root, ".podaerie", "state.json");
  let rawText: string;
  try {
    rawText = await readFile(statePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      if (options.allowMissing) {
        await assertWorkspace(root);
        return { version: 1, shows: {} };
      }
      throw new Error(options.missingMessage ?? MISSING_BASELINE_MESSAGE);
    }
    throw error;
  }
  return parseWorkspaceState(JSON.parse(rawText));
}

export async function ensureEmptyStateFile(root: string): Promise<void> {
  await assertWorkspace(root);
  const statePath = join(root, ".podaerie", "state.json");
  try {
    await writeFile(statePath, '{"version":1,"shows":{}}\n', { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      await readWorkspaceState(root, { allowMissing: false });
      return;
    }
    throw error;
  }
}

/** IDs remain reserved even if their local directories were removed. */
export async function reservedDraftIds(root: string, showId?: string): Promise<Set<string>> {
  const state = await readWorkspaceState(root);
  const ids = new Set<string>();
  for (const [id, value] of Object.entries(state.shows)) {
    if (!showId) ids.add(id);
    else if (id === showId) for (const key of Object.keys(value.files)) {
      const match = /^(e-[0-9abcdefghjkmnpqrstvwxyz]{8})\/episode\.toml$/.exec(key);
      if (match) ids.add(match[1]!);
    }
  }
  let files: string[];
  try { files = await readdir(join(root, ".podaerie", "pending")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; files = []; }
  for (const filename of files) {
    const id = filename.endsWith(".json") ? filename.slice(0, -5) : "";
    if (!uuidPattern.test(id)) continue;
    const receipt = await readReceipt(root, id);
    if (!showId) ids.add(receipt.show_id);
    else if (receipt.show_id === showId && receipt.operation.action === "metadata.batch") {
      for (const episode of receipt.operation.payload.episodes) if (episode.mode === "create") ids.add(episode.episode_id);
    }
  }
  return ids;
}

export async function resolveWorkspaceShows(root: string): Promise<string[]> {
  const shows = new Set<string>();
  try {
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !showIdPattern.test(entry.name)) continue;
      try {
        await readFile(join(root, entry.name, "show.toml"));
        shows.add(entry.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    const raw: unknown = JSON.parse(await readFile(join(root, ".podaerie", "state.json"), "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const state = raw as { version?: unknown; shows?: Record<string, { files?: Record<string, { deleted?: unknown }> }> };
      if (state.version === 1 && state.shows && typeof state.shows === "object") {
        for (const [id, entry] of Object.entries(state.shows)) {
          if (showIdPattern.test(id) && entry?.files?.["show.toml"]?.deleted !== true) shows.add(id);
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return [...shows].sort();
}

export async function resolveShowId(root: string, explicitShow?: string): Promise<string> {
  if (explicitShow !== undefined) {
    if (!showIdPattern.test(explicitShow)) throw new UsageError("Invalid show ID");
    return explicitShow;
  }
  const shows = await resolveWorkspaceShows(root);
  if (shows.length === 1) return shows[0]!;
  if (shows.length === 0) {
    throw new UsageError("No Show found in workspace; specify <show> or run podaerie show new / podaerie show create / podaerie pull");
  }
  throw new UsageError(`Multiple Shows found in workspace (${shows.join(", ")}); specify <show>`);
}

export async function newShow(root: string, generate: () => string = () => newId("show")): Promise<string> {
  await assertWorkspace(root);
  const reserved = await reservedDraftIds(root);
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = generate();
    if (!showIdPattern.test(id)) throw new Error("Invalid generated show ID");
    if (reserved.has(id)) continue;
    const dir = join(root, id);
    try { await mkdir(dir); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
    await writeFile(join(dir, "show.toml"), showTemplate(id), { flag: "wx" });
    return id;
  }
  throw new Error("Could not allocate an unused show ID");
}

export async function newEpisode(root: string, showId: string, generate: () => string = () => newId("episode")): Promise<string> {
  if (!showIdPattern.test(showId)) throw new UsageError("Invalid show ID");
  await assertWorkspace(root);
  const show = showSchema.parse(parseToml(await readFile(join(root, showId, "show.toml"), "utf8")));
  if (show.id !== showId) throw new Error("Show ID does not match the workspace path");
  const reserved = await reservedDraftIds(root, showId);
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = generate();
    if (!episodeIdPattern.test(id)) throw new Error("Invalid generated episode ID");
    if (reserved.has(id)) continue;
    const dir = join(root, showId, id);
    try { await mkdir(dir); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
    await writeFile(join(dir, "episode.toml"), episodeTemplate(showId, id), { flag: "wx" });
    return id;
  }
  throw new Error("Could not allocate an unused episode ID");
}

export type PullDecision = "keep" | "install" | "backup-and-install" | "tombstone";

/** Compare a previously fetched baseline, local bytes and the new remote bytes. */
export function decidePull(baseline: string | null, local: string | null, remote: string | null, localBaseline = baseline): PullDecision {
  if (remote === null) return "tombstone";
  if (local === null) return "install";
  if (local === remote || remote === baseline) return "keep";
  if (localBaseline !== null && local === localBaseline) return "install";
  return "backup-and-install";
}

/** Install one already-staged remote file, preserving a divergent local file first. */
export async function installPulledFile(path: string, contents: Uint8Array, backup: boolean): Promise<string | null> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  let backupPath: string | null = null;
  try {
    await writeFile(temporary, contents, { flag: "wx" });
    if (backup) {
      for (let n = 0; n < 1000; n++) {
        const candidate = `${path}.bak${n === 0 ? "" : `.${n}`}`;
        try { await copyFile(path, candidate, constants.COPYFILE_EXCL); backupPath = candidate; break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
      }
      if (!backupPath) throw new Error("Could not create a unique backup");
    }
    await rename(temporary, path);
    return backupPath;
  } finally {
    await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
  }
}

export interface PendingOperation { version: 2; show_id: string; operation: Operation; fingerprint: string; local_hash?: string | null }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Allow space for the receipt version, Show ID, fingerprint and optional local hash.
const MAX_RECEIPT_BYTES = MAX_OPERATION_BYTES + 1024;

/** Persist the exact finalized operation before sending it to the management API. */
export async function savePendingOperation(root: string, showId: string, raw: Operation, local_hash?: string | null) {
  if (!showIdPattern.test(showId)) throw new Error("Invalid show ID");
  await assertWorkspace(root);
  const operation = mutationV4Schema.parse(raw);
  operationBody(operation);
  const common = { ...(local_hash !== undefined ? { local_hash } : {}), show_id: showId, fingerprint: await operationFingerprint(showId, operation) };
  const receipt: PendingOperation = {...common,version:2,operation};
  const serialized = `${JSON.stringify(receipt)}\n`;
  if (Buffer.byteLength(serialized) > MAX_RECEIPT_BYTES) throw new UsageError("Pending operation is too large");
  const directory = join(root, ".podaerie", "pending");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${operation.operation_id}.json`);
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, serialized, { flag: "wx", mode: 0o600 });
    try { await link(temp, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const old = await readReceipt(root, operation.operation_id);
      if (old.show_id !== showId || old.fingerprint !== receipt.fingerprint) throw new Error("Pending operation ID already exists with different intent");
    }
  } finally { await unlink(temp).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
  return receipt;
}

export async function readPendingOperation(root:string,operationId:string,version=2) {
  if (version!==2) throw new Error("Incompatible pending operation");
  return readReceipt(root,operationId);
}

async function readReceipt(root: string, operationId: string): Promise<PendingOperation> {
  if (!uuidPattern.test(operationId)) throw new UsageError("Invalid operation ID");
  const bytes = await readFile(join(root, ".podaerie", "pending", `${operationId}.json`));
  if (bytes.length > MAX_RECEIPT_BYTES) throw new Error("Pending operation is too large");
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid pending operation");
  const record = value as Record<string, unknown>;
  if ((record.version !== 1 && record.version !== 2) || typeof record.show_id !== "string" || !showIdPattern.test(record.show_id) || typeof record.fingerprint !== "string") throw new Error("Invalid pending operation");
  if (record.version !== 2 || (record.operation as { protocol_version?: unknown } | null)?.protocol_version !== MANAGEMENT_PROTOCOL) throw new Error("Incompatible pending operation. Use the matching CLI before retrying.");
  const operation = mutationV4Schema.parse(record.operation);
  if (operation.operation_id !== operationId || await operationFingerprint(record.show_id, operation) !== record.fingerprint) throw new Error("Pending operation identity or fingerprint mismatch");
  const local = record.local_hash;
  if (local !== undefined && local !== null && (typeof local !== "string" || !/^[0-9a-f]{64}$/.test(local))) throw new Error("Invalid local observation");
  const common = { show_id: record.show_id, fingerprint: record.fingerprint, ...(local !== undefined ? { local_hash: local } : {}) };
  return { ...common, version: 2, operation };
}

/** A new push must not disguise an earlier, possibly accepted, uncertain request. */
export async function assertNoPendingOperations(root: string, showIds: readonly string[]): Promise<void> {
  if (!showIds.length) return;
  let files: string[];
  try { files = await readdir(join(root, ".podaerie", "pending")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  for (const name of files.sort()) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!uuidPattern.test(id)) continue; // Other receipt types have their own prefix.
    const receipt = await readReceipt(root, id);
    if (showIds.includes(receipt.show_id)) throw new Error(`Show ${receipt.show_id} has an unresolved operation; run podaerie operation retry ${id} before pushing`);
  }
}

export async function removePendingOperation(root: string, operationId: string): Promise<void> {
  await readReceipt(root, operationId);
  await unlink(join(root, ".podaerie", "pending", `${operationId}.json`));
}

/** Explicitly stop retrying without destroying the only copy of the request. */
export async function abandonPendingOperation(root: string, operationId: string): Promise<PendingOperation> {
  const receipt = await readPendingOperation(root, operationId);
  const source = join(root, ".podaerie", "pending", `${operationId}.json`);
  const directory = join(root, ".podaerie", "abandoned"), target = join(directory, `${operationId}.json`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { await link(source, target); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await readFile(source)).equals(await readFile(target))) throw new Error("An abandoned receipt with different contents already exists");
  }
  await unlink(source);
  return receipt;
}

/** Keep the known server rejection when removing its local receipt fails. */
export class RejectedReceiptCleanupError extends Error {
  constructor(readonly rejection: RejectedOperationError, cause: unknown) {
    super(`Operation was rejected (${rejection.code}: ${rejection.message}); could not remove its local receipt: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

export async function removeRejectedReceipt(root: string, operationId: string, rejection: RejectedOperationError): Promise<void> {
  try { await removePendingOperation(root, operationId); }
  catch (error) { throw new RejectedReceiptCleanupError(rejection, error); }
}
