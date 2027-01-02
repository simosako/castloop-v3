import { UsageError } from "./errors";
import { MANAGEMENT_PROTOCOL, episodeInfoSchema, showInfoSchema, canonicalJson, cleanupClaimSchema, cleanupCompleteSchema, episodeIdPattern, objectRefSchema, mutationV4Schema, metadataResultV4Schema, snapshotV4Schema, checkV4Schema, capabilitiesV4Schema, recoverRequestSchema, showIdPattern, type CleanupClaim, type CleanupComplete, type ObjectRef, type MutationV4 as Operation, type RecoverRequest } from "@podaerie/domain";

type SnapshotPage = ReturnType<typeof snapshotV4Schema.parse>;
type Result = ReturnType<typeof metadataResultV4Schema.parse>;
export type OperationResponse = Result & { acceptance: "accepted" | "already_accepted" };
export class UncertainOperationError extends Error {}
export class ManagementNotFoundError extends Error {}
export class RejectedOperationError extends Error { constructor(message: string, readonly status: number, readonly code: string, readonly path = "", readonly operationMatched = false) { super(message); } }
export interface CheckResult {
  protocol_version: typeof MANAGEMENT_PROTOCOL; show_id: string; revision: number;
  issues: { code: string; path: string; message: string; severity: "error" | "warning" }[];
  outcomes: { target: string; state: "pending" | "applied" | "blocked" | "failed"; notification?: "unconfigured" | "pending" | "accepted" | "failed" | null; error?: { code: string; message: string } | null }[];
  cleanup_claims: { object_key: string; claim_operation_id: string | null }[];
  delivery_base: string; previous_delivery_base?: string | null; pending_delivery_base?: string | null; delivery_paths: string[];
}
export interface RecoveryResponse { protocol_version: typeof MANAGEMENT_PROTOCOL; operation_id: string; observed_revision: number; issues: { code: string; path: string; message: string; severity: "error" | "warning" }[]; delivery: "applied" | "scheduled" | "pending" | "blocked" | "failed" }
export interface InventoryRecord { ref: ObjectRef; state: "present" | "delete_claimed" | "deleted" | "missing"; claim_operation_id: string | null; stored_at: number; kind: string; episode_id: string | null }

async function boundedJson(response: Response, limit = 1024 * 1024): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing management response body");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) { await reader.cancel(); throw new Error("Management response exceeds its size limit"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error(`Invalid management response (HTTP ${response.status})`); }
}

