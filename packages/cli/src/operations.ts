import { basename } from "node:path";
import { episodeSchema } from "@podaerie/domain";
import { localObservation } from "./metadata";
import { assertNoPendingOperations, readWorkspaceState } from "./workspace";
import { createInterface } from "node:readline/promises";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { publicAudioMime, audioFilename, MANAGEMENT_PROTOCOL, canonicalJson, episodeIdPattern, parseToml, showIdPattern, showSchema, type MutationV4 as Operation } from "@podaerie/domain";
import { requireGuards,detail,discoverShows, fetchCheck, fetchInventory, registerInventory, RejectedOperationError, submitOperation, submitRecovery, UncertainOperationError, type CheckResult, type OperationResponse } from "./api";
import { credentialsDirectory, feedUrlFor, readConfig, readSecrets } from "./config";
import { recordAcceptedOperation } from "./metadata";
import { RejectedReceiptCleanupError, removePendingOperation, removeRejectedReceipt, resolveShowId, savePendingOperation } from "./workspace";
import { inspectAudio, inspectCover } from "./media";
import { createR2Client, listR2ShowObjects, putR2Audio, putR2Cover } from "./r2";
import { buildDiagnosticIssue, formatEnvironmentGuidanceText, wrapCheckEnvironmentError } from "./diagnostics";
import { probeTargetedEpisodeDelivery, renderEpisodeDeliveryText, resolveCheckTarget, type EpisodeDeliveryReport } from "./episode-delivery";
import { UsageError } from "./errors";

export function deliveryCheck(showId: string) {
  return `podaerie check --show ${showId} --delivery`;
}

export function pendingAdvice(showId: string) {
  return `Delivery is incomplete. Run ${deliveryCheck(showId)}, then podaerie recover ${showId} if still pending.`;
}

export class CancelledOperation extends Error {}

/** Preserve the server outcome when a later local state/receipt write fails. */
export function reportAcceptedLocalFailure(result: OperationResponse | undefined, receiptRetained: boolean): void {
  if (!result) return;
  console.error(`Operation ${result.operation_id} was accepted at revision ${result.accepted_revision}; delivery: ${result.delivery}. A later local step failed.`);
  for (const issue of result.validation_issues) console.error(`${issue.path}: ${issue.message}`);
  if (receiptRetained) console.error(`The operation receipt was retained; use podaerie operation retry ${result.operation_id} after fixing the local error.`);
}

function mutationFailure(error: unknown, showId: string, episodeId: string | undefined, operationId: string | undefined, result: OperationResponse | undefined, receiptSaved: boolean): void {
  const rejection = error instanceof RejectedReceiptCleanupError ? error.rejection : error instanceof RejectedOperationError ? error : undefined;
  const code = error instanceof CancelledOperation ? 4 : error instanceof UsageError ? 2 : error instanceof RejectedOperationError ? error.status === 409 ? 3 : [400, 413].includes(error.status) ? 2 : 1 : 1;
  process.exitCode = code;
  console.log(JSON.stringify({ version: 1, show_id: showId, episode_id: episodeId ?? null, ...(operationId ? { operation_id: operationId } : {}), ...(result ? { result } : {}),
    acceptance: result?.acceptance ?? (rejection ? "rejected" : error instanceof UncertainOperationError ? "unknown" : "not_submitted"),
    receipt_retained: receiptSaved, error: { message: error instanceof Error ? error.message : String(error), ...(rejection ? { code: rejection.code, status: rejection.status, ...(rejection.path ? { path: rejection.path } : {}) } : {}) }, exit_code: code }));
}

function mutationSuccess(json: boolean, label: string, showId: string, episodeId: string | undefined, result: OperationResponse, baselineUpdated: boolean, feedUrl?: string | null): void {
  if (result.validation_issues.some(issue => issue.severity === "error")) process.exitCode = 2;
  else if (result.delivery === "failed" || result.delivery === "blocked" || result.delivery === "pending") process.exitCode = 1;
  if (json) console.log(JSON.stringify({ version: 1, show_id: showId, episode_id: episodeId ?? null, ...(feedUrl ? { feed_url: feedUrl } : {}), result, baseline_updated: baselineUpdated,
    ...(result.delivery === "pending" ? { next_action: deliveryCheck(showId) } : {}), exit_code: process.exitCode ?? 0 }));
  else {
    console.log(`${label} accepted at revision ${result.accepted_revision}; delivery: ${result.delivery}.`);
    if (feedUrl) console.log(`Feed URL: ${feedUrl}`);
    if (result.delivery === "pending") console.log(pendingAdvice(showId));
    if (!baselineUpdated) console.log("Local metadata baseline is older; run pull before editing or pushing.");
    for (const issue of result.validation_issues) console.error(`${issue.path}: ${issue.message}`);
  }
}

