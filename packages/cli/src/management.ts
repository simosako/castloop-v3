import { recoveryCommand } from "./restore";
import type { Command } from "commander";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { MANAGEMENT_PROTOCOL, episodeIdPattern, showIdPattern, episodePageSchema, episodeQuerySchema,
  MAX_REQUEST_BYTES, oversizedToml, previewV4Schema, previewResponseSchema, metadataV4Schema, parseToml, stringifyToml, episodeSchema,
  showSchema, resolvePublicationTime, Temporal, type EpisodeQuery, type EpisodeSummary } from "@podaerie/domain";
import { detail, managementRequest, requireGuards, submitOperation, type SubmissionResult, RejectedOperationError, UncertainOperationError } from "./api";
import { credentialsDirectory, feedUrlFor, readConfig, readSecrets, resolveDeliveryBase } from "./config";
import { localObservation, recordAcceptedOperation, refreshTarget } from "./metadata";

import { assertNoPendingOperations, resolveShowId, savePendingOperation, removePendingOperation, removeRejectedReceipt, type PendingOperation } from "./workspace";
import { deliveryCheck, CancelledOperation, confirmAction } from "./operations";
import { UsageError } from "./errors";

interface Options {
  json?: boolean; dryRun?: boolean; force?: boolean; yes?: boolean; ifHash?: string;
  author?: string; clearAuthor?: boolean; clearArtwork?: boolean;
  title?: string; description?: string; descriptionFile?: string; at?: string;
  episodeId?: string; episodeNumber?: string; limit?: string; sort?: string; status?: string;
  search?: string; before?: string; after?: string;
}

async function refreshDirect(root: string, origin: string, token: string, receipt: PendingOperation, result: SubmissionResult) {
  const { operation, show_id, local_hash } = receipt;
  if (local_hash === null) return "absent";
  if (!local_hash) return "skipped";
  const episode = operation.action === "metadata.batch" ? operation.payload.episodes[0] :
    operation.action === "cover.set" && operation.payload.episode_id ? operation.payload : undefined;
  if (!episode && operation.action !== "metadata.batch") return "skipped";
  const revision = result.accepted_revision, ref = result.targets[0]!;
  const current = await detail(origin, token, show_id, episode?.episode_id);
  const path = join(root, show_id, episode ? episode.episode_id + "/episode.toml" : "show.toml");
  if (current.revision < revision || current.sha256 !== ref.sha256 || !await refreshTarget(path, local_hash, current.toml, ref.sha256)) return "skipped";
  return await recordAcceptedOperation(root, show_id, operation, revision,result.targets,true) ? "updated" : "skipped";
}

/** A confirmed response stays authoritative even if local reconciliation fails. */
export async function finishSubmission(root: string, origin: string, token: string, receipt: PendingOperation, result: SubmissionResult) {
  const { operation, show_id, local_hash } = receipt;
  let local_refresh: "absent" | "skipped" | "updated" | "failed" | undefined;
  let baseline_updated = false;
  let stage = "local_refresh_failed";
  try {
    if (result.acceptance !== "unchanged" || local_hash === undefined) {
      if (local_hash === undefined) {
        baseline_updated = await recordAcceptedOperation(root, show_id, operation, result.accepted_revision,result.targets);
      } else {
        local_refresh = await refreshDirect(root, origin, token, receipt, result);
        baseline_updated = local_refresh === "updated";
      }
    }
    stage = "local_cleanup_failed";
    await removePendingOperation(root, operation.operation_id);
    return { local_refresh, baseline_updated, receipt_retained: false, issue: null };
  } catch (error) {
    if (stage === "local_refresh_failed") local_refresh = "failed";
    const action = stage === "local_cleanup_failed" ? "remove the local operation receipt" : "refresh local metadata";
    const issue = { code: stage, message: `Could not ${action}: ${error instanceof Error ? error.message : String(error)}`, path: "", severity: "error" as const };
    return { local_refresh, baseline_updated, receipt_retained: true, issue };
  }
}

export function localRecovery(result: SubmissionResult) {
  return `podaerie operation ${result.acceptance === "unchanged" ? "abandon" : "retry"} ${result.operation_id}`;
}

