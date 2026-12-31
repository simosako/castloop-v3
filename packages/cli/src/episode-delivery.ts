import {
  episodeIdPattern,
  inspectTargetFeedEpisode,
  publicAudioMime,
  showIdPattern,
  type EpisodeStatus,
} from "@podaerie/domain";
import { detail, RejectedOperationError, type CheckResult } from "./api";
import { classifyManagementErrorForGuidance } from "./diagnostics";
import { UsageError } from "./errors";
import { resolveShowId } from "./workspace";

export const DEFAULT_DELIVERY_PROBE_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RSS_BYTES = 16 * 1024 * 1024;
export const RANGE_PROBE_LIMIT_NOTE =
  "The bytes=0-0 range probe verifies range headers and reachability only; it does not download or verify full audio playback.";

export type EpisodeDeliveryStageName = "episode" | "feed" | "enclosure" | "audio_head" | "audio_range";
export type EpisodeDeliveryStageStatus = "pass" | "fail" | "skip";

export interface EpisodeDeliveryIssue {
  code: string;
  severity: "error";
  stage: EpisodeDeliveryStageName;
  target: string;
  message: string;
  likely_cause: string;
  next_action: string;
}

export interface EpisodeDeliveryStageResult {
  status: EpisodeDeliveryStageStatus;
  summary: string;
  url?: string;
  http_status?: number | null;
  content_range?: string;
  total_bytes?: number;
  skip_reason?: string;
  issue?: EpisodeDeliveryIssue;
}

export interface EpisodeDeliveryProbeRecord {
  path: string;
  method: string;
  status: number;
  content_range?: string;
}

export interface EpisodeDeliveryReport {
  show_id: string;
  episode_id: string;
  guid: string | null;
  episode_status: EpisodeStatus | null;
  expected_feed_url: string | null;
  expected_audio_url: string | null;
  ok: boolean;
  stages: Record<EpisodeDeliveryStageName, EpisodeDeliveryStageResult>;
  issues: EpisodeDeliveryIssue[];
  next_action: string | null;
  notes: string[];
}

export interface CheckTargetOptions {
  show?: string;
  episode?: string;
  delivery?: boolean;
  local?: boolean;
}

export interface ResolvedCheckTarget {
  showId?: string;
  episodeId?: string;
}

export async function resolveCheckTarget(root: string, options: CheckTargetOptions): Promise<ResolvedCheckTarget> {
  const { show, episode, delivery = false, local = false } = options;
  if (local && episode !== undefined) {
    throw new UsageError("--episode cannot be combined with --local");
  }
  if (episode !== undefined) {
    if (!delivery) {
      throw new UsageError("--episode requires --delivery");
    }
    if (!episodeIdPattern.test(episode)) {
      throw new UsageError("Invalid episode ID");
    }
    if (show !== undefined && !showIdPattern.test(show)) {
      throw new UsageError("Invalid show ID");
    }
    try {
      const resolvedShow = await resolveShowId(root, show);
      return { showId: resolvedShow, episodeId: episode };
    } catch (error) {
      if (error instanceof UsageError) {
        throw new UsageError(error.message.replace("specify <show>", "specify --show <show>"));
      }
      throw new UsageError("Could not resolve a single local Show; specify --show <show>");
    }
  }
  if (show !== undefined && !showIdPattern.test(show)) {
    throw new UsageError("Invalid show ID");
  }
  return { showId: show };
}

export interface EpisodeDetailLike {
  show_id: string;
  episode_id: string;
  guid: string;
  status: EpisodeStatus;
}

export interface TargetedDeliveryProbeOptions {
  managementUrl: string;
  adminToken: string;
  checkResult: CheckResult;
  episodeId: string;
  fetchEpisodeDetail?: (origin: string, token: string, showId: string, episodeId: string) => Promise<EpisodeDetailLike>;
  transport?: (url: URL, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxRssBytes?: number;
}

export interface TargetedDeliveryProbeOutcome {
  report: EpisodeDeliveryReport;
  probes: EpisodeDeliveryProbeRecord[];
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status <= 399;
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as { cause?: unknown }).cause;
  const text = `${error.message} ${cause instanceof Error ? cause.message : ""}`;
  return /redirect/i.test(text);
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
}

