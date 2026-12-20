import { scheduleConflict,type Show,type ObjectRef } from "@castloop/domain";
import { CreationCollision,IdentityConflict,RevisionConflict } from "./storage";
export class ValidationFailure extends Error {}


export interface EpisodeRecord {
  record_version: 2; title: string | null; episode_number: number | null; status: import("@castloop/domain").EpisodeStatus; episode_id: string; guid: string; metadata: ObjectRef;
  audio: { ref: ObjectRef; facts: { mime: "audio/mpeg"; duration_ms: number } } | null;
  time: { timezone: string; input_signature: string; instant_ms: number } | null;
  publish: boolean; deleted: boolean;
  scheduling?: { ready: boolean; serial_ready: boolean };
}
export function selectTarget(sql: SqlStorage, target: string, desiredIdentity: string): boolean {
  const row = sql.exec<{ record_json: string }>("SELECT record_json FROM publication_outcomes WHERE target = ?", target).toArray()[0];
  const previous = row ? JSON.parse(row.record_json) as { state: string; desired_identity: string; applied_identity: string | null } : null;
  if (previous?.state === "failed" && target !== "show-withdrawal") {
    // Select the new source without discarding the failed attempt or its notification.
    previous.desired_identity = desiredIdentity;
    sql.exec("UPDATE publication_outcomes SET record_json = ? WHERE target = ?", JSON.stringify(previous), target);
    return true;
  }
  if (previous?.desired_identity === desiredIdentity) return false;
  const record = { record_version: 1, target, desired_identity: desiredIdentity, applied_identity: previous?.applied_identity ?? null,
    attempt_revision: null, state: "pending", trigger: "acceptance", error: null, notification: null };
  sql.exec(`INSERT INTO publication_outcomes (target, state, record_json) VALUES (?, 'pending', ?)
    ON CONFLICT(target) DO UPDATE SET state = excluded.state, record_json = excluded.record_json`, target, JSON.stringify(record));
  return false;
}

export function checkSerialTransition(sql: SqlStorage, previous: Show | null, next: Show,
  changes: Pick<EpisodeRecord, "episode_id" | "title" | "publish" | "episode_number">[], schema: 1 | 2 = 1) {
  if (!previous || previous.type === "serial" || next.type !== "serial") return;
  const missing = new Map<string, string | null>();
  for (const row of sql.exec<{ episode_id: string; title: string | null }>(schema === 2 ? `
    SELECT e.episode_id,v.title FROM episodes e JOIN episode_versions v
      ON v.episode_id=e.episode_id AND v.revision=e.current_revision
    WHERE e.deleted=0 AND v.publish=1 AND v.episode_number IS NULL ORDER BY e.episode_id` : `
    SELECT episode_id, json_extract(record_json, '$.title') AS title FROM episodes
    WHERE json_extract(record_json, '$.deleted') = 0 AND json_extract(record_json, '$.publish') = 1
      AND json_extract(record_json, '$.episode_number') IS NULL ORDER BY episode_id`)) {
    missing.set(row.episode_id, row.title);
  }
  for (const episode of changes) {
    if (episode.publish && episode.episode_number === null) missing.set(episode.episode_id, episode.title);
    else missing.delete(episode.episode_id);
  }
  if (!missing.size) return;
  const lines = Array.from(missing, ([id, title]) => `${id}  ${title?.slice(0, 100).replace(/\s+/g, " ") ?? ""}`.trimEnd());
  throw new ValidationFailure(`Cannot change show type to serial. Set episode_number for these Episodes and push again:\n${lines.join("\n")}`);
}

/** Deleted Episodes retain both identities. Check the whole batch before any inserts. */
export function checkEpisodeCreations(sql: SqlStorage, edits: readonly (
  { mode: "create"; episode_id: string; guid: string } | { mode: "update" }
)[]) {
  const guids = new Set<string>();
  for (const edit of edits) {
    if (edit.mode !== "create") continue;
    if (sql.exec("SELECT 1 FROM episodes WHERE episode_id = ?", edit.episode_id).toArray().length)
      throw new CreationCollision("Episode ID is already in use", `episodes.${edit.episode_id}.id`);
    if (!/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(edit.guid))
      throw new ValidationFailure("New episode GUID must be a UUIDv4 URN");
    if (guids.has(edit.guid) || sql.exec("SELECT 1 FROM episodes WHERE guid = ?", edit.guid).toArray().length)
      throw new IdentityConflict("Episode GUID is already in use");
    guids.add(edit.guid);
  }
}

export class MissingConsent extends Error {}
export class UncertainReplay extends Error {}
export function releaseDecision(previous: { status: EpisodeRecord["status"]; publish: boolean; time: { instant_ms: number } | null }, proposed: number | null, publish: boolean,
  guard: { intent: string; proposed_at_ms: number | null; confirm_withdrawal?: boolean }, failed: boolean, now: number) {
  if ((guard.intent === "schedule" || guard.intent === "publish") && (!publish || proposed === null || guard.proposed_at_ms !== proposed))
    throw new ValidationFailure("Publication instant does not match intent");
  if (guard.intent === "unpublish" && publish) throw new ValidationFailure("Unpublish requires publish = false");
  if (guard.intent === "publish" && proposed !== null && proposed > now) throw new ValidationFailure("Publish requires a due instant");
  const moved = previous.time?.instant_ms !== proposed || !previous.publish;
  const scheduling = guard.intent === "schedule" || (publish && moved && proposed !== null && proposed > now);
  if (!scheduling) return false;
  const conflict = scheduleConflict(previous.status, proposed!, now, !!guard.confirm_withdrawal, failed);
  if (conflict === "invalid_time") throw new ValidationFailure("Proposed reservation must be in the future");
  if (conflict === "delivery_unresolved") throw new RevisionConflict("Delivery unresolved. Check and recover before moving this Episode.");
  return conflict === "force_required";
}