export function printSubmission(result: SubmissionResult, local: Awaited<ReturnType<typeof finishSubmission>>) {
  if (result.acceptance === "unchanged") console.log(`No changes. Operation ${result.operation_id}, revision ${result.revision}.`);
  else {
    const message = `Operation ${result.operation_id} was accepted at revision ${result.accepted_revision}; delivery: ${result.delivery}.`;
    if (local.issue) console.error(message);
    else console.log(message);
    for (const issue of result.validation_issues) console.error(`${issue.path}: ${issue.message}`);
  }
  if (local.local_refresh) console.log(`Local refresh: ${local.local_refresh}.`);
  if (local.issue) console.error(`${local.issue.message}
Do not repeat the edit. Fix the local error, then run ${localRecovery(result)}.`);
}

function formatTime(value: number | null) {
  return value === null ? "-" : new Date(value).toISOString();
}

function episodeTime(row: EpisodeSummary, observedAt = Date.now()) {
  const overdue = row.status === "scheduled" && row.published_at_ms !== null && row.published_at_ms < observedAt;
  return formatTime(row.published_at_ms) + (overdue ? " (overdue)" : "");
}

function withDate(row: EpisodeSummary) {
  return { ...row, published_at: row.published_at_ms === null ? null : formatTime(row.published_at_ms) };
}

function printShow(info: {show_id: string; publish: boolean; restore_hold: boolean; withdrawal: string | null}) {
  console.log(`${info.show_id}  ${info.publish ? "enabled" : "unpublished"}${info.restore_hold ? " (restore hold)" : ""}`);
  if (info.withdrawal && info.withdrawal !== "applied")
    console.error(`Withdrawal ${info.withdrawal}. Content may remain accessible. Run podaerie check --show ${info.show_id} and recover if needed.`);
}

function numberOption(value?: string) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value)) throw new UsageError("Expected a positive integer");
  return Number(value);
}

export class MixedRevisionError extends Error {
  constructor(message = "Show revision changed during Episode pagination") {
    super(message);
    this.name = "MixedRevisionError";
  }
}

export type EpisodePage = ReturnType<typeof episodePageSchema.parse>;

/** Stream validated Episode pages for a Show, preserving the first observation and rejecting mixed revisions. */
export async function paginateEpisodes(
  origin: string,
  token: string,
  show: string,
  rawQuery: Record<string, unknown>,
  onPage: (firstPage: EpisodePage, rows: EpisodeSummary[]) => void | Promise<void>,
  request: typeof managementRequest = managementRequest,
): Promise<EpisodePage> {
  const query: EpisodeQuery = episodeQuerySchema.parse(rawQuery);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const cursors = new Set<string>();
  const limit = query.limit ?? Infinity;
  let remaining = limit;
  let first: EpisodePage | undefined;
  for (;;) {
    params.set("limit", String(Math.min(100, remaining)));
    const page = episodePageSchema.parse(await request(origin, token, show, "episodes?" + params));
    if (page.show_id !== show || (page.next_cursor && (!page.episodes.length || cursors.has(page.next_cursor)))) {
      throw new Error("Invalid Episode page");
    }
    if (!first) first = page;
    else if (page.revision !== first.revision) throw new MixedRevisionError();
    const slice = remaining === Infinity ? page.episodes : page.episodes.slice(0, remaining);
    await onPage(first, slice);
    if (remaining !== Infinity) remaining -= slice.length;
    if (!page.next_cursor || remaining <= 0) return { ...first, episodes: [], next_cursor: null };
    params.set("cursor", page.next_cursor);
    cursors.add(page.next_cursor);
  }
}

async function list(origin: string, token: string, show: string, opts: Options) {
  const rows: EpisodeSummary[] = [];
  const first = await paginateEpisodes(
    origin,
    token,
    show,
    {
      episode_id: opts.episodeId,
      episode_number: numberOption(opts.episodeNumber),
      status: opts.status,
      search: opts.search,
      sort: opts.sort,
      before: opts.before,
      after: opts.after,
      limit: numberOption(opts.limit),
    },
    (_firstPage, slice) => {
      rows.push(...slice);
    },
  );
  return { ...first, episodes: rows, next_cursor: null };
}

async function description(opts: Options) {
  if (opts.descriptionFile === undefined) return opts.description;
  if (opts.description !== undefined) throw new UsageError("Choose --description or --description-file");
  return opts.descriptionFile === "-" ? text(process.stdin) : readFile(opts.descriptionFile, "utf8");
}