function safeStatus(status: number): number | null {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function skipStage(reason: string): EpisodeDeliveryStageResult {
  return {
    status: "skip",
    summary: reason,
    skip_reason: reason,
  };
}

function failStage(
  issue: EpisodeDeliveryIssue,
  extra?: { url?: string; http_status?: number | null },
): EpisodeDeliveryStageResult {
  return {
    status: "fail",
    summary: issue.message,
    ...(extra?.url ? { url: extra.url } : {}),
    ...(extra?.http_status !== undefined ? { http_status: extra.http_status } : {}),
    issue,
  };
}

function buildReport(
  base: {
    showId: string;
    episodeId: string;
    guid: string | null;
    episodeStatus: EpisodeStatus | null;
    expectedFeedUrl: string | null;
    expectedAudioUrl: string | null;
  },
  stages: Record<EpisodeDeliveryStageName, EpisodeDeliveryStageResult>,
): EpisodeDeliveryReport {
  const issues: EpisodeDeliveryIssue[] = [];
  for (const name of ["episode", "feed", "enclosure", "audio_head", "audio_range"] as const) {
    const issue = stages[name].issue;
    if (issue) issues.push(issue);
  }
  const ok = issues.length === 0;
  return {
    show_id: base.showId,
    episode_id: base.episodeId,
    guid: base.guid,
    episode_status: base.episodeStatus,
    expected_feed_url: base.expectedFeedUrl,
    expected_audio_url: base.expectedAudioUrl,
    ok,
    stages,
    issues,
    next_action: issues[0]?.next_action ?? null,
    notes: [RANGE_PROBE_LIMIT_NOTE],
  };
}

function validateDeliveryOrigin(rawOrigin: string): URL | null {
  try {
    const origin = new URL(rawOrigin);
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      (origin.protocol !== "https:" &&
        !(origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)))
    ) {
      return null;
    }
    return origin;
  } catch {
    return null;
  }
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; reason: "missing_body" | "too_large" | "invalid_utf8" | "timeout" }> {
  const reader = response.body?.getReader();
  if (!reader) return { ok: false, reason: "missing_body" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (isAbortError(error, signal)) return { ok: false, reason: "timeout" };
    return { ok: false, reason: "invalid_utf8" };
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(combined) };
  } catch {
    return { ok: false, reason: "invalid_utf8" };
  }
}

