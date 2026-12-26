import { canonicalJson, type ObjectRef } from "@castloop/domain";
import { assetRecord, assetRow } from "./assets";
import { validRequest } from "./cleanup";
import { IdentityConflict } from "./storage";

/** Read only live selections. A history row alone does not prevent cleanup. */
function protectedSources(sql: SqlStorage, showId: string) {
  const control = sql.exec("SELECT show_id,deleted FROM show_control").toArray()[0];
  if (control && control.show_id !== showId) throw new IdentityConflict("Show mismatch");
  if (sql.exec("SELECT 1 FROM rebuild").toArray().length) throw new IdentityConflict("Rebuild in progress");
  const withdrawal = sql.exec("SELECT state FROM publication_outcomes WHERE target='show-withdrawal'").toArray()[0];
  if (control?.deleted && withdrawal?.state !== "applied") return "all";
  const keys = new Set<string>();
  for (const row of sql.exec<{ key: string | null }>(`
    SELECT object_key AS key FROM source_pins
    UNION ALL SELECT object_key FROM delivery_refs
    UNION ALL SELECT v.cover_object_key FROM show_control c JOIN show_versions v
      ON v.revision=c.published_revision OR (c.deleted=0 AND v.revision=c.current_revision)
  `)) if (row.key) keys.add(row.key);
  for (const row of sql.exec<{ audio_object_key:string|null; cover_object_key:string|null }>(`
    SELECT v.audio_object_key,v.cover_object_key FROM episodes e
    JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision IN (e.current_revision,e.published_revision)
    LEFT JOIN publication_outcomes o ON o.target=e.episode_id
    WHERE v.revision=e.published_revision OR (?=0 AND (e.deleted=0 OR o.state IS NOT 'applied'))
  `, control?.deleted ?? 0)) {
    if (row.audio_object_key) keys.add(row.audio_object_key);
    if (row.cover_object_key) keys.add(row.cover_object_key);
  }
  return keys;
}

export function claimMedia(storage: DurableObjectStorage, showId: string, operationId: string,
  refs: ObjectRef[], olderThanDays: number, now = Date.now()) {
  validRequest(showId, operationId, refs);
  const cutoff = now - olderThanDays * 86400000;
  if (!Number.isSafeInteger(olderThanDays) || olderThanDays <= 0 || !Number.isSafeInteger(cutoff))
    throw new IdentityConflict("Invalid cleanup age");
  return storage.transactionSync(() => {
    const sql = storage.sql;
    const protectedKeys = protectedSources(sql, showId);
    const claimed: ObjectRef[] = [];
    const skipped: { key: string; reason: string }[] = [];
    for (const ref of refs) {
      const key = ref.key;
      const row = assetRow(sql, key);
      if (!row) { skipped.push({ key, reason: "unregistered" }); continue; }
      const asset = assetRecord(row, showId);
      if (canonicalJson(asset.ref) !== canonicalJson(ref)) skipped.push({ key, reason: "identity_or_ownership_uncertain" });
      else if (protectedKeys === "all" || protectedKeys.has(key)) skipped.push({ key, reason: "protected" });
      else if (row.state === "delete_claimed" && row.claim_operation_id === operationId) claimed.push(ref);
      else if (row.state !== "present") skipped.push({ key, reason: "already_retired_or_missing" });
      else if (row.stored_at_ms >= cutoff) skipped.push({ key, reason: "too_recent" });
      else {
        sql.exec("UPDATE source_assets SET state='delete_claimed',claim_operation_id=? WHERE object_key=?", operationId, key);
        claimed.push(ref);
      }
    }
    return { claimed, skipped };
  });
}

export async function completeMedia(storage: DurableObjectStorage, bucket: R2Bucket, showId: string,
  operationId: string, keys: string[]) {
  const deleted: string[] = [];
  for (const key of keys) {
    const row = assetRow(storage.sql, key);
    if (!row || row.claim_operation_id !== operationId || !["delete_claimed","deleted"].includes(row.state)) continue;
    assetRecord(row, showId);
    if (row.state === "deleted" || (!await bucket.head(key) && storage.sql.exec(
      "UPDATE source_assets SET state='deleted' WHERE object_key=? AND state='delete_claimed' AND claim_operation_id=?",
      key, operationId).rowsWritten)) deleted.push(key);
  }
  return { deleted, unresolved: keys.filter(key => !deleted.includes(key)).map(key => ({
    key, issues: ["Claim does not belong to this operation or object remains present"]
  })) };
}
