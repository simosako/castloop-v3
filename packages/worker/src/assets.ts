import { isAudioMime, audioFilename, canonicalJson, objectRefSchema, type MutationV4, type ObjectRef } from "@castloop/domain";
import { mediaOwner } from "./source-ownership";
import { verifySourceRef } from "./objects";
import { IdentityConflict } from "./storage";

type Upload = Extract<MutationV4, { action: "audio.set" | "cover.set" }>;
export type AssetRow = {
  object_key: string; kind: "audio" | "cover"; episode_id: string | null; operation_id: string;
  size: number; etag: string; sha256: string | null; mime: string | null; duration_ms: number | null;
  logical_name: string | null; width: number | null; height: number | null; color: string | null; alpha: number | null;
  stored_at_ms: number; registered_at_ms: number | null;
  state: "present" | "delete_claimed" | "deleted" | "missing"; claim_operation_id: string | null;
};

export function assetRow(sql: SqlStorage, key: string) {
  return sql.exec<AssetRow>("SELECT * FROM source_assets WHERE object_key=?", key).toArray()[0];
}

export function assetRecord(row: AssetRow, showId: string) {
  const owner = mediaOwner(row.object_key, showId);
  if (owner.operationId !== row.operation_id || owner.kind !== row.kind ||
    (owner.episodeId ?? null) !== row.episode_id || !Number.isSafeInteger(row.stored_at_ms) || row.stored_at_ms < 0)
    throw new IdentityConflict("Inconsistent media ownership");
  const ref = objectRefSchema.parse({ key: row.object_key, etag: row.etag, size: row.size, sha256: row.sha256 });
  return { ref, kind: row.kind, episode_id: row.episode_id, operation_id: row.operation_id,
    stored_at: row.stored_at_ms, registered_at: row.registered_at_ms, state: row.state, claim_operation_id: row.claim_operation_id };
}

export function selectedAsset(sql: SqlStorage, showId: string, key: string | null) {
  if (!key) return null;
  const row = assetRow(sql, key);
  if (!row || row.registered_at_ms === null) throw new IdentityConflict("Missing media registration");
  const record = assetRecord(row, showId);
  if (row.kind === "audio" && isAudioMime(row.mime) && key.endsWith("/" + audioFilename(row.mime)) && row.duration_ms)
    return { ...record, kind: row.kind, facts: { mime: row.mime, duration_ms: row.duration_ms } } as const;
  if (row.kind === "cover" && (row.mime === "image/jpeg" || row.mime === "image/png") &&
      row.width && row.height && row.logical_name && row.color === "rgb" && row.alpha === 0)
    return { ...record, kind: row.kind, logical_name: row.logical_name,
      facts: { mime: row.mime, width: row.width, height: row.height, color: row.color, alpha: false } } as const;
  throw new IdentityConflict("Incomplete media facts");
}

export async function inspectUpload(bucket: R2Bucket, showId: string, operation: Upload) {
  const operationId = operation.operation_id;
  if (operation.action === "audio.set") {
    const { episode_id, audio } = operation.payload;
    if (!audio.size || audio.size > 1024 ** 3) throw new IdentityConflict("Invalid audio size");
    if (!audio.key.endsWith("/" + audioFilename(operation.payload.facts.mime)))
      throw new IdentityConflict("Audio format does not match object name");
    return verifySourceRef(bucket, audio, { showId, operationId, kind: "audio", episodeId: episode_id });
  }
  const { cover, logical_name, facts } = operation.payload;
  if (!cover.key.endsWith("/" + logical_name) || !cover.size || cover.size > 20 * 1024 ** 2 ||
      facts.width !== facts.height || facts.width < 1400 || facts.width > 3000 ||
      (facts.mime === "image/png") !== /\.png$/i.test(logical_name)) throw new IdentityConflict("Invalid artwork");
  return verifySourceRef(bucket, cover, { showId, operationId, episodeId: operation.payload.episode_id, kind: "cover" });
}

/** An inventory discovery may later acquire facts. Never revive or replace a retired identity. */
export function discoverAsset(sql: SqlStorage, showId: string, ref: ObjectRef, storedAt: number) {
  const owner = mediaOwner(ref.key, showId);
  const existing = assetRow(sql, ref.key);
  if (existing) {
    if (existing.state !== "present" || canonicalJson(assetRecord(existing, showId).ref) !== canonicalJson(ref))
      throw new IdentityConflict("Source identity changed or key retired");
    return;
  }
  sql.exec(`INSERT INTO source_assets(object_key,kind,episode_id,operation_id,size,etag,sha256,stored_at_ms,state)
    VALUES(?,?,?,?,?,?,?,?,'present')`, ref.key, owner.kind, owner.episodeId ?? null, owner.operationId,
    ref.size, ref.etag, ref.sha256, storedAt);
}

export function registerUpload(sql: SqlStorage, showId: string, operation: Upload, object: R2Object, now: number) {
  const ref = operation.action === "audio.set" ? operation.payload.audio : operation.payload.cover;
  discoverAsset(sql, showId, ref, object.uploaded.getTime());
  const facts = operation.payload.facts;
  const art = operation.action === "cover.set" ? operation.payload : null;
  const changed = sql.exec(`UPDATE source_assets SET registered_at_ms=?, mime=?, duration_ms=?, logical_name=?,
    width=?, height=?, color=?, alpha=? WHERE object_key=? AND registered_at_ms IS NULL`,
    now, facts.mime, "duration_ms" in facts ? facts.duration_ms : null, art?.logical_name ?? null,
    art?.facts.width ?? null, art?.facts.height ?? null, art?.facts.color ?? null, art ? 0 : null, ref.key);
  if (!changed.rowsWritten) throw new IdentityConflict("Media upload already registered");
  return ref.key;
}