function dateInput(value: string) {
  if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)?$/.test(value))
    throw new UsageError("Use an ISO date and time, optionally with a UTC offset");
  const normalized = value.replace(" ", "T").replace(/(T\d\d:\d\d)(?=Z|[+-]|$)/, "$1:00");
  try { return parseToml("at = " + normalized).at as Temporal.PlainDateTime | Temporal.ZonedDateTime; }
  catch { throw new UsageError("Invalid publication date or time"); }
}

export function printFailure(command: string, error: unknown, json: boolean, operationId?: string) {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof RejectedOperationError ? error.code : error instanceof UncertainOperationError ? "outcome_uncertain" : "command_failed";
  const exit = error instanceof CancelledOperation || code === "confirmation_required" ? 4 :
    error instanceof RejectedOperationError ? error.status === 409 ? 3 : [400,413].includes(error.status) ? 2 : 1 :
    error instanceof UsageError || error instanceof RangeError || (error instanceof Error && error.name === "ZodError") ? 2 : 1;
  const next = error instanceof UncertainOperationError && operationId ?
    message.includes("displaced") ? "Inspect current metadata and pull" : "podaerie operation retry " + operationId : null;
  if (json) console.log(JSON.stringify({ version: 1, command, data: operationId ? { operation_id: operationId } : null,
    issues: [{ code, message, path: "", severity: "error" }], next_action: next, exit_code: exit }));
  else console.error(message, next ?? "");
  process.exitCode = exit;
}