export async function inventoryShows(root: string, onlyShow?: string, json = false): Promise<void> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) throw new UsageError("Invalid show ID");
  const config = await readConfig(root), secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !config.account_id || !config.management_bucket || !secrets.admin_token || !secrets.r2_access_key_id || !secrets.r2_secret_access_key) throw new Error("Management URL, account ID, bucket and credentials must be configured");
  if (onlyShow) await requireGuards(config.management_url,secrets.admin_token,onlyShow);
  const client = createR2Client({ accountId: config.account_id, bucket: config.management_bucket, endpoint: config.r2_endpoint, accessKeyId: secrets.r2_access_key_id, secretAccessKey: secrets.r2_secret_access_key });
  let failures = 0;
  const reports: Record<string, unknown>[] = [];
  try {
    const shows = onlyShow ? [onlyShow] : await discoverShows(config.management_url,secrets.admin_token);
    for (const showId of shows) {
      const issues: { key: string; message: string }[] = [];
      const issue = (key: string, message: string) => { issues.push({ key, message }); failures++; if (!json) console.error(`${key}: ${message}`); };
      try {
        const prior = await fetchInventory(config.management_url, secrets.admin_token, showId);
        const known = new Map(prior.map(record => [record.ref.key, record]));
        const { refs, skipped } = await listR2ShowObjects(client, config.management_bucket, showId);
        for (const item of skipped) issue(item.key, item.reason);
        const observed = new Set([...refs.map(ref => ref.key), ...skipped.map(item => item.key)]);
        for (const record of prior) if (record.state === "present" && !observed.has(record.ref.key)) {
          issue(record.ref.key, "registered source was not found in the R2 listing");
        }
        const unregistered = refs.filter(ref => {
          const old = known.get(ref.key);
          if (!old) return true;
          if (old.state === "deleted" || canonicalJson(old.ref) !== canonicalJson(ref)) issue(ref.key, "retired key reappeared or object identity changed");
          return false;
        });
        for (let offset = 0; offset < unregistered.length; offset += 100) {
          const result = await registerInventory(config.management_url, secrets.admin_token, showId, unregistered.slice(offset, offset + 100));
          for (const item of result.skipped) issue(item.key, item.issues.join("; "));
        }
        const records = await fetchInventory(config.management_url, secrets.admin_token, showId);
        reports.push({ show_id: showId, records, issues });
        if (!json) {
          console.log(`${showId}: ${records.length} ledger entries`);
          for (const record of records) console.log(`${record.state} ${record.ref.size} ${record.kind} ${record.ref.key}${record.claim_operation_id ? ` claim=${record.claim_operation_id}` : ""}`);
        }
      } catch (error) { const message = error instanceof Error ? error.message : String(error); issue(showId, message); reports.push({ show_id: showId, issues, error: { message } }); }
    }
    if (!shows.length && !json) console.log("No Shows found.");
    if (failures) { if (!json) console.error("Inventory is incomplete; resolve skipped objects before cleanup."); process.exitCode = 1; }
    if (json) console.log(JSON.stringify({ version: 1, shows: reports, exit_code: process.exitCode ?? 0 }));
  } finally { client.destroy(); }
}

