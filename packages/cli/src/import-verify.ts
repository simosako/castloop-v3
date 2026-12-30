import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readVerificationFeed, showIdPattern, type VerificationFeed, type VerificationFeedItem } from "@castloop/domain";
import { fetchCheck } from "./api";
import { credentialsDirectory, feedUrlFor, readConfig, readSecrets, resolveDeliveryBase } from "./config";
import { limits, publicResponse } from "./download";
import { UsageError } from "./errors";
import { fileExists } from "./fs";
import { resolveShowId } from "./workspace";

export interface ImportInventoryRef {
  show_id: string;
  source?: string;
  items: {
    position: number;
    episode_id: string;
    guid: string;
    is_permalink: boolean;
    audio?: { path: string; sha256: string; size: number };
  }[];
}

export interface VerifyIssue {
  severity: "error" | "warning" | "info";
  code: string;
  guid?: string;
  message: string;
}

export interface RangeProbeResult {
  guid: string;
  url: string;
  head_status: number | null;
  range_status: number | null;
  content_range: string | null;
  content_length: number | null;
  ok: boolean;
  error?: string;
}

export interface FeedComparisonResult {
  counts: { old: number; new: number; matched: boolean };
  guids: {
    matched: number;
    missing: string[];
    extra: string[];
    permalink_mismatches: { guid: string; old_permalink: boolean; new_permalink: boolean }[];
  };
  dates: {
    matched: number;
    mismatches: { guid: string; old_pub_date: string | null; new_pub_date: string | null }[];
  };
  enclosures: {
    matched: number;
    size_mismatches: { guid: string; old_length: number | null; new_length: number | null; expected_length: number | null }[];
    type_mismatches: { guid: string; old_type: string | null; new_type: string | null }[];
  };
  issues: VerifyIssue[];
}

export interface VerifyOptions {
  show?: string;
  old?: string;
  new?: string;
  sample?: string;
  json?: boolean;
}

export interface VerifyReport extends FeedComparisonResult {
  version: 1;
  stage: "import.verify";
  show_id: string | null;
  old_source: string;
  new_url: string;
  range_probes: RangeProbeResult[];
  passed: boolean;
  exit_code: number;
}

function canonicalAudioMime(mime?: string): string | null {
  if (!mime) return null;
  const normalized = mime.split(";")[0]!.trim().toLowerCase();
  if (normalized === "audio/mp3" || normalized === "audio/mpeg3" || normalized === "audio/x-mpeg-3") return "audio/mpeg";
  if (normalized === "audio/x-m4a" || normalized === "audio/m4a" || normalized === "audio/mp4a-latm") return "audio/mp4";
  if (normalized === "audio/aacp" || normalized === "audio/x-aac") return "audio/aac";
  return normalized;
}

export function selectSampleIndices(total: number, sampleCount: number): number[] {
  if (total <= 0 || sampleCount <= 0) return [];
  if (sampleCount >= total) return Array.from({ length: total }, (_, i) => i);
  if (sampleCount === 1) return [0];
  const indices = new Set<number>();
  for (let i = 0; i < sampleCount; i++) {
    indices.add(Math.round((i * (total - 1)) / (sampleCount - 1)));
  }
  return [...indices].sort((a, b) => a - b);
}

