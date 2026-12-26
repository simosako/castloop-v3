/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { claimMedia, completeMedia } from "../src/media-cleanup";
import { discoverAsset } from "../src/assets";
import { registerInventory } from "../src/inventory";

test("authenticated cleanup API preserves exact claims until absence is observed", async () => {
  const showId = "s-6abcdefg", sourceOp = "12345678-1234-4234-8234-123456789abc", cleanupId = "22345678-1234-4234-8234-123456789abc";
  const key = `${showId}/_versions/${sourceOp}/cover.png`;
  const object = await env.MANAGEMENT_BUCKET.put(key, "old");
  const ref = { key, etag: object!.httpEtag, size: object!.size, sha256: "a".repeat(64) };
  const stub = env.SHOWS.getByName(showId);
  await runInDurableObject(stub, (_instance: ShowDO, state) => {
    discoverAsset(state.storage.sql,showId,ref,0);
  });
  const base = `https://example.test/v1/shows/${showId}/cleanup`;
  const headers = { "Castloop-Protocol":"4", authorization: "Bearer local-test-token", "content-type": "application/json" };
  const claim = { protocol_version: 4, operation_id: cleanupId, older_than_days: 1, candidates: [ref] };
  expect((await SELF.fetch(`${base}/claim`, { method: "POST", body: JSON.stringify(claim) })).status).toBe(401);
  expect((await SELF.fetch(`${base}/claim`, { method: "POST", headers, body: JSON.stringify({ ...claim, candidates: [ref, ref] }) })).status).toBe(400);
  const claimed = await SELF.fetch(`${base}/claim`, { method: "POST", headers, body: JSON.stringify(claim) });
  expect(claimed.headers.get("cache-control")).toBe("no-store");
  expect(await claimed.json()).toMatchObject({ show_id: showId, operation_id: cleanupId, claimed: [ref], skipped: [] });
  const finish = async (operationId: string) => (await SELF.fetch(`${base}/complete`, { method: "POST", headers,
    body: JSON.stringify({ protocol_version: 4, operation_id: operationId, keys: [key] }) })).json();
  expect(await finish(sourceOp)).toMatchObject({ deleted: [], unresolved: [{ key }] });
  expect(await finish(cleanupId)).toMatchObject({ deleted: [], unresolved: [{ key }] });
  await env.MANAGEMENT_BUCKET.delete(key);
  expect(await finish(cleanupId)).toMatchObject({ deleted: [key], unresolved: [] });
  expect(await finish(cleanupId)).toMatchObject({ deleted: [key], unresolved: [] });
  await runInDurableObject(stub, (_instance: ShowDO, state) => {
    expect(state.storage.sql.exec<{ state: string }>("SELECT state FROM source_assets WHERE object_key = ?", key).one().state).toBe("deleted");
  });
});

test("abandoned uploads can be inventoried and cleaned without creating a Show", async () => {
  const showId = "s-hjkmnpqr", sourceOp = "12345678-1234-4234-8234-123456789abc", cleanupId = "22345678-1234-4234-8234-123456789abc";
  const key = `${showId}/_versions/${sourceOp}/cover.png`;
  const object = await env.MANAGEMENT_BUCKET.put(key, "abandoned draft");
  const ref = { key, etag: object!.httpEtag, size: object!.size, sha256: null };
  await runInDurableObject(env.SHOWS.getByName(showId), async (_instance: ShowDO, state) => {
    expect(await registerInventory(state.storage, env.MANAGEMENT_BUCKET, showId, [ref])).toMatchObject({ registered: [ref], skipped: [] });
    expect(state.storage.sql.exec("SELECT * FROM show_control").toArray()).toHaveLength(0);
    const uploaded = object!.uploaded.getTime();
    expect(claimMedia(state.storage, showId, cleanupId, [ref], 1, uploaded + 60_000).skipped[0]?.reason).toBe("too_recent");
    expect(claimMedia(state.storage, showId, cleanupId, [ref], 1, uploaded + 2 * 86400000).claimed).toEqual([ref]);
    expect((await completeMedia(state.storage, env.MANAGEMENT_BUCKET, showId, cleanupId, [key])).unresolved.map(i=>i.key)).toEqual([key]);
    await env.MANAGEMENT_BUCKET.delete(key);
    expect((await completeMedia(state.storage, env.MANAGEMENT_BUCKET, showId, cleanupId, [key])).deleted).toEqual([key]);
    expect(state.storage.sql.exec("SELECT * FROM show_control").toArray()).toHaveLength(0);
  });
});