export async function uploadAudio(root: string, explicitShowId: string | undefined, episodeId: string, path: string, json = false): Promise<void> {
  let operationId: string | undefined, result: OperationResponse | undefined, receiptSaved = false;
  let showId = explicitShowId ?? "";
  try {
  showId = await resolveShowId(root, explicitShowId);
  if (!episodeIdPattern.test(episodeId)) throw new UsageError("Invalid show or episode ID");
  const inspected = await inspectAudio(path);

  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !config.account_id || !config.management_bucket || !secrets.admin_token || !secrets.r2_access_key_id || !secrets.r2_secret_access_key) throw new Error("Management URL, account ID, bucket and credentials must be configured");
  await readWorkspaceState(root);
  await requireGuards(config.management_url,secrets.admin_token);
  const client = createR2Client({ accountId: config.account_id, bucket: config.management_bucket, endpoint: config.r2_endpoint, accessKeyId: secrets.r2_access_key_id, secretAccessKey: secrets.r2_secret_access_key });
  try {
    const snapshot = await detail(config.management_url,secrets.admin_token,showId,episodeId);
    const check = await detail(config.management_url,secrets.admin_token,showId);
    if (check.revision!==snapshot.revision) throw new Error("Show changed during upload preparation; retry");
    const showIssues = check.issues.filter(issue=>issue.severity==="error");
    if (showIssues.length) throw new UsageError(`Show is invalid: ${showIssues.map(issue => `${issue.path}: ${issue.message}`).join("; ")}`);
    operationId = crypto.randomUUID();
    const operation = await stageAudio(client, config.management_bucket, showId, episodeId, path, inspected, snapshot.revision, operationId);
    await savePendingOperation(root, showId, operation);
    receiptSaved = true;
    try { result = await submitOperation(config.management_url, secrets.admin_token, showId, operation); }
    catch (error) {
      if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operationId, error); receiptSaved = false; }
      else if (!json) console.error(`Retained operation ${operationId}; use podaerie operation retry ${operationId}.`);
      throw error;
    }
    const baselineUpdated = await recordAcceptedOperation(root, showId, operation, result.accepted_revision);
    await removePendingOperation(root, operationId);
    receiptSaved = false;
    mutationSuccess(json, "Audio", showId, episodeId, result, baselineUpdated);
  } finally { client.destroy(); }
  } catch (error) { if (!json) { reportAcceptedLocalFailure(result, receiptSaved); throw error; } mutationFailure(error, showId, episodeId, operationId, result, receiptSaved); }
}

export async function confirmAction(message: string, yes: boolean | undefined): Promise<void> {
  if (yes) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new CancelledOperation("Confirmation required; pass --yes in noninteractive mode");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (!/^(?:y|yes)$/i.test((await prompt.question(`${message} [y/N] `)).trim())) throw new CancelledOperation("Operation cancelled");
  } finally { prompt.close(); }
}

/** Deletion commits a tombstone; the server reports delivery withdrawal separately. */
export async function deleteEntity(root: string, explicitShowId: string | undefined, episodeId: string | undefined, yes?: boolean, json = false): Promise<void> {
  let operationId: string | undefined, result: OperationResponse | undefined, receiptSaved = false;
  let showId = explicitShowId ?? "";
  try {
  showId = await resolveShowId(root, explicitShowId);
  if (episodeId !== undefined && !episodeIdPattern.test(episodeId)) throw new UsageError("Invalid show or episode ID");
  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Management URL and token must be configured");
  await readWorkspaceState(root);
  await requireGuards(config.management_url,secrets.admin_token,showId);
  const snapshot = await detail(config.management_url,secrets.admin_token,showId,episodeId);
  if (json && !yes) throw new CancelledOperation("Confirmation required; pass --yes in JSON mode");
  await confirmAction(episodeId ? `Delete episode ${episodeId} from ${showId}?` : `Delete show ${showId} and all its episodes?`, yes);
  const common = { protocol_version: MANAGEMENT_PROTOCOL, operation_id: crypto.randomUUID(), expected_revision: snapshot.revision } as const;
  const operation: Operation = episodeId ? { ...common, action: "episode.delete", payload: { episode_id: episodeId, confirmed: true } }
    : { ...common, action: "show.delete", payload: { confirmed: true } };
  operationId = operation.operation_id;
  await savePendingOperation(root, showId, operation);
  receiptSaved = true;
  try { result = await submitOperation(config.management_url, secrets.admin_token, showId, operation); }
  catch (error) {
    if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operation.operation_id, error); receiptSaved = false; }
    else if (!json) console.error(`Retained operation ${operation.operation_id}; use podaerie operation retry ${operation.operation_id}.`);
    throw error;
  }
  const baselineUpdated = await recordAcceptedOperation(root, showId, operation, result.accepted_revision);
  await removePendingOperation(root, operation.operation_id);
  receiptSaved = false;
  mutationSuccess(json, "Deletion", showId, episodeId, result, baselineUpdated);
  } catch (error) {
    if (!json) { reportAcceptedLocalFailure(result, receiptSaved); throw error; }
    mutationFailure(error, showId, episodeId, operationId, result, receiptSaved);
  }
}