/** Check every page and its position before exposing any files to the installer. */
export async function collectSnapshot(showId: string, getPage: (cursor?: string) => Promise<unknown>) {
  const entries: SnapshotPage["entries"] = [];
  const seen = new Set<string>();
  let cursor: string | undefined, revision: number | undefined;
  let last = "";
  do {
    const page = snapshotV4Schema.parse(await getPage(cursor));
    if (page.show_id !== showId || !page.entries.length) throw new Error("Invalid snapshot page");
    if (revision !== undefined && revision !== page.revision) throw new Error("Show changed during pull; run pull again");
    revision = page.revision;
    for (const entry of page.entries) {
      if (!entries.length ? entry.episode_id !== null : !entry.episode_id || entry.episode_id <= last)
        throw new Error("Snapshot pages contain duplicate or unordered entries");
      last = entry.episode_id ?? "";
      entries.push(entry);
    }
    cursor = page.next_cursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error("Snapshot pagination did not advance");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return {show_id:showId,revision,entries};
}

/** Fetch an authenticated, bounded metadata page from the management Worker. */
export async function fetchSnapshotPage(origin: string, token: string, showId: string, cursor?: string, transport: (url: URL, options: RequestInit) => Promise<Response> = (url, options) => fetch(url, options)): Promise<unknown> {
  const base = new URL(origin);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))) throw new Error("Management URL must be HTTPS or local HTTP");
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/") throw new Error("Management URL must be an origin");
  if (!showIdPattern.test(showId) || !token) throw new Error("Invalid show ID or missing management token");
  const url = new URL(`/v1/shows/${showId}/snapshot`, base);
  if (cursor !== undefined) url.searchParams.set("cursor", cursor);
  const response = await transport(url, { headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}` }, redirect: "error" });
  const body = await boundedJson(response);
  if (!response.ok) {
    const issues = (body as { issues?: { code?: string; message?: string }[] }).issues;
    const firstIssue = Array.isArray(issues) ? issues[0] : undefined;
    if (response.status === 404 && firstIssue?.code === "not_found") throw new ManagementNotFoundError("Show not found");
    throw new Error(firstIssue?.code === "snapshot_revision_changed" ? "Show changed during pull; run pull again" : `Management request failed (HTTP ${response.status}): ${firstIssue?.message ?? "unknown error"}`);
  }
  return body;
}

export async function fetchCheck(origin: string, token: string, showId: string, transport: (url: URL, options: RequestInit) => Promise<Response> = (url, options) => fetch(url, options)): Promise<CheckResult> {
  const base = new URL(origin);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))) || !showIdPattern.test(showId) || !token) throw new Error("Invalid management origin, show ID or token");
  const url = new URL(`/v1/shows/${showId}/check`, base);
  const seen = new Set<string>();
  let result: CheckResult | undefined;
  for (;;) {
    const response = await transport(url, {headers:{Authorization:`Bearer ${token}`, "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL)}, redirect:"error"});
    const raw = await boundedJson(response);
    if (!response.ok) throw new Error(response.status===409 ? "Show changed. Run check again." : "Check request failed (HTTP "+response.status+")");
    const page = checkV4Schema.parse(raw);
    if (page.show_id!==showId || !page.delivery_base || !page.delivery_paths || !page.outcomes || !page.cleanup_claims ||
        !page.delivery_paths.every(p=>p.startsWith("/"+showId+"/"))) throw new Error("Invalid check page");
    result ??= {protocol_version:MANAGEMENT_PROTOCOL,show_id:showId,revision:page.revision,delivery_base:page.delivery_base,
      previous_delivery_base:page.previous_delivery_base,pending_delivery_base:page.pending_delivery_base,
      delivery_paths:[],outcomes:[],cleanup_claims:[],issues:[]};
    if (page.revision!==result.revision || page.delivery_base!==result.delivery_base) throw new Error("Show changed. Run check again.");
    result.issues.push(...page.issues);
    if (page.incomplete && !page.issues.some(i=>i.code==="check_incomplete" && i.severity==="error"))
      result.issues.push({code:"check_incomplete",message:"Verification incomplete. Retry check.",path:showId,severity:"error"});
    result.outcomes.push(...page.outcomes);
    result.delivery_paths.push(...page.delivery_paths);
    result.cleanup_claims.push(...page.cleanup_claims);
    if (!page.next_cursor) return result;
    if (seen.has(page.next_cursor)) throw new Error("Check pagination did not advance");
    seen.add(page.next_cursor);
    url.searchParams.set("cursor",page.next_cursor);
  }
}

function inventoryUrl(origin: string, token: string, showId: string): URL {
  const base = new URL(origin);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))) || !showIdPattern.test(showId) || !token) throw new Error("Invalid management origin, show ID or token");
  return new URL(`/v1/shows/${showId}/inventory`, base);
}

export async function fetchShows(origin: string, token: string): Promise<{ shows: { show_id: string; revision: number; deleted: boolean; restore_hold?: boolean; sha256?: string }[]; issues: { path: string; message: string }[] }> {
  await requireGuards(origin,token);
  const url = inventoryUrl(origin, token, "s-00000000");
  url.pathname = "/v1/shows";
  const shows: { show_id: string; revision: number; deleted: boolean; restore_hold?: boolean; sha256?: string }[] = [], issues: { path: string; message: string }[] = [];
  const seen = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (cursor) url.searchParams.set("cursor", cursor); else url.searchParams.delete("cursor");
    const response = await fetch(url, { headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}` }, redirect: "error" });
    const raw = await boundedJson(response) as Record<string, unknown>;
    if (!response.ok || !raw || raw.protocol_version !== MANAGEMENT_PROTOCOL || !Array.isArray(raw.shows) || !Array.isArray(raw.issues) || typeof raw.incomplete !== "boolean" || !(raw.next_cursor === null || typeof raw.next_cursor === "string") || raw.incomplete !== (raw.issues.length > 0)) throw new Error(`Invalid show listing response (HTTP ${response.status})`);
    for (const item of raw.shows) {
      if (!item || typeof item !== "object" || typeof item.show_id !== "string" || !showIdPattern.test(item.show_id) || seen.has(item.show_id) || !Number.isSafeInteger(item.revision) || item.revision < 1 || typeof item.deleted !== "boolean") throw new Error("Invalid show listing entry");
      if ((item.restore_hold !== undefined && typeof item.restore_hold !== "boolean") ||
          (item.sha256 !== undefined && (typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)))) throw new Error("Invalid Show metadata");
      seen.add(item.show_id); shows.push(item);
    }
    for (const item of raw.issues) {
      if (!item || typeof item !== "object" || typeof item.path !== "string" || typeof item.message !== "string" || item.severity !== "error") throw new Error("Invalid show listing issue");
      issues.push({ path: item.path, message: item.message });
    }
    const next = raw.next_cursor as string | null;
    if (next !== null && (!next || cursors.has(next))) throw new Error("Show listing cursor did not advance");
    if (next) cursors.add(next);
    cursor = next ?? undefined;
  } while (cursor);
  return { shows, issues };
}