async function manage(action: string, explicitShow: string | undefined, episode: string | undefined, opts: Options) {
  const command = (episode || action === "list" ? "episode." : "show.") + action;
  const root = process.cwd();
  const output = (data: unknown, exit_code = 0, next_action: string | null = null, issues: unknown[] = []) => {
    process.exitCode = exit_code;
    if (opts.json) console.log(JSON.stringify({ version: 1, command, data, issues, next_action, exit_code }));
  };
  let pending: string | undefined;
  try {
    const show = await resolveShowId(root, explicitShow);
    if (episode !== undefined && !episodeIdPattern.test(episode)) throw new UsageError("Invalid Show or Episode ID");
    const config = await readConfig(root), secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
    const origin = config.management_url, token = secrets.admin_token;
    if (!origin || !token) throw new Error("Configure the management URL and admin token");
    await requireGuards(origin,token,show);
    if (action === "list") {
      const page = await list(origin, token, show, opts);
      if (!opts.json) {
        printShow(page);
        for (const row of page.episodes) console.log(row.status.padEnd(12), episodeTime(row, page.observed_at_ms), row.episode_id, row.title ?? "-");
      }
      return output({ ...page, episodes: page.episodes.map(withDate) });
    }

    const relative = episode ? episode + "/episode.toml" : "show.toml";
    const observed = action === "info" ? null : await localObservation(root, show, relative);
    const current = await detail(origin, token, show, episode);
    if (!observed) {
      const feedUrl = "episode_id" in current ? current.feed_url : (current.feed_url ?? feedUrlFor(await resolveDeliveryBase(root, config), show));
      if (!opts.json) {
        printShow(current);
        if ("episode_id" in current) {
          console.log(current.status, episodeTime(current), current.episode_id);
          if (current.audio_url) console.log("Audio URL:", current.audio_url);
          if (feedUrl) console.log("Feed URL:", feedUrl);
          for (const field of ["author","artwork"] as const) console.log(field, current[field].value ?? "-", "("+current[field].source+")");
        }
        else {
          if (feedUrl) console.log("Feed URL:", feedUrl);
          const next = current.next_reservation;
          console.log("Next scheduled episode:", next ? [next.episode_id, episodeTime(next), next.title].join(" ") : "none");
          console.log(current.counts);
        }
        console.log(current.toml);
        for (const issue of current.issues) console.error(issue.path, issue.message);
      }
      return output("episode_id" in current ? withDate(current) : { ...current, ...(feedUrl ? { feed_url: feedUrl } : {}),
        next_reservation: current.next_reservation && withDate(current.next_reservation) }, 0, null, current.issues);
    }
    await assertNoPendingOperations(root, [show]);
    if (observed.local !== null && observed.local !== (observed.baseline ?? current.sha256))
      throw new RejectedOperationError("Unpushed changes. Push or discard your edits first.", 409, "local_changes");
    if (opts.ifHash !== undefined && opts.ifHash !== current.sha256) throw new RejectedOperationError("Metadata changed. Read again.", 409, "hash_conflict");
    const raw = parseToml(current.toml);
    const intent = action === "update" ? "edit" : action;
    let proposed_at_ms: number | null = null;
    if (action === "update") {
      const desc = await description(opts);
      if (opts.title === undefined && desc === undefined && opts.author === undefined && !opts.clearAuthor && !opts.clearArtwork)
        throw new UsageError("Supply at least one update");
      if (opts.author !== undefined) {
        if (opts.clearAuthor || !opts.author.trim()) throw new UsageError("Specify a nonblank --author or --clear-author");
        raw.author = opts.author.trim();
      }
      if (opts.clearAuthor) delete raw.author;
      if (opts.clearArtwork) delete raw.artwork;
      if (opts.title !== undefined) raw.title = opts.title;
      if (desc !== undefined) raw.description = desc;
    } else {
      raw.publish = action !== "unpublish";
      if ("episode_id" in current && raw.publish && !(intent === "publish" && current.status === "published")) {
        const zone = raw.timezone ?? parseToml((await detail(origin, token, show)).toml).timezone;
        if (typeof zone !== "string") throw new UsageError("Missing timezone");
        raw.timezone = zone;
        const existing = current.published_at_ms;
        const now = Date.now();
        if (intent === "schedule") {
          const date = dateInput(opts.at!);
          try { proposed_at_ms = resolvePublicationTime(date, zone); }
          catch (err) { throw new UsageError(String(err)); }
          raw.published_at = date;
        } else if (existing === null || existing > now) {
          proposed_at_ms = now;
          const local = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
          raw.published_at = dateInput(local.toPlainDateTime().toString() + local.offset);
        } else proposed_at_ms = existing;
      }
    }
    const metadata = episode ? episodeSchema.parse(raw) : showSchema.parse(raw);
    const toml = stringifyToml(raw);
    const unchanged = toml === stringifyToml(parseToml(current.toml));
    const publishFeedUrl = !episode && action === "publish" ? feedUrlFor(await resolveDeliveryBase(root, config), show) : null;
    if (unchanged) {
      const result = { acceptance: "unchanged", operation_id: crypto.randomUUID(), revision: current.revision, receipt_retained: false, ...(publishFeedUrl ? { feed_url: publishFeedUrl } : {}) };
      if (!opts.json) {
        console.log(`No changes. Operation ${result.operation_id}, revision ${result.revision}.`);
        if (publishFeedUrl) console.log("Feed URL:", publishFeedUrl);
      }
      return output(result);
    }
    if (metadata.id !== (episode ?? show)) throw new Error("Metadata identity mismatch");
    const guard = { mode: "update", original_sha256: current.sha256 };
    const edit = episode ? { ...guard, episode_id: episode, intent, proposed_at_ms, ...(opts.force ? { confirm_withdrawal: true } : {}) } : guard;
    const payload = <T>(source: T) => episode ? { episodes: [{ ...edit, ...source }] } : { show: { ...edit, ...source }, episodes: [] };
    if (oversizedToml(toml)) throw new RejectedOperationError("Preview TOML exceeds 256 KiB (UTF-8)", 413, "preview_too_large");
    const body = previewV4Schema.parse({ protocol_version: MANAGEMENT_PROTOCOL, payload: payload({ toml }) });
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_REQUEST_BYTES) throw new RejectedOperationError("Preview exceeds 1 MiB", 413, "preview_too_large");
    const preview = previewResponseSchema.parse(await managementRequest(origin, token, show, "preview", body));
    const proposed_at = proposed_at_ms === null ? null : formatTime(proposed_at_ms);
    if (opts.dryRun) {
      if (!opts.json && proposed_at) console.log("Publication time:", proposed_at);
      if (!opts.json) for (const c of preview.changes) console.log(c.fields.join(", "), "feed:", c.feed, "audio:", c.audio, "artwork:",c.artwork ?? "none", "consent:", c.consent);
      if (!opts.json) for (const issue of preview.validation_issues ?? []) console.error(issue.path,issue.message);
      return output({ ...preview, proposed_at_ms, proposed_at, toml },0,null,preview.validation_issues ?? []);
    }
    if (preview.rebuild) {
      const message = `Publishing requires ${preview.rebuild.copies} copies and a full rebuild with downtime. Keep the CLI connected. Continue`;
      if (opts.json && !opts.yes) throw new CancelledOperation(message + "? Pass --yes to confirm.");
      await confirmAction(message,opts.yes);
    }
    for (const change of preview.changes) {
      if (change.consent === "force" && !opts.force) throw new CancelledOperation("Rescheduling a published Episode requires --force");
      if (change.consent === "yes") {
        if (opts.json && !opts.yes) throw new CancelledOperation("Stopping a Show requires --yes");
        await confirmAction("Stop this Show and withdraw all public content", opts.yes);
      }
    }
    const operation_id = crypto.randomUUID();
    const op = metadataV4Schema.parse({ protocol_version: MANAGEMENT_PROTOCOL, operation_id, expected_revision: current.revision, action: "metadata.batch",
      ...(preview.rebuild ? {rebuild:preview.rebuild} : {}), payload: { ...payload({toml}), ...(!episode && action === "unpublish" ? { confirm_show_stop: true } : {}) } });
    const receipt = await savePendingOperation(root, show, op, observed.local);
    pending = operation_id;
    const result = await submitOperation(origin, token, show, op).catch(async error => {
      if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operation_id, error); pending = undefined; }
      throw error;
    });
    const local = await finishSubmission(root, origin, token, receipt, result);
    const { issue, local_refresh, receipt_retained } = local;
    if (preview.rebuild && result.acceptance !== "unchanged") {
      try {
        await recoveryCommand(show,"recover",{yes:true,json:opts.json,approved:{...preview.rebuild, revision:result.accepted_revision}});
        result.delivery = "applied";
      } catch (error) {
        throw Error(`Publication accepted, rebuild interrupted. Run podaerie recover ${show} --rebuild. ${String(error)}`);
      }
    }
    const validation = result.acceptance === "unchanged" ? [] : result.validation_issues;
    const exit = issue ? 1 : validation.some(i => i.severity === "error") ? 2 :
      result.acceptance !== "unchanged" && ["pending", "failed", "blocked"].includes(result.delivery) ? 1 : 0;
    const next = issue ? localRecovery(result) :
      result.acceptance !== "unchanged" && result.delivery === "pending" ? deliveryCheck(show) :
      local_refresh === "skipped" ? "podaerie pull --show " + show : exit ? "podaerie check --show " + show : null;
    if (!opts.json) {
      printSubmission(result, local);
      if (publishFeedUrl && !issue && !exit) console.log("Feed URL:", publishFeedUrl);
      if (next && !issue) console.error(next);
    }
    const data = result.acceptance === "unchanged" ? { acceptance: result.acceptance, operation_id, revision: result.revision, ...(publishFeedUrl ? { feed_url: publishFeedUrl } : {}) } :
      { ...result, show_id: show, episode_id: episode, ...(publishFeedUrl ? { feed_url: publishFeedUrl } : {}), proposed_at_ms, proposed_at, sha256: result.targets[0]!.sha256, local_refresh };
    output({ ...data, receipt_retained }, exit, next, issue ? [...validation, issue] : validation);
  } catch (error) { printFailure(command, error, !!opts.json, pending); }
}