export async function uploadCover(root: string, explicitShowId: string | undefined, path: string, json = false, episodeId?:string, ifHash?:string): Promise<void> {
  let operationId: string | undefined, result: OperationResponse | undefined, receiptSaved = false;
  let showId = explicitShowId ?? "";
  try {
  showId = await resolveShowId(root, explicitShowId);
  if (episodeId !== undefined && !episodeIdPattern.test(episodeId)) throw new UsageError("Invalid Episode ID");
  const inspected = await inspectCover(path);
  const bytes = await readFile(path);
  if (bytes.length !== inspected.size || createHash("sha256").update(bytes).digest("hex") !== inspected.sha256) throw new Error("Cover changed after inspection; retry");
  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !config.account_id || !config.management_bucket || !secrets.admin_token || !secrets.r2_access_key_id || !secrets.r2_secret_access_key) throw new Error("Management URL, account ID, bucket and credentials must be configured");
  await requireGuards(config.management_url,secrets.admin_token);
  const client = createR2Client({ accountId: config.account_id, bucket: config.management_bucket, endpoint: config.r2_endpoint, accessKeyId: secrets.r2_access_key_id, secretAccessKey: secrets.r2_secret_access_key });
  try {
    await assertNoPendingOperations(root,[showId]);
    const observed = episodeId ? await localObservation(root,showId,episodeId+"/episode.toml") : (await readWorkspaceState(root), undefined);
    const snapshot = await detail(config.management_url,secrets.admin_token,showId,episodeId);
    if (observed && observed.local !== null && observed.local !== (observed.baseline ?? snapshot.sha256))
      throw new RejectedOperationError("Unpushed changes. Push or discard your edits first.",409,"local_changes");
    if (ifHash !== undefined && ifHash !== snapshot.sha256) throw new RejectedOperationError("Metadata changed. Read again.",409,"hash_conflict");
    const name = episodeId ? basename(path) : showSchema.parse(parseToml(snapshot.toml)).artwork;
    if (episodeId) episodeSchema.parse({...parseToml(snapshot.toml),artwork:name});
    if (!name || !/^[^/\\]+\.(?:jpe?g|png)$/i.test(name) || (inspected.mime === "image/png") !== /\.png$/i.test(name)) throw new UsageError("Artwork must specify a matching JPEG or PNG filename");
    operationId = crypto.randomUUID();
    const ref = await putR2Cover(client, config.management_bucket, `${showId}${episodeId ? "/"+episodeId : ""}/_versions/${operationId}/${name}`, bytes, inspected.mime);
    const operation: Operation = { protocol_version: MANAGEMENT_PROTOCOL, operation_id: operationId, expected_revision: snapshot.revision, action: "cover.set",
      payload: { ...(episodeId ? {episode_id:episodeId}:{}), logical_name: name, cover: { ...ref, sha256: ref.sha256! }, facts: { mime: inspected.mime, width: inspected.width, height: inspected.height, color: "rgb", alpha: false } } };
    const receipt = await savePendingOperation(root, showId, operation, observed?.local);
    receiptSaved = true;
    try { result = await submitOperation(config.management_url, secrets.admin_token, showId, operation); }
    catch (error) {
      if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operationId, error); receiptSaved = false; }
      else if (!json) console.error(`Retained operation ${operationId}; use podaerie operation retry ${operationId}.`);
      throw error;
    }
    if (episodeId) {
      const {finishSubmission} = await import("./management");
      const local = await finishSubmission(root,config.management_url,secrets.admin_token,receipt,result);
      receiptSaved = local.receipt_retained;
      if (local.issue) throw Error(local.issue.message);
      if (!json && local.local_refresh === "skipped") console.error("Local file changed. Run podaerie pull before editing.");
      return mutationSuccess(json,"Cover",showId,episodeId,result,local.baseline_updated);
    }
    const baselineUpdated = await recordAcceptedOperation(root, showId, operation, result.accepted_revision);
    await removePendingOperation(root, operationId);
    receiptSaved = false;
    mutationSuccess(json, "Cover", showId, undefined, result, baselineUpdated);
  } finally { client.destroy(); }
  } catch (error) { if (!json) { reportAcceptedLocalFailure(result, receiptSaved); throw error; } mutationFailure(error, showId, episodeId, operationId, result, receiptSaved); }
}