export async function probeTargetedEpisodeDelivery(
  options: TargetedDeliveryProbeOptions,
): Promise<TargetedDeliveryProbeOutcome> {
  const { checkResult, episodeId } = options;
  const showId = checkResult.show_id;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DELIVERY_PROBE_TIMEOUT_MS;
  const maxRssBytes = options.maxRssBytes ?? DEFAULT_MAX_RSS_BYTES;
  const transport = options.transport ?? ((url: URL, init: RequestInit) => fetch(url, init));
  const fetchEpisode = options.fetchEpisodeDetail ?? (async (origin, token, sId, eId) => {
    const res = await detail(origin, token, sId, eId);
    if (!("episode_id" in res)) throw new Error("Expected episode detail response");
    return res;
  });

  const probes: EpisodeDeliveryProbeRecord[] = [];
  const recheckCmd = `podaerie check --show ${showId} --delivery --episode ${episodeId}`;
  const targetId = `${showId}/${episodeId}`;

  // Stage 1: Fetch authoritative Episode metadata & GUID from management API
  let episodeInfo: EpisodeDetailLike;
  try {
    episodeInfo = await fetchEpisode(options.managementUrl, options.adminToken, showId, episodeId);
  } catch (error) {
    let issue: EpisodeDeliveryIssue;
    if (error instanceof RejectedOperationError && error.status === 404) {
      issue = {
        code: "episode_not_found",
        severity: "error",
        stage: "episode",
        target: targetId,
        message: `Episode ${episodeId} was not found in Show ${showId}.`,
        likely_cause: "The Episode ID does not exist in this Show or has been deleted.",
        next_action: `Run podaerie episode list ${showId} to verify the Episode ID.`,
      };
    } else {
      const guidance = classifyManagementErrorForGuidance(error);
      issue = {
        code: guidance?.category ?? "episode_detail_failed",
        severity: "error",
        stage: "episode",
        target: targetId,
        message: guidance?.message ?? `Could not load authoritative Episode metadata for ${episodeId}.`,
        likely_cause: guidance?.likely_cause ?? "The management API did not return valid Episode details.",
        next_action: guidance?.next_action ?? `Run podaerie doctor and retry ${recheckCmd}.`,
      };
    }
    return {
      probes,
      report: buildReport(
        { showId, episodeId, guid: null, episodeStatus: null, expectedFeedUrl: null, expectedAudioUrl: null },
        {
          episode: failStage(issue),
          feed: skipStage("Skipped because authoritative Episode metadata could not be loaded."),
          enclosure: skipStage("Skipped because authoritative Episode metadata could not be loaded."),
          audio_head: skipStage("Skipped because authoritative Episode metadata could not be loaded."),
          audio_range: skipStage("Skipped because authoritative Episode metadata could not be loaded."),
        },
      ),
    };
  }

  const episodeStage: EpisodeDeliveryStageResult = {
    status: "pass",
    summary: `Loaded authoritative Episode metadata (${episodeInfo.status}).`,
  };

  // Validate delivery origin and paths before issuing any public request
  const origin = validateDeliveryOrigin(checkResult.delivery_base);
  if (!origin) {
    const issue: EpisodeDeliveryIssue = {
      code: "invalid_delivery_origin",
      severity: "error",
      stage: "feed",
      target: targetId,
      message: "Delivery origin in check response is invalid.",
      likely_cause: "The Show delivery origin is not a valid HTTPS origin (or local HTTP test origin).",
      next_action: `Run podaerie check --show ${showId} and verify the configured delivery origin.`,
    };
    return {
      probes,
      report: buildReport(
        {
          showId,
          episodeId,
          guid: episodeInfo.guid,
          episodeStatus: episodeInfo.status,
          expectedFeedUrl: null,
          expectedAudioUrl: null,
        },
        {
          episode: episodeStage,
          feed: failStage(issue),
          enclosure: skipStage("Skipped because the delivery origin is invalid."),
          audio_head: skipStage("Skipped because the delivery origin is invalid."),
          audio_range: skipStage("Skipped because the delivery origin is invalid."),
        },
      ),
    };
  }

  const safePath = new RegExp(
    `^/${showId}/(?:feed\\.xml|e-[0-9abcdefghjkmnpqrstvwxyz]{8}/audio\\.(?:mp3|m4a|aac)|e-[0-9abcdefghjkmnpqrstvwxyz]{8}/covers/[0-9a-f]{64}\\.(?:jpg|png)|covers/[A-Za-z0-9_-]+\\.(?:jpg|png))$`,
  );
  if (checkResult.delivery_paths.some(path => !safePath.test(path))) {
    const issue: EpisodeDeliveryIssue = {
      code: "invalid_delivery_path",
      severity: "error",
      stage: "feed",
      target: targetId,
      message: "Check response contained an invalid public delivery path.",
      likely_cause: "The management check response included an unexpected delivery path format.",
      next_action: `Run podaerie check --show ${showId} and confirm matching CLI and Worker versions.`,
    };
    return {
      probes,
      report: buildReport(
        {
          showId,
          episodeId,
          guid: episodeInfo.guid,
          episodeStatus: episodeInfo.status,
          expectedFeedUrl: null,
          expectedAudioUrl: null,
        },
        {
          episode: episodeStage,
          feed: failStage(issue),
          enclosure: skipStage("Skipped because check returned an invalid delivery path."),
          audio_head: skipStage("Skipped because check returned an invalid delivery path."),
          audio_range: skipStage("Skipped because check returned an invalid delivery path."),
        },
      ),
    };
  }

  const feedPath = checkResult.delivery_paths.find(path => path === `/${showId}/feed.xml`);
  const audioPaths = checkResult.delivery_paths.filter(
    path => path.startsWith(`/${showId}/${episodeId}/`) && Boolean(publicAudioMime(path.slice(1))),
  );

  if (!feedPath) {
    const issue: EpisodeDeliveryIssue = {
      code: "feed_not_advertised",
      severity: "error",
      stage: "feed",
      target: showId,
      message: `No published feed path is advertised for ${showId}.`,
      likely_cause: "The Show is unpublished, stopped, or has not completed initial publication yet.",
      next_action: `Run podaerie show info ${showId} and podaerie check --show ${showId} to inspect publication status.`,
    };
    return {
      probes,
      report: buildReport(
        {
          showId,
          episodeId,
          guid: episodeInfo.guid,
          episodeStatus: episodeInfo.status,
          expectedFeedUrl: null,
          expectedAudioUrl: null,
        },
        {
          episode: episodeStage,
          feed: failStage(issue),
          enclosure: skipStage("Skipped because no published feed path is advertised."),
          audio_head: skipStage("Skipped because no published feed path is advertised."),
          audio_range: skipStage("Skipped because no published feed path is advertised."),
        },
      ),
    };
  }

  const expectedFeedUrl = new URL(feedPath, origin);

  if (audioPaths.length === 0) {
    const issue: EpisodeDeliveryIssue = {
      code: "audio_path_not_advertised",
      severity: "error",
      stage: "enclosure",
      target: targetId,
      message: `No published audio path is advertised for ${episodeId}.`,
      likely_cause:
        "The Episode may be a draft, unpublished, scheduled for future release, or waiting for delivery recovery.",
      next_action: `Run podaerie episode info ${showId} ${episodeId} and podaerie check --show ${showId}. If a publication just completed, wait briefly and recheck.`,
    };
    return {
      probes,
      report: buildReport(
        {
          showId,
          episodeId,
          guid: episodeInfo.guid,
          episodeStatus: episodeInfo.status,
          expectedFeedUrl: expectedFeedUrl.href,
          expectedAudioUrl: null,
        },
        {
          episode: episodeStage,
          feed: skipStage("Skipped because no public audio path is advertised for this Episode."),
          enclosure: failStage(issue),
          audio_head: skipStage("Skipped because no public audio path is advertised for this Episode."),
          audio_range: skipStage("Skipped because no public audio path is advertised for this Episode."),
        },
      ),
    };
  }

  if (audioPaths.length > 1) {
    const issue: EpisodeDeliveryIssue = {
      code: "ambiguous_audio_path",
      severity: "error",
      stage: "enclosure",
      target: targetId,
      message: `Multiple public audio paths are advertised for ${episodeId}.`,
      likely_cause: "An audio format change or recovery may still be in progress.",
      next_action: `Wait briefly and rerun ${recheckCmd}, or run podaerie check --show ${showId}.`,
    };
    return {
      probes,
      report: buildReport(
        {
          showId,
          episodeId,
          guid: episodeInfo.guid,
          episodeStatus: episodeInfo.status,
          expectedFeedUrl: expectedFeedUrl.href,
          expectedAudioUrl: null,
        },
        {
          episode: episodeStage,
          feed: skipStage("Skipped because multiple public audio paths are advertised for this Episode."),
          enclosure: failStage(issue),
          audio_head: skipStage("Skipped because multiple public audio paths are advertised for this Episode."),
          audio_range: skipStage("Skipped because multiple public audio paths are advertised for this Episode."),
        },
      ),
    };
  }

  const audioPath = audioPaths[0]!;
  const expectedAudioUrl = new URL(audioPath, origin);
  const reportBase = {
    showId,
    episodeId,
    guid: episodeInfo.guid,
    episodeStatus: episodeInfo.status,
    expectedFeedUrl: expectedFeedUrl.href,
    expectedAudioUrl: expectedAudioUrl.href,
  };

  // Stage 2: Bounded public RSS fetch (no credentials, reject redirects, finite deadline & size cap)
  let xml = "";
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let feedIssue: EpisodeDeliveryIssue | undefined;
    let feedStatus: number | null | undefined;
    try {
      let response: Response;
      try {
        response = await transport(expectedFeedUrl, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1" },
        });
      } catch (error) {
        if (isAbortError(error, controller.signal)) {
          feedIssue = {
            code: "feed_timeout",
            severity: "error",
            stage: "feed",
            target: expectedFeedUrl.href,
            message: "Fetching the public RSS feed timed out.",
            likely_cause: "The delivery endpoint or network did not respond within the timeout.",
            next_action: `Wait briefly and rerun ${recheckCmd}.`,
          };
        } else if (isRedirectError(error)) {
          feedIssue = {
            code: "feed_redirect",
            severity: "error",
            stage: "feed",
            target: expectedFeedUrl.href,
            message: "Public RSS feed returned an unexpected redirect.",
            likely_cause: "A feed redirect, host transfer, or delivery domain rule is redirecting the feed URL.",
            next_action: `Run podaerie show redirect-status ${showId} and verify the delivery origin before rechecking.`,
          };
        } else {
          feedIssue = {
            code: "feed_unreachable",
            severity: "error",
            stage: "feed",
            target: expectedFeedUrl.href,
            message: "Could not reach the public RSS feed.",
            likely_cause: "The delivery hostname is unreachable, misconfigured, or experiencing a temporary network failure.",
            next_action: `Verify the delivery origin and network connectivity, then rerun ${recheckCmd}.`,
          };
        }
        return {
          probes,
          report: buildReport(reportBase, {
            episode: episodeStage,
            feed: failStage(feedIssue, { url: expectedFeedUrl.href, http_status: null }),
            enclosure: skipStage("Skipped because fetching the public RSS feed failed."),
            audio_head: skipStage("Skipped because fetching the public RSS feed failed."),
            audio_range: skipStage("Skipped because fetching the public RSS feed failed."),
          }),
        };
      }

      feedStatus = safeStatus(response.status);
      if (response.type === "opaqueredirect" || isRedirectStatus(response.status)) {
        await response.body?.cancel().catch(() => {});
        feedIssue = {
          code: "feed_redirect",
          severity: "error",
          stage: "feed",
          target: expectedFeedUrl.href,
          message: `Public RSS feed returned an unexpected redirect${feedStatus ? ` (HTTP ${feedStatus})` : ""}.`,
          likely_cause: "A feed redirect, host transfer, or delivery domain rule is redirecting the feed URL.",
          next_action: `Run podaerie show redirect-status ${showId} and verify the delivery origin before rechecking.`,
        };
      } else if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        feedIssue = {
          code: "feed_http_error",
          severity: "error",
          stage: "feed",
          target: expectedFeedUrl.href,
          message: `Public RSS feed returned HTTP ${feedStatus ?? "error"}.`,
          likely_cause: "The feed has not propagated yet, was withdrawn, or the delivery endpoint returned an error.",
          next_action: `If publication just completed, wait briefly for cache propagation and rerun ${recheckCmd}; otherwise run podaerie check --show ${showId}.`,
        };
      } else {
        const body = await readBoundedText(response, maxRssBytes, controller.signal);
        if (!body.ok) {
          if (body.reason === "too_large") {
            feedIssue = {
              code: "feed_too_large",
              severity: "error",
              stage: "feed",
              target: expectedFeedUrl.href,
              message: `Public RSS feed exceeded the maximum allowed size (${maxRssBytes} bytes).`,
              likely_cause: "The delivery endpoint served an unexpectedly large response instead of a bounded podcast RSS feed.",
              next_action: `Verify the delivery origin and inspect the published feed for ${showId}.`,
            };
          } else if (body.reason === "timeout") {
            feedIssue = {
              code: "feed_timeout",
              severity: "error",
              stage: "feed",
              target: expectedFeedUrl.href,
              message: "Reading the public RSS feed timed out.",
              likely_cause: "The delivery endpoint or network stalled while streaming the RSS feed.",
              next_action: `Wait briefly and rerun ${recheckCmd}.`,
            };
          } else {
            feedIssue = {
              code: "feed_invalid",
              severity: "error",
              stage: "feed",
              target: expectedFeedUrl.href,
              message: "Public RSS feed is not valid UTF-8 RSS XML.",
              likely_cause: "The delivery endpoint served empty, truncated, or malformed content.",
              next_action: `Wait briefly if a feed update is in flight, then rerun ${recheckCmd}.`,
            };
          }
        } else {
          xml = body.text;
        }
      }
    } finally {
      clearTimeout(timer);
    }

    if (feedIssue) {
      return {
        probes,
        report: buildReport(reportBase, {
          episode: episodeStage,
          feed: failStage(feedIssue, { url: expectedFeedUrl.href, http_status: feedStatus ?? null }),
          enclosure: skipStage("Skipped because the public RSS feed could not be verified."),
          audio_head: skipStage("Skipped because the public RSS feed could not be verified."),
          audio_range: skipStage("Skipped because the public RSS feed could not be verified."),
        }),
      };
    }
  }

  // Parse RSS using domain feed inspection
  let inspection;
  try {
    inspection = inspectTargetFeedEpisode(xml, episodeInfo.guid, expectedAudioUrl.href);
  } catch {
    const issue: EpisodeDeliveryIssue = {
      code: "feed_invalid",
      severity: "error",
      stage: "feed",
      target: expectedFeedUrl.href,
      message: "Public RSS feed is not valid RSS XML.",
      likely_cause: "The delivery endpoint served non-RSS content, disallowed DOCTYPE markup, or malformed XML.",
      next_action: `Wait briefly if a feed update is in flight, then rerun ${recheckCmd} or inspect delivery configuration.`,
    };
    return {
      probes,
      report: buildReport(reportBase, {
        episode: episodeStage,
        feed: failStage(issue, { url: expectedFeedUrl.href, http_status: 200 }),
        enclosure: skipStage("Skipped because the public RSS feed is invalid XML."),
        audio_head: skipStage("Skipped because the public RSS feed is invalid XML."),
        audio_range: skipStage("Skipped because the public RSS feed is invalid XML."),
      }),
    };
  }

  probes.push({ path: feedPath, method: "GET", status: 200 });
  const feedStage: EpisodeDeliveryStageResult = {
    status: "pass",
    url: expectedFeedUrl.href,
    http_status: 200,
    summary: `Fetched and parsed public RSS feed (HTTP 200, ${inspection.item_count} ${inspection.item_count === 1 ? "item" : "items"}).`,
  };

  // Stage 3: Verify target GUID and expected enclosure URL on the same RSS item
  if (inspection.status === "episode_not_in_feed") {
    const issue: EpisodeDeliveryIssue = {
      code: "episode_not_in_feed",
      severity: "error",
      stage: "enclosure",
      target: targetId,
      message: `Episode ${episodeId} was not found in the public RSS feed by its authoritative GUID.`,
      likely_cause:
        "A recent publication or edit may still be propagating through cache, or the Episode is not included in the live feed.",
      next_action: `Wait briefly for cache propagation and rerun ${recheckCmd}, or run podaerie episode info ${showId} ${episodeId}.`,
    };
    return {
      probes,
      report: buildReport(reportBase, {
        episode: episodeStage,
        feed: feedStage,
        enclosure: failStage(issue, { url: expectedAudioUrl.href }),
        audio_head: skipStage("Skipped because the target Episode was not found in RSS."),
        audio_range: skipStage("Skipped because the target Episode was not found in RSS."),
      }),
    };
  }

  if (inspection.status === "enclosure_mismatch") {
    const message = inspection.duplicate_guid
      ? `The public RSS feed contains multiple items with the authoritative GUID for ${episodeId}.`
      : inspection.has_enclosure
        ? `The RSS item for ${episodeId} advertises a different enclosure URL than expected.`
        : `The RSS item for ${episodeId} is missing an enclosure URL.`;
    const issue: EpisodeDeliveryIssue = {
      code: "enclosure_mismatch",
      severity: "error",
      stage: "enclosure",
      target: expectedAudioUrl.href,
      message,
      likely_cause:
        "A cached feed may still reference an older audio format after replacement, or the live RSS item does not match the advertised audio path.",
      next_action: `Wait briefly for cache propagation and rerun ${recheckCmd}; if the mismatch persists, run podaerie check --show ${showId} and podaerie recover ${showId} --episode ${episodeId}.`,
    };
    return {
      probes,
      report: buildReport(reportBase, {
        episode: episodeStage,
        feed: feedStage,
        enclosure: failStage(issue, { url: expectedAudioUrl.href }),
        audio_head: skipStage("Skipped because the RSS enclosure URL did not match the advertised audio path."),
        audio_range: skipStage("Skipped because the RSS enclosure URL did not match the advertised audio path."),
      }),
    };
  }

  const enclosureStage: EpisodeDeliveryStageResult = {
    status: "pass",
    url: expectedAudioUrl.href,
    summary: "Matched target GUID and advertised enclosure URL in RSS.",
  };

  // Stage 4: Targeted audio HEAD probe (only the expected URL, no credentials, reject redirects)
  let headStage: EpisodeDeliveryStageResult;
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let headIssue: EpisodeDeliveryIssue | undefined;
    let headStatus: number | null = null;
    try {
      let response: Response;
      try {
        response = await transport(expectedAudioUrl, {
          method: "HEAD",
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (error) {
        if (isAbortError(error, controller.signal)) {
          headIssue = {
            code: "audio_head_timeout",
            severity: "error",
            stage: "audio_head",
            target: expectedAudioUrl.href,
            message: "Target audio HEAD probe timed out.",
            likely_cause: "The delivery endpoint or network did not respond within the timeout.",
            next_action: `Wait briefly and rerun ${recheckCmd}.`,
          };
        } else if (isRedirectError(error)) {
          headIssue = {
            code: "audio_head_redirect",
            severity: "error",
            stage: "audio_head",
            target: expectedAudioUrl.href,
            message: "Target audio HEAD probe returned an unexpected redirect.",
            likely_cause: "The delivery domain or proxy redirected the public audio URL.",
            next_action: `Inspect delivery domain routing and rerun ${recheckCmd}.`,
          };
        } else {
          headIssue = {
            code: "audio_head_unreachable",
            severity: "error",
            stage: "audio_head",
            target: expectedAudioUrl.href,
            message: "Could not reach the target audio URL for HEAD.",
            likely_cause: "The delivery endpoint is unreachable or experienced a temporary network error.",
            next_action: `Wait briefly and rerun ${recheckCmd}.`,
          };
        }
        return {
          probes,
          report: buildReport(reportBase, {
            episode: episodeStage,
            feed: feedStage,
            enclosure: enclosureStage,
            audio_head: failStage(headIssue, { url: expectedAudioUrl.href, http_status: null }),
            audio_range: skipStage("Skipped because target audio HEAD failed."),
          }),
        };
      }

      headStatus = safeStatus(response.status);
      await response.body?.cancel().catch(() => {});

      if (response.type === "opaqueredirect" || isRedirectStatus(response.status)) {
        headIssue = {
          code: "audio_head_redirect",
          severity: "error",
          stage: "audio_head",
          target: expectedAudioUrl.href,
          message: `Target audio HEAD probe returned an unexpected redirect${headStatus ? ` (HTTP ${headStatus})` : ""}.`,
          likely_cause: "The delivery domain or proxy redirected the public audio URL.",
          next_action: `Inspect delivery domain routing and rerun ${recheckCmd}.`,
        };
      } else if (!response.ok) {
        headIssue = {
          code: "audio_head_failed",
          severity: "error",
          stage: "audio_head",
          target: expectedAudioUrl.href,
          message: `Target audio HEAD probe returned HTTP ${headStatus ?? "error"}.`,
          likely_cause: "The public audio object is missing, not yet propagated, or the delivery endpoint returned an error.",
          next_action: `Wait briefly if publication just completed and rerun ${recheckCmd}; otherwise run podaerie check --show ${showId} and podaerie recover ${showId} --episode ${episodeId}.`,
        };
      }
    } finally {
      clearTimeout(timer);
    }

    if (headIssue) {
      return {
        probes,
        report: buildReport(reportBase, {
          episode: episodeStage,
          feed: feedStage,
          enclosure: enclosureStage,
          audio_head: failStage(headIssue, { url: expectedAudioUrl.href, http_status: headStatus }),
          audio_range: skipStage("Skipped because target audio HEAD failed."),
        }),
      };
    }

    probes.push({ path: audioPath, method: "HEAD", status: headStatus ?? 200 });
    headStage = {
      status: "pass",
      url: expectedAudioUrl.href,
      http_status: headStatus ?? 200,
      summary: `Audio HEAD returned HTTP ${headStatus ?? 200}.`,
    };
  }

  // Stage 5: Targeted audio range probe (GET bytes=0-0, require HTTP 206 + positive total length, cancel body promptly)
  let rangeStage: EpisodeDeliveryStageResult;
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let rangeIssue: EpisodeDeliveryIssue | undefined;
    let rangeStatus: number | null = null;
    let validContentRange: string | undefined;
    let totalBytes: number | undefined;
    try {
      let response: Response;
      try {
        response = await transport(expectedAudioUrl, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (error) {
        if (isAbortError(error, controller.signal)) {
          rangeIssue = {
            code: "audio_range_timeout",
            severity: "error",
            stage: "audio_range",
            target: expectedAudioUrl.href,
            message: "Target audio range probe timed out.",
            likely_cause: "The delivery endpoint or network did not respond within the timeout.",
            next_action: `Wait briefly and rerun ${recheckCmd}.`,
          };
        } else if (isRedirectError(error)) {
          rangeIssue = {
            code: "audio_range_redirect",
            severity: "error",
            stage: "audio_range",
            target: expectedAudioUrl.href,
            message: "Target audio range probe returned an unexpected redirect.",
            likely_cause: "The delivery domain or proxy redirected the public audio URL.",
            next_action: `Inspect delivery domain routing and rerun ${recheckCmd}.`,
          };
        } else {
          rangeIssue = {
            code: "audio_range_unreachable",
            severity: "error",
            stage: "audio_range",
            target: expectedAudioUrl.href,
            message: "Could not reach the target audio URL for range probe.",
            likely_cause: "The delivery endpoint is unreachable or experienced a temporary network error.",
            next_action: `Wait briefly and rerun ${recheckCmd}.`,
          };
        }
        return {
          probes,
          report: buildReport(reportBase, {
            episode: episodeStage,
            feed: feedStage,
            enclosure: enclosureStage,
            audio_head: headStage,
            audio_range: failStage(rangeIssue, { url: expectedAudioUrl.href, http_status: null }),
          }),
        };
      }

      rangeStatus = safeStatus(response.status);
      const rawContentRange = response.headers.get("Content-Range") ?? "";
      await response.body?.cancel().catch(() => {});

      if (response.type === "opaqueredirect" || isRedirectStatus(response.status)) {
        rangeIssue = {
          code: "audio_range_redirect",
          severity: "error",
          stage: "audio_range",
          target: expectedAudioUrl.href,
          message: `Target audio range probe returned an unexpected redirect${rangeStatus ? ` (HTTP ${rangeStatus})` : ""}.`,
          likely_cause: "The delivery domain or proxy redirected the public audio URL.",
          next_action: `Inspect delivery domain routing and rerun ${recheckCmd}.`,
        };
      } else if (response.status !== 206) {
        rangeIssue = {
          code: "audio_range_failed",
          severity: "error",
          stage: "audio_range",
          target: expectedAudioUrl.href,
          message: `Target audio range probe returned HTTP ${rangeStatus ?? "error"} instead of HTTP 206.`,
          likely_cause: "The delivery endpoint did not honor Range: bytes=0-0 or the audio object is unavailable.",
          next_action: `Wait briefly and rerun ${recheckCmd}; verify delivery caching and range support if this persists.`,
        };
      } else {
        const rangeMatch = /^bytes 0-0\/([1-9]\d*)$/.exec(rawContentRange);
        const parsedTotal = rangeMatch ? Number(rangeMatch[1]) : null;
        if (!rangeMatch || parsedTotal === null || !Number.isSafeInteger(parsedTotal) || parsedTotal <= 0) {
          rangeIssue = {
            code: "audio_range_invalid",
            severity: "error",
            stage: "audio_range",
            target: expectedAudioUrl.href,
            message: "Target audio range probe returned HTTP 206 with an invalid or non-positive Content-Range.",
            likely_cause: "The delivery endpoint returned an unexpected, missing, or zero-length Content-Range header for bytes=0-0.",
            next_action: `Wait briefly and rerun ${recheckCmd}; inspect delivery caching and the uploaded audio file if this persists.`,
          };
        } else {
          validContentRange = rangeMatch[0];
          totalBytes = parsedTotal;
        }
      }
    } finally {
      clearTimeout(timer);
    }

    if (rangeIssue) {
      return {
        probes,
        report: buildReport(reportBase, {
          episode: episodeStage,
          feed: feedStage,
          enclosure: enclosureStage,
          audio_head: headStage,
          audio_range: failStage(rangeIssue, { url: expectedAudioUrl.href, http_status: rangeStatus }),
        }),
      };
    }

    probes.push({ path: audioPath, method: "GET", status: 206, content_range: validContentRange });
    rangeStage = {
      status: "pass",
      url: expectedAudioUrl.href,
      http_status: 206,
      content_range: validContentRange,
      total_bytes: totalBytes,
      summary: `Audio range probe returned HTTP 206 (${validContentRange}).`,
    };
  }

  return {
    probes,
    report: buildReport(reportBase, {
      episode: episodeStage,
      feed: feedStage,
      enclosure: enclosureStage,
      audio_head: headStage,
      audio_range: rangeStage,
    }),
  };
}

export function renderEpisodeDeliveryText(report: EpisodeDeliveryReport): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];

  stdout.push(`Episode delivery target: ${report.show_id} / ${report.episode_id}`);
  if (report.guid) stdout.push(`GUID: ${report.guid}`);
  if (report.expected_audio_url) stdout.push(`Expected audio URL: ${report.expected_audio_url}`);

  for (const name of ["episode", "feed", "enclosure", "audio_head", "audio_range"] as const) {
    const stage = report.stages[name];
    const badge = stage.status === "pass" ? "PASS" : stage.status === "fail" ? "FAIL" : "SKIP";
    stdout.push(`  [${badge}] ${name}: ${stage.summary}`);
  }

  for (const note of report.notes) {
    stdout.push(`Note: ${note}`);
  }

  for (const issue of report.issues) {
    stderr.push(`${issue.code} (${issue.stage}): ${issue.message}`);
    stderr.push(`  Likely cause: ${issue.likely_cause}`);
    stderr.push(`  Next: ${issue.next_action}`);
  }

  return { stdout, stderr };
}
