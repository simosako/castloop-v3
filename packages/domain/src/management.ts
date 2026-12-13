import type { EpisodeQuery, EpisodeStatus, EpisodeSummary } from "./contracts";
import { resolveListBound } from "./time";

export function scheduleConflict(status: EpisodeStatus, proposedMs: number, nowMs: number,
  force: boolean, unresolvedDelivery: boolean): "invalid_time" | "delivery_unresolved" | "force_required" | null {
  if (!Number.isSafeInteger(proposedMs) || proposedMs <= nowMs) return "invalid_time";
  if (status === "publishing" || unresolvedDelivery) return "delivery_unresolved";
  if (status === "published" && !force) return "force_required";
  return null;
}

function foldEnglish(text: string): string {
  return text.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

/** Work on one snapshot of non-deleted rows. Apply the overall limit before paging. */
export function selectEpisodes<T extends EpisodeSummary>(rows: readonly T[], query: EpisodeQuery, timezone: string): T[] {
  const lower = query.after === undefined ? undefined : resolveListBound(query.after, timezone, "after");
  const upper = query.before === undefined ? undefined : resolveListBound(query.before, timezone, "before");
  const needle = query.search && foldEnglish(query.search);
  const direction = query.sort === "oldest" ? 1 : -1;
  const selected = rows.filter(row => {
    if (query.episode_id !== undefined && row.episode_id !== query.episode_id) return false;
    if (query.episode_number !== undefined && row.episode_number !== query.episode_number) return false;
    if (query.status !== undefined && row.status !== query.status) return false;
    if (needle && !foldEnglish(row.title ?? "").includes(needle)) return false;
    const time = row.published_at_ms;
    if (lower !== undefined && (time === null || time < lower)) return false;
    if (upper !== undefined && (time === null || time >= upper)) return false;
    return true;
  });
  selected.sort((a, b) => {
    const x = a.published_at_ms, y = b.published_at_ms;
    if (x !== y) return x === null ? 1 : y === null ? -1 : direction * (x - y);
    return a.episode_id < b.episode_id ? -1 : a.episode_id > b.episode_id ? 1 : 0;
  });
  return query.limit === undefined ? selected : selected.slice(0, query.limit);
}