async function probeDelivery(result: CheckResult, log: (message: string) => void = console.log): Promise<{ path: string; method: string; status: number; content_range?: string }[]> {
  const origin = new URL(result.delivery_base);
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
    (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)))) throw new Error("Invalid delivery origin in check response");
  const safePath = new RegExp(`^/${result.show_id}/(?:feed\\.xml|e-[0-9abcdefghjkmnpqrstvwxyz]{8}/audio\\.(?:mp3|m4a|aac)|e-[0-9abcdefghjkmnpqrstvwxyz]{8}/covers/[0-9a-f]{64}\\.(?:jpg|png)|covers/[A-Za-z0-9_-]+\\.(?:jpg|png))$`);
  if (result.delivery_paths.some(path => !safePath.test(path))) throw new Error("Invalid public path in check response");
  const feed = result.delivery_paths.find(path => path.endsWith("/feed.xml"));
  const audio = result.delivery_paths.find(path => publicAudioMime(path.slice(1)));
  const probes: { path: string; method: string; status: number; content_range?: string }[] = [];
  if (!feed && !audio) { log(`${result.show_id}: no previously advertised feed or audio to probe.`); return probes; }
  for (const path of [feed, audio]) {
    if (!path) continue;
    const response = await fetch(new URL(path, origin), { method: "HEAD" });
    if (!response.ok) throw new Error(`Delivery HEAD ${path} returned HTTP ${response.status}`);
    probes.push({ path, method: "HEAD", status: response.status });
    log(`Delivery HEAD ${path}: ${response.status}`);
  }
  if (audio) {
    const response = await fetch(new URL(audio, origin), { headers: { Range: "bytes=0-0" } });
    const range = response.headers.get("Content-Range") ?? "";
    await response.body?.cancel();
    if (response.status !== 206 || !/^bytes 0-0\/\d+$/.test(range)) throw new Error(`Delivery range probe ${audio} returned HTTP ${response.status} with invalid Content-Range`);
    probes.push({ path: audio, method: "GET", status: response.status, content_range: range });
    log(`Delivery range ${audio}: ${response.status} ${range}`);
  }
  return probes;
}

