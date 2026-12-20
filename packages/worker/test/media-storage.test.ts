/// <reference types="@cloudflare/vitest-plugin/types" />
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { initializeSchema2 } from "../src/storage";
import { inspectUpload, registerUpload, selectedAsset } from "../src/assets";
import { readInventory, registerInventory } from "../src/inventory";
import { claimMedia, completeMedia } from "../src/media-cleanup";
import { ensureShowPlaceholder } from "../src/objects";

const showId = "s-01234567", episodeId = "e-01234567";
const bucket = env.MANAGEMENT_BUCKET;
const later = Date.now() + 3 * 86400000;

function database(run: (storage: DurableObjectStorage) => Promise<void>) {
  return runInDurableObject(env.SHOWS.get(env.SHOWS.newUniqueId()), async (_instance: ShowDO, state) => {
    await state.storage.deleteAll();
    initializeSchema2(state.storage);
    await run(state.storage);
  });
}

async function put(key: string, data = "media") {
  const sha256 = "a".repeat(64);
  const object = await bucket.put(key, data, { customMetadata: { sha256 } });
  return { key, size: object!.size, etag: object!.httpEtag, sha256 };
}

async function audio(expected_revision: number) {
  const operation_id = crypto.randomUUID();
  const ref = await put(`${showId}/${episodeId}/_versions/${operation_id}/audio.mp3`);
  return { action: "audio.set", operation_id, protocol_version: 2, expected_revision,
    payload: { audio: ref, episode_id: episodeId, facts: { mime: "audio/mpeg", duration_ms: 1000 } } } as const;
}

test("inventory discovers abandoned media, excludes reserved objects and never revives retired keys", () => database(async storage => {
  await ensureShowPlaceholder(bucket, showId);
  await ensureShowPlaceholder(bucket, showId);
  const folder = await bucket.head(showId + "/");
  expect(folder?.size).toBe(0);
  const marker = await put(showId + "/_maintenance/restore.json");
  const old = await put(showId + "/_versions/" + crypto.randomUUID() + "/show.toml");
  const operation = await audio(1);
  const ref = operation.payload.audio;
  const refs = [{ key: folder!.key, size: 0, etag: folder!.httpEtag, sha256: null }, marker, old, ref];
  const scan = await registerInventory(storage, bucket, showId, refs, 2);
  expect(scan.registered).toEqual([ref]);
  expect(scan.skipped.map(s => s.key)).toEqual([old.key]);
  expect(readInventory(storage, showId, undefined, 2).records).toMatchObject([{ ref, registered_at: null }]);
  const id = crypto.randomUUID();
  const claim = () => claimMedia(storage, showId, id, refs, 1, later);
  storage.sql.exec("INSERT INTO source_pins VALUES (?, 'active')", ref.key);
  expect(claim().claimed).toEqual([]);
  storage.sql.exec("DELETE FROM source_pins");
  storage.sql.exec("INSERT INTO delivery_refs VALUES (?,1,?,'audio.mp3')", episodeId, ref.key);
  expect(claim().claimed).toEqual([]);
  storage.sql.exec("DELETE FROM delivery_refs");
  expect(claim().claimed).toEqual([ref]);
  expect(claim().claimed).toEqual([ref]);
  const object = await inspectUpload(bucket, showId, operation);
  expect(() => registerUpload(storage.sql, showId, operation, object, later)).toThrow("retired");
  expect((await completeMedia(storage, bucket, showId, id, [ref.key])).deleted).toEqual([]);
  await bucket.delete(ref.key);
  expect((await completeMedia(storage, bucket, showId, id, [ref.key])).deleted).toEqual([ref.key]);
  expect(await bucket.head(folder!.key)).toBeTruthy();
  expect(await bucket.head(marker.key)).toBeTruthy();
}));

test("registration validates staged ownership and upgrades inventory facts atomically", () => database(async storage => {
  const op = await audio(1);
  const ref = op.payload.audio;
  await expect(inspectUpload(bucket, showId, { ...op, operation_id: crypto.randomUUID() })).rejects.toThrow();
  await expect(inspectUpload(bucket, showId, { ...op, payload: { ...op.payload, audio: { ...ref, sha256: "b".repeat(64) } } })).rejects.toThrow("digest");
  await registerInventory(storage, bucket, showId, [ref], 2);
  const object = await inspectUpload(bucket, showId, op);
  storage.transactionSync(() => registerUpload(storage.sql, showId, op, object, Date.now()));
  expect(selectedAsset(storage.sql, showId, ref.key)).toMatchObject({ ref, facts: op.payload.facts });
}));
