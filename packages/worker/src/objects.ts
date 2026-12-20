import { objectRefSchema, type ObjectRef } from "@castloop/domain";
import { assertSourceOwnership, SourceIdentityError, type SourceOwner } from "./source-ownership";
export { assertSourceOwnership, SourceIdentityError } from "./source-ownership";
export { copyMediaObject } from "./copy";


/** Media identity includes the digest recorded when the CLI uploaded it. */
export function mediaDigestMatches(kind: string | undefined, ref: ObjectRef, object: R2Object): boolean {
  return (kind !== "audio" && kind !== "cover") || (!!ref.sha256 && object.customMetadata?.sha256 === ref.sha256);
}

/** HEAD checks immutable object identity without downloading media bodies. */
export async function verifySourceRef(bucket: R2Bucket, input: ObjectRef, owner: SourceOwner): Promise<R2Object> {
  const ref = objectRefSchema.parse(input);
  assertSourceOwnership(ref.key, owner);
  const object = await bucket.head(ref.key);
  if (!object || object.httpEtag !== ref.etag || object.size !== ref.size) throw new SourceIdentityError("Source object is missing or its identity changed");
  if (!mediaDigestMatches(owner.kind, ref, object)) throw new SourceIdentityError("Source object digest metadata is missing or does not match");
  return object;
}


/** An interrupted create may leave a prefix, but never an accepted, undiscoverable Show. */
export async function ensureShowPlaceholder(bucket: R2Bucket, showId: string) {
  const key = `${showId}/`;
  const existing = await bucket.head(key);
  if (existing?.size === 0) return;
  if (existing) throw new SourceIdentityError("Discovery key is not an empty placeholder");
  const created = await bucket.put(key, new Uint8Array(), { onlyIf: { etagDoesNotMatch: "*" } });
  if (!created && (await bucket.head(key))?.size !== 0) throw new SourceIdentityError("Cannot create Show placeholder");
}