export async function discoverShows(origin:string,token:string) {
  const {shows,issues} = await fetchShows(origin,token);
  if (issues.length) throw new Error("Show discovery incomplete: "+issues.map(i=>i.path+" "+i.message).join("; "));
  return shows.map(s=>s.show_id);
}

export async function registerInventory(origin: string, token: string, showId: string, objects: ObjectRef[]): Promise<{ registered: ObjectRef[]; skipped: { key: string; issues: string[] }[] }> {
  if (!objects.length || objects.length > 100) throw new Error("Invalid inventory batch size");
  const url = inventoryUrl(origin, token, showId);
  const response = await fetch(url, { method: "POST", headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ protocol_version: MANAGEMENT_PROTOCOL, objects }), redirect: "error" });
  const raw = await boundedJson(response) as Record<string, unknown>;
  if (!response.ok || !raw || raw.protocol_version !== MANAGEMENT_PROTOCOL || raw.show_id !== showId || !Array.isArray(raw.registered) || !Array.isArray(raw.skipped)) throw new Error(`Inventory registration failed (HTTP ${response.status})`);
  const expected = new Map(objects.map(ref => [ref.key, canonicalJson(ref)]));
  const seen = new Set<string>();
  for (const ref of raw.registered) {
    const parsed = objectRefSchema.safeParse(ref);
    if (!parsed.success || seen.has(parsed.data.key) || expected.get(parsed.data.key) !== canonicalJson(parsed.data)) throw new Error("Invalid inventory registration response");
    seen.add(parsed.data.key);
  }
  for (const item of raw.skipped) {
    if (!item || typeof item !== "object" || typeof item.key !== "string" || !expected.has(item.key) || seen.has(item.key) || !Array.isArray(item.issues) || !item.issues.every((issue: unknown) => typeof issue === "string")) throw new Error("Invalid inventory registration response");
    seen.add(item.key);
  }
  if (seen.size !== expected.size) throw new Error("Incomplete inventory registration response");
  return raw as unknown as { registered: ObjectRef[]; skipped: { key: string; issues: string[] }[] };
}