export async function checkShows(root: string, onlyShow?: string, delivery = false, json = false, onlyEpisode?: string, local = false): Promise<void> {
  const resolved = await resolveCheckTarget(root, { show: onlyShow, episode: onlyEpisode, delivery, local });
  const targetShow = resolved.showId;
  let config;
  try {
    config = await readConfig(root);
  } catch (error) {
    throw wrapCheckEnvironmentError(error, "config") ?? error;
  }
  let secrets;
  try {
    secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  } catch (error) {
    throw wrapCheckEnvironmentError(error, "credentials") ?? error;
  }
  if (!config.management_url) {
    throw new Error(formatEnvironmentGuidanceText(buildDiagnosticIssue("management_url_missing")));
  }
  if (!secrets.admin_token) {
    const activeProfile = process.env.PODAERIE_PROFILE || config.profile || null;
    throw new Error(
      formatEnvironmentGuidanceText(
        buildDiagnosticIssue("admin_token_missing", {
          profile: activeProfile,
          maskedEnvVars: process.env.PODAERIE_ADMIN_TOKEN === "" ? ["PODAERIE_ADMIN_TOKEN"] : [],
        }),
      ),
    );
  }
  let shows: string[];
  try {
    if (targetShow) await requireGuards(config.management_url, secrets.admin_token, targetShow);
    shows = targetShow ? [targetShow] : await discoverShows(config.management_url, secrets.admin_token);
  } catch (error) {
    throw wrapCheckEnvironmentError(error, "remote") ?? error;
  }
  let status = 0;
  const checks: { show_id: string; feed_url?: string | null; result?: CheckResult; delivery_probes?: Awaited<ReturnType<typeof probeDelivery>>; episode_delivery?: EpisodeDeliveryReport; error?: string }[] = [];
  const log = (message: string) => { if (!json) console.log(message); };
  const report = (message: string) => { if (!json) console.error(message); };
  for (const showId of shows) {
    const entry: typeof checks[number] = { show_id: showId };
    checks.push(entry);
    try {
      const result = await fetchCheck(config.management_url, secrets.admin_token, showId);
      const feedUrl = feedUrlFor(result.delivery_base, showId);
      entry.feed_url = feedUrl;
      entry.result = result;
      log(`${showId}: revision ${result.revision}`);
      log(`Delivery: ${result.delivery_base}${result.pending_delivery_base ? ` (pending: ${result.pending_delivery_base})` : ""}`);
      if (feedUrl) log(`Feed URL: ${feedUrl}`);
      for (const item of result.issues) { report(`${item.path}: ${item.message}`); if (item.severity === "error") status = Math.max(status, /^(show|episodes)\./.test(item.path) && !["source_missing","check_incomplete"].includes(item.code) ? 2 : 1); }
      for (const outcome of result.outcomes) {
        log(`${outcome.target}: ${outcome.state}`);
        if (outcome.error) report(`  ${outcome.error.code}: ${outcome.error.message}`);
        if (outcome.notification) log(`  notification: ${outcome.notification}`);
        if (outcome.state === "failed" || outcome.state === "pending") status = Math.max(status, 1);
        if (outcome.state === "blocked") status = Math.max(status, 2);
      }
      for (const claim of result.cleanup_claims) { log(`Unresolved cleanup: ${claim.object_key} (${claim.claim_operation_id ?? "unknown operation"})`); status = Math.max(status, 1); }
      if (delivery && resolved.episodeId) {
        const targeted = await probeTargetedEpisodeDelivery({
          managementUrl: config.management_url,
          adminToken: secrets.admin_token,
          checkResult: result,
          episodeId: resolved.episodeId,
        });
        entry.delivery_probes = targeted.probes;
        entry.episode_delivery = targeted.report;
        const rendered = renderEpisodeDeliveryText(targeted.report);
        for (const line of rendered.stdout) log(line);
        for (const line of rendered.stderr) report(line);
        if (!targeted.report.ok) status = Math.max(status, 1);
      } else if (delivery) {
        entry.delivery_probes = await probeDelivery(result, log);
      }
    } catch (error) {
      const wrapped = wrapCheckEnvironmentError(error, "remote");
      entry.error = wrapped ? wrapped.message : error instanceof Error ? error.message : String(error);
      report(`${showId}: ${entry.error}`);
      status = Math.max(status, 1);
    }
  }
  if (!shows.length) log("No Shows found.");
  if (json) console.log(JSON.stringify({ version: 1, checks, exit_code: status }));
  if (status) process.exitCode = status;
}

