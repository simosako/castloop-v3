/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import {discoverAsset} from "../src/assets";

test("inventory verifies ownership and identity, never revives retired keys, and pages ledger", async () => {
  const showId = "s-5abcdefg", op = "12345678-1234-4234-8234-123456789abc", key = `${showId}/_versions/${op}/cover.png`;
  const object = await env.MANAGEMENT_BUCKET.put(key, "private source", { customMetadata: { sha256: "a".repeat(64) } });
  const ref = { key, etag: object!.httpEtag, size: object!.size, sha256: "a".repeat(64) };
  const alienKey = `s-6abcdefg/_versions/${op}/cover.png`;
  const alien = await env.MANAGEMENT_BUCKET.put(alienKey, "alien");
  const alienRef = { key: alienKey, etag: alien!.httpEtag, size: alien!.size, sha256: null };
  const endpoint = `https://example.test/v1/shows/${showId}/inventory`;
  const headers = { "Castloop-Protocol":"2", authorization: "Bearer local-test-token", "content-type": "application/json" };
  const send = (objects: unknown[]) => SELF.fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ protocol_version: 2, objects }) });
  expect((await SELF.fetch(endpoint)).status).toBe(401);
  expect(await (await send([{ ...ref, sha256: "b".repeat(64) }])).json()).toMatchObject({ registered: [], skipped: [{ key, issues: ["Object digest metadata differs from the inventory request"] }] });
  expect(await (await send([{ ...ref, sha256: null }])).json()).toMatchObject({ registered: [], skipped: [{ key, issues: ["Object digest metadata differs from the inventory request"] }] });
  expect(await (await send([ref, alienRef])).json()).toMatchObject({ show_id: showId, registered: [ref], skipped: [{ key: alienKey }] });
  expect(await (await send([ref])).json()).toMatchObject({ registered: [ref], skipped: [] });
  const stub = env.SHOWS.getByName(showId);
  await runInDurableObject(stub, (_instance: ShowDO, state) => {
    expect(state.storage.sql.exec("SELECT show_id FROM show_control").toArray()).toHaveLength(0);
    state.storage.sql.exec("UPDATE source_assets SET state='deleted',claim_operation_id=?",op);
    for(let i=0;i<100;i++) discoverAsset(state.storage.sql,showId,{...ref,key:showId+"/_versions/"+crypto.randomUUID()+"/cover.png"},1);
  });
  expect(await (await send([ref])).json()).toMatchObject({ registered: [], skipped: [{ key }] });
  const first = await (await SELF.fetch(endpoint, { headers })).json() as { records: unknown[]; next_cursor: string };
  expect(first.records).toHaveLength(100);
  expect(first.next_cursor).toBeTruthy();
  const second = await (await SELF.fetch(`${endpoint}?cursor=${first.next_cursor}`, { headers })).json() as { records: unknown[]; next_cursor: null };
  expect(second.records).toHaveLength(1);
  expect(second.next_cursor).toBeNull();
  expect((await SELF.fetch(`${endpoint}?cursor=bad!`, { headers })).status).toBe(400);
});