export async function fetchInventory(origin: string, token: string, showId: string): Promise<InventoryRecord[]> {
  const records: InventoryRecord[] = [], keys = new Set<string>(), cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const url = inventoryUrl(origin, token, showId);
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, { headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}` }, redirect: "error" });
    const raw = await boundedJson(response) as Record<string, unknown>;
    if (!response.ok || !raw || raw.protocol_version !== MANAGEMENT_PROTOCOL || raw.show_id !== showId || !Array.isArray(raw.records) || raw.records.length > 100 || !(raw.next_cursor === null || typeof raw.next_cursor === "string")) throw new Error(`Invalid inventory page (HTTP ${response.status})`);
    for (const item of raw.records) {
      if (!item || typeof item !== "object" || !objectRefSchema.safeParse(item.ref).success || !item.ref.key.startsWith(`${showId}/`) || keys.has(item.ref.key) ||
        !["present", "delete_claimed", "deleted", "missing"].includes(item.state) || !(item.claim_operation_id === null || typeof item.claim_operation_id === "string") ||
        !Number.isSafeInteger(item.stored_at) || item.stored_at < 0 || typeof item.kind !== "string" || !(item.episode_id === null || typeof item.episode_id === "string")) throw new Error("Invalid inventory record");
      keys.add(item.ref.key); records.push(item as InventoryRecord);
    }
    const next = raw.next_cursor as string | null;
    if (next !== null && (!next || cursors.has(next))) throw new Error("Inventory cursor did not advance");
    if (next) cursors.add(next);
    cursor = next ?? undefined;
  } while (cursor);
  return records;
}

export async function submitCleanupClaim(origin: string, token: string, showId: string, input: CleanupClaim): Promise<{ claimed: ObjectRef[]; skipped: { key: string; issues: string[] }[] }> {
  const request = cleanupClaimSchema.parse(input);
  const url = inventoryUrl(origin, token, showId); url.pathname = `/v1/shows/${showId}/cleanup/claim`;
  const response = await fetch(url, { method: "POST", headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(request), redirect: "error" });
  const raw = await boundedJson(response) as Record<string, unknown>;
  if (!response.ok || !raw || raw.protocol_version !== MANAGEMENT_PROTOCOL || raw.show_id !== showId || raw.operation_id !== request.operation_id || !Number.isSafeInteger(raw.cutoff_at) || !Array.isArray(raw.claimed) || !Array.isArray(raw.skipped)) throw new Error("Cleanup claim outcome is uncertain; inspect inventory before retrying");
  const expected = new Map(request.candidates.map(ref => [ref.key, canonicalJson(ref)])), seen = new Set<string>();
  for (const ref of raw.claimed) {
    const parsed = objectRefSchema.safeParse(ref);
    if (!parsed.success || seen.has(parsed.data.key) || expected.get(parsed.data.key) !== canonicalJson(parsed.data)) throw new Error("Invalid cleanup claim response");
    seen.add(parsed.data.key);
  }
  for (const item of raw.skipped) {
    if (!item || typeof item !== "object" || typeof item.key !== "string" || !expected.has(item.key) || seen.has(item.key) || !Array.isArray(item.issues) || !item.issues.every((s: unknown) => typeof s === "string")) throw new Error("Invalid cleanup claim response");
    seen.add(item.key);
  }
  if (seen.size !== expected.size) throw new Error("Incomplete cleanup claim response");
  return raw as unknown as { claimed: ObjectRef[]; skipped: { key: string; issues: string[] }[] };
}

export async function submitCleanupComplete(origin: string, token: string, showId: string, input: CleanupComplete): Promise<{ deleted: string[]; unresolved: { key: string; issues: string[] }[] }> {
  const request = cleanupCompleteSchema.parse(input);
  const url = inventoryUrl(origin, token, showId); url.pathname = `/v1/shows/${showId}/cleanup/complete`;
  const response = await fetch(url, { method: "POST", headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(request), redirect: "error" });
  const raw = await boundedJson(response) as Record<string, unknown>;
  if (!response.ok || !raw || raw.protocol_version !== MANAGEMENT_PROTOCOL || raw.show_id !== showId || raw.operation_id !== request.operation_id || !Array.isArray(raw.deleted) || !Array.isArray(raw.unresolved)) throw new Error("Cleanup completion outcome is uncertain; inspect inventory before retrying");
  const expected = new Set(request.keys), seen = new Set<string>();
  for (const key of raw.deleted) { if (typeof key !== "string" || !expected.has(key) || seen.has(key)) throw new Error("Invalid cleanup completion response"); seen.add(key); }
  for (const item of raw.unresolved) {
    if (!item || typeof item !== "object" || typeof item.key !== "string" || !expected.has(item.key) || seen.has(item.key) || !Array.isArray(item.issues) || !item.issues.every((s: unknown) => typeof s === "string")) throw new Error("Invalid cleanup completion response");
    seen.add(item.key);
  }
  if (seen.size !== expected.size) throw new Error("Incomplete cleanup completion response");
  return raw as unknown as { deleted: string[]; unresolved: { key: string; issues: string[] }[] };
}

export async function submitRecovery(origin: string, token: string, showId: string, input: RecoverRequest, transport: (url: URL, options: RequestInit) => Promise<Response> = (url, options) => fetch(url, options)): Promise<RecoveryResponse> {
  const request = recoverRequestSchema.parse(input);
  const base = new URL(origin);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))) || !showIdPattern.test(showId) || !token) throw new Error("Invalid management origin, show ID or token");
  const response = await transport(new URL(`/v1/shows/${showId}/recover`, base), { method: "POST", redirect: "error", headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(request) });
  const raw = await boundedJson(response);
  if (!response.ok) {
    const issue = (raw as { issues?: { code?: string; message?: string }[] })?.issues?.[0];
    throw new RejectedOperationError(`Recovery failed (HTTP ${response.status}): ${issue?.message ?? "unknown error"}`, response.status, issue?.code ?? "unknown");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Malformed recovery response");
  const value = raw as Record<string, unknown>;
  if (value.protocol_version !== MANAGEMENT_PROTOCOL || value.operation_id !== request.operation_id || value.observed_revision !== request.expected_revision ||
    !["applied", "scheduled", "pending", "blocked", "failed"].includes(String(value.delivery)) || !Array.isArray(value.issues) ||
    !value.issues.every((item: unknown) => item && typeof item === "object" && typeof (item as Record<string, unknown>).code === "string" && typeof (item as Record<string, unknown>).path === "string" && typeof (item as Record<string, unknown>).message === "string" && ["error", "warning"].includes(String((item as Record<string, unknown>).severity)))) throw new Error("Malformed recovery response");
  return value as unknown as RecoveryResponse;
}

export const MAX_OPERATION_BYTES = 1024 * 1024;

export function operationBody(operation: Operation): string {
  const body = JSON.stringify(operation);
  if (Buffer.byteLength(body) > MAX_OPERATION_BYTES) {
    throw new UsageError(operation.action === "metadata.batch"
      ? "Metadata request exceeds 1 MiB. Reduce the number of changed files for this Show and push again."
      : "Operation exceeds 1 MiB");
  }
  return body;
}

export type SubmissionResult = OperationResponse | (Result & {acceptance:"unchanged"; revision:number});
type Transport = (url: URL, options: RequestInit) => Promise<Response>;

export function submitOperation(origin: string, token: string, showId: string, input: Exclude<Operation, { action: "metadata.batch" }>, transport?: Transport, retry?: boolean): Promise<OperationResponse>;
export function submitOperation(origin: string, token: string, showId: string, input: Operation, transport?: Transport, retry?: boolean): Promise<SubmissionResult>;
/** Do not treat a connection failure or an invalid response as a rejected mutation. */
export async function submitOperation(origin: string, token: string, showId: string, input: Operation, transport: Transport = (url, options) => fetch(url, options), retry = false): Promise<SubmissionResult> {
  const operation = mutationV4Schema.parse(input);
  if (!showIdPattern.test(showId) || !token) throw new Error("Invalid show ID or missing management token");
  const base = new URL(origin);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)))) throw new Error("Management URL must be an HTTPS origin or local HTTP origin");
  const body = operationBody(operation);
  let response: Response;
  let payload: unknown;
  try {
    response = await transport(new URL(`/v1/shows/${showId}/operations${retry ? "?retry=1" : ""}`, base), { method:"POST", redirect:"error", headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: `Bearer ${token}`, "Content-Type":"application/json" }, body });
    payload = await boundedJson(response);
  } catch { throw new UncertainOperationError("Operation outcome is uncertain; retry the saved operation"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new UncertainOperationError("Operation outcome is uncertain; retry the saved operation");
  const result = payload as Record<string, unknown>;
  if (result.protocol_version === MANAGEMENT_PROTOCOL && result.acceptance === "rejected" && (result.operation_id === operation.operation_id || result.operation_id === null) && Array.isArray(result.issues) && result.issues.length) {
    const issue = result.issues[0] as { code?: unknown; message?: unknown; path?: unknown };
    if (typeof issue?.code === "string" && typeof issue.message === "string") throw new RejectedOperationError(issue.message, response.status, issue.code, typeof issue.path === "string" ? issue.path : "", result.operation_id === operation.operation_id);
  }
  if (response.status === 409 && result.acceptance === "uncertain") throw new UncertainOperationError("Receipt displaced. Inspect the remote state and pull before editing.");
  const parsed = metadataResultV4Schema.safeParse(result);
  const uncertain = () => new UncertainOperationError("Operation outcome is uncertain; retry the saved operation");
  if (!response.ok || !parsed.success || parsed.data.operation_id!==operation.operation_id) throw uncertain();
  const data = parsed.data;
  if (operation.action === "metadata.batch") {
    const ids = [...(operation.payload.show ? [null] : []), ...operation.payload.episodes.map(e=>e.episode_id)];
    if (ids.length!==data.targets.length || ids.some((id,i)=>id!==data.targets[i]!.episode_id)) throw uncertain();
    if (data.acceptance==="unchanged") {
      if (data.accepted_revision < operation.expected_revision || (retry && data.accepted_revision!==operation.expected_revision)) throw uncertain();
      return {...data,acceptance:"unchanged",revision:data.accepted_revision};
    }
    if (data.accepted_revision<=operation.expected_revision) throw uncertain();
  } else if (data.acceptance==="unchanged" || data.accepted_revision!==operation.expected_revision+1) throw uncertain();
  return {...data,acceptance:data.acceptance};
}

export async function managementRequest(origin: string, token: string, show: string, resource: string, body?: unknown) {
  const url = inventoryUrl(origin, token, show);
  const [path, query] = resource.split("?");
  url.pathname = path === "capabilities" ? "/v1/capabilities" : `/v1/shows/${show}/${path}`;
  url.search = query ?? "";
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", redirect: "error",
    headers: { "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL), Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (path === "capabilities" && response.status === 404) throw unsupportedWorker();
  const result = await boundedJson(response).catch(error=>{
    if(path==="capabilities" && response.ok) throw unsupportedWorker();
    throw error;
  });
  if (!response.ok) {
    const issue = (result as { issues?: { code: string; message: string }[] })?.issues?.[0];
    throw new RejectedOperationError(issue?.message ?? "Management request failed", response.status, issue?.code ?? "request_failed");
  }
  return result;
}

function unsupportedWorker() {
  return new RejectedOperationError("Use matching PodAerie CLI and management Worker versions (protocol 4).", 501, "unsupported_worker");
}

export async function requireGuards(origin: string, token: string, show = "s-00000000") {
  const result = await managementRequest(origin, token, show, "capabilities");
  if (!capabilitiesV4Schema.safeParse(result).success) throw unsupportedWorker();
}

export type ManagementCapabilitiesProbeResult =
  | { status: "ok"; protocol_version: typeof MANAGEMENT_PROTOCOL; worker_version: string | null }
  | { status: "auth_failed"; http_status: 401 }
  | { status: "forbidden"; http_status: 403 }
  | { status: "redirect"; http_status: number | null }
  | { status: "capabilities_missing"; http_status: 404 }
  | { status: "protocol_mismatch"; observed_protocol: number; expected_protocol: typeof MANAGEMENT_PROTOCOL }
  | { status: "malformed_response"; http_status: 200 }
  | { status: "server_error"; http_status: number }
  | { status: "request_failed"; http_status: number }
  | { status: "timeout" }
  | { status: "unreachable" };

export interface ManagementProbeOptions {
  timeoutMs?: number;
  transport?: (url: URL, options: RequestInit) => Promise<Response>;
}

const DEFAULT_DIAGNOSTIC_TIMEOUT_MS = 10_000;
const MAX_CAPABILITIES_BYTES = 64 * 1024;
const WORKER_VERSION_HEADER = "PodAerie-Worker-Version";
const SAFE_WORKER_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

export function sanitizeWorkerVersion(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_WORKER_VERSION.test(trimmed)) return null;
  return trimmed;
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as { cause?: unknown }).cause;
  const text = `${error.message} ${cause instanceof Error ? cause.message : ""}`;
  return /redirect/i.test(text);
}

/** Bounded read-only management capabilities probe that preserves HTTP status before parsing. */
export async function probeManagementCapabilities(
  origin: string,
  token: string,
  options: ManagementProbeOptions = {},
): Promise<ManagementCapabilitiesProbeResult> {
  const base = new URL(origin);
  if (
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)))
  ) {
    throw new Error("Management URL must be an HTTPS origin or local HTTP origin");
  }
  if (!token || /[\r\n\0]/.test(token)) {
    throw new Error("Invalid management token");
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_DIAGNOSTIC_TIMEOUT_MS;
  const transport = options.transport ?? ((url: URL, init: RequestInit) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: Response;
    try {
      response = await transport(new URL("/v1/capabilities", base), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "PodAerie-Protocol": String(MANAGEMENT_PROTOCOL),
          Authorization: `Bearer ${token}`,
        },
      });
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))) {
        return { status: "timeout" };
      }
      if (isRedirectError(error)) {
        return { status: "redirect", http_status: null };
      }
      return { status: "unreachable" };
    }

    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status <= 399)) {
      await response.body?.cancel().catch(() => {});
      return { status: "redirect", http_status: response.status >= 300 && response.status <= 399 ? response.status : null };
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      return { status: "auth_failed", http_status: 401 };
    }
    if (response.status === 403) {
      await response.body?.cancel().catch(() => {});
      return { status: "forbidden", http_status: 403 };
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return { status: "capabilities_missing", http_status: 404 };
    }
    if (response.status >= 500 && response.status <= 599) {
      await response.body?.cancel().catch(() => {});
      return { status: "server_error", http_status: response.status };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return { status: "request_failed", http_status: response.status };
    }

    let raw: unknown;
    try {
      raw = await boundedJson(response, MAX_CAPABILITIES_BYTES);
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))) {
        return { status: "timeout" };
      }
      return { status: "malformed_response", http_status: 200 };
    }

    if (capabilitiesV4Schema.safeParse(raw).success) {
      const workerVersion = sanitizeWorkerVersion(response.headers.get(WORKER_VERSION_HEADER));
      return { status: "ok", protocol_version: MANAGEMENT_PROTOCOL, worker_version: workerVersion };
    }
    if (
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      typeof (raw as Record<string, unknown>).protocol_version === "number" &&
      Number.isSafeInteger((raw as Record<string, unknown>).protocol_version) &&
      (raw as Record<string, unknown>).protocol_version !== MANAGEMENT_PROTOCOL
    ) {
      return {
        status: "protocol_mismatch",
        observed_protocol: (raw as Record<string, unknown>).protocol_version as number,
        expected_protocol: MANAGEMENT_PROTOCOL,
      };
    }
    return { status: "malformed_response", http_status: 200 };
  } finally {
    clearTimeout(timer);
  }
}

export async function detail(origin: string, token: string, show: string, episode?: string) {
  const result = episode ? episodeInfoSchema.parse(await managementRequest(origin, token, show, "episodes/" + episode))
    : showInfoSchema.parse(await managementRequest(origin, token, show, "info"));
  if (result.show_id !== show || ("episode_id" in result && result.episode_id !== episode)) throw new Error("Resource mismatch");
  return result;
}