export function registerManagement(shows: Command, episodes: Command) {
  episodes.command("list [show]").option("--episode-id <id>").option("--episode-number <number>").option("--status <status>")
    .option("--search <title>").option("--before <date>").option("--after <date>").option("--sort <order>")
    .option("--limit <number>").option("--json").action((show: string | undefined, opts: Options) => manage("list", show, undefined, opts));
  for (const group of [shows, episodes]) {
    for (const action of ["info", "update", "publish", "unpublish", ...(group === episodes ? ["schedule"] : [])]) {
      const cmd = group.command(action + (group === episodes ? " <arg1> [arg2]" : " [show]")).option("--json");
      if (action !== "info") cmd.option("--if-hash <sha256>").option("--dry-run");
      if (action === "schedule") cmd.requiredOption("--at <datetime>").option("--force");
      if (action === "update") cmd.option("--title <title>").option("--description <text>").option("--description-file <path>");
      if (group === episodes && action === "update") cmd.option("--author <name>").option("--clear-author").option("--clear-artwork");
      if (group === shows && (action === "unpublish" || action === "publish")) cmd.option("--yes");
      if (group === shows) cmd.action((show: string | undefined, opts: Options) => manage(action, show, undefined, opts));
      else cmd.action((arg1: string, arg2: string | undefined, opts: Options) => {
        const [show, episode] = arg2 !== undefined ? [arg1, arg2] : [undefined, arg1];
        return manage(action, show, episode, opts);
      });
    }
  }
}
