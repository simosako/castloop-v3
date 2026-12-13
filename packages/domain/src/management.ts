import type { EpisodeStatus } from "./contracts";

export function scheduleConflict(status: EpisodeStatus, proposedMs: number, nowMs: number,
  force: boolean, unresolvedDelivery: boolean): "invalid_time" | "delivery_unresolved" | "force_required" | null {
  if (!Number.isSafeInteger(proposedMs) || proposedMs <= nowMs) return "invalid_time";
  if (status === "publishing" || unresolvedDelivery) return "delivery_unresolved";
  if (status === "published" && !force) return "force_required";
  return null;
}