export function compareFeeds(
  oldFeed: VerificationFeed,
  newFeed: VerificationFeed,
  inventory?: ImportInventoryRef | null,
): FeedComparisonResult {
  const issues: VerifyIssue[] = [];
  const countsMatched = oldFeed.items.length === newFeed.items.length;
  if (!countsMatched) {
    issues.push({
      severity: "error",
      code: "episode_count_mismatch",
      message: `Episode count differs: old feed has ${oldFeed.items.length}, new feed has ${newFeed.items.length}`,
    });
  }

  const inventoryByPos = new Map<number, ImportInventoryRef["items"][number]>();
  if (inventory) {
    for (const item of inventory.items) inventoryByPos.set(item.position, item);
  }

  const oldByGuid = new Map<string, { item: VerificationFeedItem; guid: string; is_permalink: boolean; inventorySize: number | null }>();
  for (const item of oldFeed.items) {
    const inv = inventoryByPos.get(item.position);
    const guid = item.guid ?? inv?.guid;
    if (!guid) {
      issues.push({
        severity: "error",
        code: "old_guid_missing",
        message: `Old RSS item #${item.position} has no <guid> and no saved import inventory mapping`,
      });
      continue;
    }
    const is_permalink = item.guid ? item.is_permalink : (inv?.is_permalink ?? false);
    if (oldByGuid.has(guid)) {
      issues.push({ severity: "error", code: "old_duplicate_guid", guid, message: `Duplicate GUID in old feed: ${guid}` });
      continue;
    }
    oldByGuid.set(guid, { item, guid, is_permalink, inventorySize: inv?.audio?.size ?? null });
  }

  const newByGuid = new Map<string, VerificationFeedItem>();
  for (const item of newFeed.items) {
    if (!item.guid) {
      issues.push({
        severity: "error",
        code: "new_guid_missing",
        message: `New RSS item #${item.position} is missing <guid>`,
      });
      continue;
    }
    if (newByGuid.has(item.guid)) {
      issues.push({ severity: "error", code: "new_duplicate_guid", guid: item.guid, message: `Duplicate GUID in new feed: ${item.guid}` });
      continue;
    }
    newByGuid.set(item.guid, item);
  }

  const missing: string[] = [];
  const extra: string[] = [];
  const permalinkMismatches: FeedComparisonResult["guids"]["permalink_mismatches"] = [];
  const dateMismatches: FeedComparisonResult["dates"]["mismatches"] = [];
  const sizeMismatches: FeedComparisonResult["enclosures"]["size_mismatches"] = [];
  const typeMismatches: FeedComparisonResult["enclosures"]["type_mismatches"] = [];

  let guidsMatched = 0;
  let datesMatched = 0;
  let enclosuresMatched = 0;

  for (const [guid, oldEntry] of oldByGuid) {
    const newItem = newByGuid.get(guid);
    if (!newItem) {
      missing.push(guid);
      issues.push({ severity: "error", code: "guid_missing", guid, message: `GUID missing from new feed: ${guid}` });
      continue;
    }
    guidsMatched++;

    if (oldEntry.is_permalink !== newItem.is_permalink) {
      permalinkMismatches.push({ guid, old_permalink: oldEntry.is_permalink, new_permalink: newItem.is_permalink });
      issues.push({
        severity: "error",
        code: "permalink_mismatch",
        guid,
        message: `isPermaLink differs for ${guid}: old=${oldEntry.is_permalink}, new=${newItem.is_permalink}`,
      });
    }

    const oldSec = oldEntry.item.pub_date_ms !== null ? Math.floor(oldEntry.item.pub_date_ms / 1000) : null;
    const newSec = newItem.pub_date_ms !== null ? Math.floor(newItem.pub_date_ms / 1000) : null;
    if (oldSec !== null && newSec !== null && oldSec === newSec) {
      datesMatched++;
    } else if (oldSec === null && newSec !== null) {
      datesMatched++;
      issues.push({
        severity: "info",
        code: "old_pubdate_missing",
        guid,
        message: `Old feed lacked a parseable pubDate for ${guid}; new feed has ${newItem.pub_date_raw}`,
      });
    } else {
      dateMismatches.push({
        guid,
        old_pub_date: oldEntry.item.pub_date_raw ?? null,
        new_pub_date: newItem.pub_date_raw ?? null,
      });
      issues.push({
        severity: "error",
        code: "pubdate_mismatch",
        guid,
        message: `pubDate mismatch for ${guid}: old="${oldEntry.item.pub_date_raw ?? "(missing)"}", new="${newItem.pub_date_raw ?? "(missing)"}"`,
      });
    }

    let enclosureOk = true;
    const oldMime = canonicalAudioMime(oldEntry.item.enclosure.type);
    const newMime = canonicalAudioMime(newItem.enclosure.type);
    if (oldMime && newMime && oldMime !== newMime) {
      enclosureOk = false;
      typeMismatches.push({ guid, old_type: oldEntry.item.enclosure.type ?? null, new_type: newItem.enclosure.type ?? null });
      issues.push({
        severity: "error",
        code: "enclosure_type_mismatch",
        guid,
        message: `Enclosure MIME mismatch for ${guid}: old="${oldEntry.item.enclosure.type}", new="${newItem.enclosure.type}"`,
      });
    } else if (oldEntry.item.enclosure.type && newItem.enclosure.type &&
        oldEntry.item.enclosure.type.toLowerCase() !== newItem.enclosure.type.toLowerCase()) {
      issues.push({
        severity: "info",
        code: "enclosure_type_normalized",
        guid,
        message: `Enclosure MIME normalized for ${guid}: "${oldEntry.item.enclosure.type}" -> "${newItem.enclosure.type}"`,
      });
    }

    const oldLen = oldEntry.item.enclosure.length;
    const newLen = newItem.enclosure.length;
    const invLen = oldEntry.inventorySize;
    if (newLen === null || newLen <= 0) {
      enclosureOk = false;
      sizeMismatches.push({ guid, old_length: oldLen, new_length: newLen, expected_length: invLen ?? oldLen });
      issues.push({
        severity: "error",
        code: "enclosure_size_missing",
        guid,
        message: `New feed enclosure length is missing or invalid for ${guid}`,
      });
    } else if (invLen !== null) {
      if (newLen !== invLen) {
        enclosureOk = false;
        sizeMismatches.push({ guid, old_length: oldLen, new_length: newLen, expected_length: invLen });
        issues.push({
          severity: "error",
          code: "enclosure_size_mismatch",
          guid,
          message: `New feed enclosure length (${newLen}) does not match verified imported audio size (${invLen}) for ${guid}`,
        });
      } else if (oldLen !== null && oldLen > 0 && oldLen !== newLen) {
        issues.push({
          severity: "warning",
          code: "old_enclosure_length_stale",
          guid,
          message: `Old feed declared length=${oldLen} for ${guid}, while actual verified audio and new feed are ${newLen} bytes`,
        });
      }
    } else if (oldLen !== null && oldLen > 0 && oldLen !== newLen) {
      enclosureOk = false;
      sizeMismatches.push({ guid, old_length: oldLen, new_length: newLen, expected_length: oldLen });
      issues.push({
        severity: "error",
        code: "enclosure_size_mismatch",
        guid,
        message: `Enclosure length mismatch for ${guid}: old=${oldLen}, new=${newLen}`,
      });
    }

    if (enclosureOk) enclosuresMatched++;
  }

  for (const guid of newByGuid.keys()) {
    if (!oldByGuid.has(guid)) {
      extra.push(guid);
      issues.push({ severity: "error", code: "guid_extra", guid, message: `Unexpected extra GUID in new feed: ${guid}` });
    }
  }

  return {
    counts: { old: oldFeed.items.length, new: newFeed.items.length, matched: countsMatched },
    guids: { matched: guidsMatched, missing, extra, permalink_mismatches: permalinkMismatches },
    dates: { matched: datesMatched, mismatches: dateMismatches },
    enclosures: { matched: enclosuresMatched, size_mismatches: sizeMismatches, type_mismatches: typeMismatches },
    issues,
  };
}

function isLocalHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch { return false; }
}

async function fetchFeedText(source: string, transport: typeof fetch = fetch): Promise<string> {
  if (!/^https?:\/\//i.test(source)) {
    const bytes = await readFile(source);
    if (bytes.length > limits.rss) throw new UsageError("RSS file exceeds 16 MiB");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const response = isLocalHttpUrl(source)
    ? await transport(source, { signal: AbortSignal.timeout(30_000) })
    : (transport === fetch ? await publicResponse(source) : await transport(source, { signal: AbortSignal.timeout(30_000) }));
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Failed to fetch RSS from ${source} (HTTP ${response.status})`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limits.rss) throw new UsageError(`RSS from ${source} exceeds 16 MiB`);
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

async function probeEnclosureRange(item: VerificationFeedItem, transport: typeof fetch = fetch): Promise<RangeProbeResult> {
  const guid = item.guid ?? `#${item.position}`;
  const url = item.enclosure.url ?? "";
  if (!url || !URL.canParse(url)) {
    return { guid, url, head_status: null, range_status: null, content_range: null, content_length: null, ok: false, error: "Missing or invalid enclosure URL" };
  }
  try {
    const headRes = await transport(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
    const headStatus = headRes.status;
    const rawLen = headRes.headers.get("content-length");
    const contentLength = rawLen && /^\d+$/.test(rawLen) ? Number(rawLen) : null;
    await headRes.body?.cancel();
    if (!headRes.ok) {
      return { guid, url, head_status: headStatus, range_status: null, content_range: null, content_length: contentLength, ok: false, error: `HEAD returned HTTP ${headStatus}` };
    }
    if (item.enclosure.length !== null && contentLength !== null && contentLength !== item.enclosure.length) {
      return {
        guid, url, head_status: headStatus, range_status: null, content_range: null, content_length: contentLength, ok: false,
        error: `HEAD Content-Length (${contentLength}) differs from RSS enclosure length (${item.enclosure.length})`,
      };
    }

    const rangeRes = await transport(url, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(30_000) });
    const rangeStatus = rangeRes.status;
    const contentRange = rangeRes.headers.get("content-range");
    await rangeRes.body?.cancel();
    const match = contentRange ? /^bytes 0-0\/(\d+)$/.exec(contentRange) : null;
    if (rangeStatus !== 206 || !match) {
      return {
        guid, url, head_status: headStatus, range_status: rangeStatus, content_range: contentRange, content_length: contentLength, ok: false,
        error: `Range probe returned HTTP ${rangeStatus} with Content-Range "${contentRange ?? "absent"}"`,
      };
    }
    const rangeTotal = Number(match[1]);
    if (item.enclosure.length !== null && rangeTotal !== item.enclosure.length) {
      return {
        guid, url, head_status: headStatus, range_status: rangeStatus, content_range: contentRange, content_length: contentLength, ok: false,
        error: `Range total (${rangeTotal}) differs from RSS enclosure length (${item.enclosure.length})`,
      };
    }
    return { guid, url, head_status: headStatus, range_status: rangeStatus, content_range: contentRange, content_length: contentLength, ok: true };
  } catch (error) {
    return {
      guid, url, head_status: null, range_status: null, content_range: null, content_length: null, ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseSampleOption(raw: string | undefined): number {
  if (raw === undefined) return 3;
  if (raw.trim().toLowerCase() === "all") return Number.MAX_SAFE_INTEGER;
  if (!/^\d+$/.test(raw.trim())) throw new UsageError("--sample must be a non-negative integer or 'all'");
  return Number(raw.trim());
}

export async function runImportVerify(
  root: string,
  explicitShow: string | undefined,
  options: VerifyOptions,
  transport: typeof fetch = fetch,
): Promise<VerifyReport> {
  const sampleCount = parseSampleOption(options.sample);
  let inventory: ImportInventoryRef | null = null;
  const invPath = join(root, ".castloop", "import", "inventory.json");
  if (await fileExists(invPath)) {
    try {
      const parsed = JSON.parse(await readFile(invPath, "utf8")) as ImportInventoryRef;
      if (parsed && typeof parsed.show_id === "string" && showIdPattern.test(parsed.show_id) && Array.isArray(parsed.items)) {
        inventory = parsed;
      }
    } catch { /* Ignore malformed optional inventory when --old/--new are explicit. */ }
  }

  let showId: string | null = explicitShow ?? options.show ?? inventory?.show_id ?? null;
  if (showId !== null && !showIdPattern.test(showId)) throw new UsageError("Invalid show ID");
  if (showId === null && !options.new) {
    showId = await resolveShowId(root);
  }

  const oldSource = options.old ?? join(root, ".castloop", "import", "source.xml");
  if (!options.old && !(await fileExists(oldSource))) {
    throw new UsageError("No saved import RSS at .castloop/import/source.xml; pass --old <path-or-url>");
  }

  let newUrl = options.new;
  if (!newUrl) {
    if (!showId) throw new UsageError("Specify <show> or --new <url>");
    let deliveryBase: string | undefined;
    try {
      const config = await readConfig(root);
      const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
      if (config.management_url && secrets.admin_token) {
        const checked = await fetchCheck(config.management_url, secrets.admin_token, showId);
        deliveryBase = checked.delivery_base;
      } else {
        deliveryBase = await resolveDeliveryBase(root, config);
      }
    } catch {
      deliveryBase = await resolveDeliveryBase(root);
    }
    if (!deliveryBase) {
      throw new UsageError("Cannot determine delivery feed URL; configure delivery_base or pass --new <url>");
    }
    newUrl = feedUrlFor(deliveryBase, showId)!;
  }

  const oldXml = await fetchFeedText(oldSource, transport);
  const newXml = await fetchFeedText(newUrl, transport);
  const oldFeed = readVerificationFeed(oldXml);
  const newFeed = readVerificationFeed(newXml);
  const useInventory = !options.old ? inventory : null;
  const comparison = compareFeeds(oldFeed, newFeed, useInventory);

  const probeIndices = selectSampleIndices(newFeed.items.length, sampleCount);
  const rangeProbes: RangeProbeResult[] = [];
  let probeFailed = false;
  for (const idx of probeIndices) {
    const probe = await probeEnclosureRange(newFeed.items[idx]!, transport);
    rangeProbes.push(probe);
    if (!probe.ok) {
      probeFailed = true;
      comparison.issues.push({
        severity: "error",
        code: "range_probe_failed",
        guid: probe.guid,
        message: `HTTP 206 Range probe failed for ${probe.url || probe.guid}: ${probe.error}`,
      });
    }
  }

  const hasParityErrors = comparison.issues.some(i => i.severity === "error" && i.code !== "range_probe_failed");
  const passed = !hasParityErrors && !probeFailed;
  const exit_code = passed ? 0 : probeFailed && !hasParityErrors ? 1 : 2;

  return {
    version: 1,
    stage: "import.verify",
    show_id: showId,
    old_source: oldSource,
    new_url: newUrl,
    ...comparison,
    range_probes: rangeProbes,
    passed,
    exit_code,
  };
}

export async function verifyImportCommand(explicitShow: string | undefined, options: VerifyOptions): Promise<void> {
  try {
    const report = await runImportVerify(process.cwd(), explicitShow, options);
    process.exitCode = report.exit_code;
    if (options.json) {
      console.log(JSON.stringify(report));
      return;
    }
    console.log(`Old RSS: ${report.old_source}`);
    console.log(`New RSS: ${report.new_url}`);
    console.log(`Episodes: old=${report.counts.old}, new=${report.counts.new} (${report.counts.matched ? "OK" : "MISMATCH"})`);
    console.log(`GUIDs: ${report.guids.matched}/${report.counts.old} matched, ${report.guids.missing.length} missing, ${report.guids.extra.length} extra, ${report.guids.permalink_mismatches.length} permalink mismatches`);
    console.log(`Dates: ${report.dates.matched}/${report.guids.matched} matched, ${report.dates.mismatches.length} mismatches`);
    console.log(`Enclosures: ${report.enclosures.matched}/${report.guids.matched} matched, ${report.enclosures.size_mismatches.length} size mismatches, ${report.enclosures.type_mismatches.length} type mismatches`);
    if (report.range_probes.length) {
      const okCount = report.range_probes.filter(p => p.ok).length;
      console.log(`HTTP 206 Range probes: ${okCount}/${report.range_probes.length} passed`);
      for (const probe of report.range_probes) {
        console.log(`  ${probe.ok ? "OK" : "FAIL"} ${probe.guid} HEAD=${probe.head_status ?? "-"} Range=${probe.range_status ?? "-"} ${probe.content_range ?? probe.error ?? ""}`);
      }
    }
    for (const issue of report.issues) {
      if (issue.severity === "error") console.error(`ERROR [${issue.code}] ${issue.message}`);
      else console.log(`${issue.severity.toUpperCase()} [${issue.code}] ${issue.message}`);
    }
    console.log(report.passed ? "Import verification PASSED." : "Import verification FAILED.");
  } catch (error) {
    const exitCode = error instanceof UsageError ? 2 : 1;
    process.exitCode = exitCode;
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      console.log(JSON.stringify({
        version: 1,
        stage: "import.verify",
        passed: false,
        issues: [{ severity: "error", code: "verify_failed", message }],
        exit_code: exitCode,
      }));
    } else {
      console.error(message);
    }
  }
}