/** Accept a confirmed per-show migration; retry uses the saved immutable operation. */
export async function changeDelivery(root: string, explicitShowId: string | undefined, target: string | undefined, yes?: boolean, json = false): Promise<void> {
  let operationId: string | undefined, result: OperationResponse | undefined, receiptSaved = false;
  let showId = explicitShowId ?? "";
  try {
  showId = await resolveShowId(root, explicitShowId);
  const config = await readConfig(root), secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Management URL and token must be configured");
  await readWorkspaceState(root);
  await requireGuards(config.management_url,secrets.admin_token,showId);
  const check = await fetchCheck(config.management_url, secrets.admin_token, showId);
  const destination = target ?? (check.pending_delivery_base ? check.delivery_base : check.previous_delivery_base);
  if (!destination) throw new Error("No previous delivery origin is available");
  let url: URL;
  try { url = new URL(destination); } catch { throw new UsageError("Destination must be an HTTPS origin"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.origin !== destination) throw new UsageError("Destination must be an HTTPS origin");
  if (json && !yes) throw new CancelledOperation("Confirmation required; pass --yes in JSON mode");
  await confirmAction(`Change ${showId} delivery from ${check.delivery_base} to ${destination}?`, yes);
  const operation: Operation = { protocol_version: MANAGEMENT_PROTOCOL, operation_id: crypto.randomUUID(), expected_revision: check.revision,
    action: "delivery.set", payload: { target_base: destination, confirmed: true } };
  operationId = operation.operation_id;
  await savePendingOperation(root, showId, operation);
  receiptSaved = true;
  try { result = await submitOperation(config.management_url, secrets.admin_token, showId, operation); }
  catch (error) {
    if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operation.operation_id, error); receiptSaved = false; }
    else if (!json) console.error(`Retained operation ${operation.operation_id}; use podaerie operation retry ${operation.operation_id}.`);
    throw error;
  }
  const baselineUpdated = await recordAcceptedOperation(root, showId, operation, result.accepted_revision);
  await removePendingOperation(root, operation.operation_id);
  receiptSaved = false;
  mutationSuccess(json, "Delivery change", showId, undefined, result, baselineUpdated, feedUrlFor(destination, showId));
  } catch (error) { if (!json) { reportAcceptedLocalFailure(result, receiptSaved); throw error; } mutationFailure(error, showId, undefined, operationId, result, receiptSaved); }
}

export async function recoverShow(root: string, explicitShowId: string | undefined, episodeId?: string, json = false): Promise<void> {
  let operationId: string | undefined;
  let showId = explicitShowId ?? "";
  try {
  showId = await resolveShowId(root, explicitShowId);
  if (episodeId !== undefined && !episodeIdPattern.test(episodeId)) throw new UsageError("Invalid show or episode ID");
  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Management URL and token must be configured");
  await requireGuards(config.management_url,secrets.admin_token,showId);
  const snapshot = await detail(config.management_url,secrets.admin_token,showId).catch(error=>{
    if(error instanceof RejectedOperationError && error.status===404) return fetchCheck(config.management_url!,secrets.admin_token!,showId);
    throw error;
  });
  operationId = crypto.randomUUID();
  const result = await submitRecovery(config.management_url, secrets.admin_token, showId, { protocol_version: MANAGEMENT_PROTOCOL, operation_id: operationId, expected_revision: snapshot.revision, ...(episodeId ? { episode_id: episodeId } : {}) });
  if (result.issues.some(item => item.severity === "error") || result.delivery === "blocked") process.exitCode = 2;
  else if (result.delivery === "failed" || result.delivery === "pending") process.exitCode = 1;
  if (json) console.log(JSON.stringify({ version: 1, show_id: showId, episode_id: episodeId ?? null, result, exit_code: process.exitCode ?? 0 }));
  else {
    console.log(`Recovery for ${showId}: ${result.delivery} at revision ${result.observed_revision}.`);
    for (const item of result.issues) console.error(`${item.path}: ${item.message}`);
  }
  } catch (error) {
    if (!json) throw error;
    const code = error instanceof UsageError ? 2 : error instanceof RejectedOperationError ? error.status === 409 ? 3 : [400, 413].includes(error.status) ? 2 : 1 : 1;
    process.exitCode = code;
    console.log(JSON.stringify({ version: 1, show_id: showId, episode_id: episodeId ?? null, ...(operationId ? { operation_id: operationId } : {}),
      error: { message: error instanceof Error ? error.message : String(error), ...(error instanceof RejectedOperationError ? { code: error.code, status: error.status } : {}) }, exit_code: code }));
  }
}

export async function stageAudio(client: ReturnType<typeof createR2Client>, bucket: string, showId: string,
  episodeId: string, path: string, inspected: Awaited<ReturnType<typeof inspectAudio>>, revision: number,
  operationId: string): Promise<Extract<Operation, {action:"audio.set"}>> {
  const ref = await putR2Audio(client, bucket, `${showId}/${episodeId}/_versions/${operationId}/${audioFilename(inspected.mime)}`, path, inspected);
  return { protocol_version: MANAGEMENT_PROTOCOL, operation_id: operationId, expected_revision: revision, action: "audio.set",
    payload: { episode_id: episodeId, audio: { ...ref, sha256: ref.sha256! }, facts: { mime: inspected.mime, duration_ms: inspected.duration_ms } } };
}
