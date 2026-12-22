import { assetRecord, discoverAsset, type AssetRow } from "./assets";
import { mediaOwner } from "./source-ownership";
import { MANAGEMENT_PROTOCOL, reservedShowKey, objectRefSchema, showIdPattern, type ObjectRef } from "@castloop/domain";
import { IdentityConflict } from "./storage";

/** Inspect unregistered objects without selecting or publishing any source. */
export async function registerInventory(storage: DurableObjectStorage, bucket: R2Bucket, showId: string, refs: ObjectRef[]) {
  if (!showIdPattern.test(showId) || !Array.isArray(refs) || !refs.length || refs.length > 100 || new Set(refs.map(ref => ref.key)).size !== refs.length) throw new IdentityConflict("Invalid inventory request");
  const inspected: { ref: ObjectRef; storedAt: number }[] = [];
  const skipped: { key: string; issues: string[] }[] = [];
  for (const ref of refs) {
    try {
      objectRefSchema.parse(ref);
      if (reservedShowKey(showId, ref.key)) continue;
      mediaOwner(ref.key, showId);
      const object = await bucket.head(ref.key);
      if (!object || object.httpEtag !== ref.etag || object.size !== ref.size || !Number.isSafeInteger(object.uploaded.getTime()) || object.uploaded.getTime() < 0) throw new Error("Object missing or identity changed");
      if ((object.customMetadata?.sha256 ?? null) !== ref.sha256) throw new Error("Object digest metadata differs from the inventory request");
      inspected.push({ ref, storedAt: object.uploaded.getTime() });
    } catch (error) { skipped.push({ key: ref.key, issues: [error instanceof Error ? error.message : "Inspection failed"] }); }
  }
  const registered = storage.transactionSync(() => {
    const result: ObjectRef[] = [];
    for (const item of inspected) {
      try {
        discoverAsset(storage.sql, showId, item.ref, item.storedAt);
        result.push(item.ref);
      } catch (error) {
        if (!(error instanceof IdentityConflict)) throw error;
        skipped.push({ key: item.ref.key, issues: [error.message] });
      }
    }
    return result;
  });
  return { registered, skipped };
}

/** Cursor is scoped to one Show; claims always recheck the current ledger. */
export function readInventory(storage: DurableObjectStorage, showId: string, cursor?: string) {
  const version = MANAGEMENT_PROTOCOL;
  if (!showIdPattern.test(showId)) throw new IdentityConflict("Invalid show ID");
  let after = "";
  if (cursor !== undefined) {
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
      const decoded = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(decoded, char => char.charCodeAt(0)))) as { show_id?: string; key?: string; version?: number };
      if (value.version !== version || value.show_id !== showId || typeof value.key !== "string" || !value.key.startsWith(`${showId}/`)) throw new Error();
      after = value.key;
    } catch { throw new IdentityConflict("Invalid inventory cursor"); }
  }
  return storage.transactionSync(() => {
    const rows = storage.sql.exec<AssetRow>(
      "SELECT * FROM source_assets WHERE object_key > ? ORDER BY object_key LIMIT 101", after).toArray();
    const records = rows.slice(0,100).map(row=>assetRecord(row,showId));
    const last = rows[99]?.object_key;
    const next_cursor = rows.length > 100 && last ? btoa(Array.from(new TextEncoder().encode(JSON.stringify({ version, show_id: showId, key: last })), byte => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") : null;
    return { protocol_version: version, show_id: showId, records, next_cursor };
  });
}
