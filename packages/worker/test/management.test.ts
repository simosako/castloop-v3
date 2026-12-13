/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { acceptShowMetadata, UncertainReplay } from "../src/show";
import { operationSchema, showInfoSchema, episodePageSchema } from "@castloop/domain";

const headers = { authorization: "Bearer local-test-token", "content-type": "application/json" };
const show = "s-abcd0123", base = "https://example.test/v1/shows/" + show + "/";
const post = (path: string, data: unknown) => SELF.fetch(base + path, { headers, method: "POST", body: JSON.stringify(data) });
const get = (path: string) => SELF.fetch(base + path, { headers });
const toml = (title: string, id = show) => `schema_version=1\nid="${id}"\ntitle="${title}"\npublish=false\n`;
async function batch(title: string, revision: number, guard?: string, id = show) {
  const operation_id = crypto.randomUUID();
  const key = `${id}/_versions/${operation_id}/show.toml`, bytes = new TextEncoder().encode(toml(title, id));
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  const obj = await env.MANAGEMENT_BUCKET.put(key, bytes);
  return { protocol_version: 1, action: "metadata.batch", operation_id, expected_revision: revision,
    payload: { show: { ...(guard ? { mode: "update", original_sha256: guard } : { mode: "create" }),
      metadata: { key, etag: obj!.httpEtag, size: bytes.length, sha256 } }, episodes: [] } };
}

test("a create-only retry detects another acceptance during R2 preparation", async () => {
  const id = "s-23456789";
  const create = operationSchema.parse(await batch("original", 0, undefined, id));
  const other = operationSchema.parse(await batch("competing", 0, undefined, id));
  await runInDurableObject(env.SHOWS.getByName(id), async (_instance: ShowDO, state) => {
    const bucket = env.MANAGEMENT_BUCKET;
    const interleaved = {
      get: bucket.get.bind(bucket),
      async head(key: string) {
        await acceptShowMetadata(state.storage, bucket, "https://example.test", id, other);
        return bucket.head(key);
      },
    } as R2Bucket;
    await expect(acceptShowMetadata(state.storage, interleaved, "https://example.test", id, create, true)).rejects.toBeInstanceOf(UncertainReplay);
  });
});

test("previews distinguish oversized UTF-8 files and whole requests from malformed input", async () => {
  const id = "s-3456789a";
  const request = (path: string, data: unknown) => SELF.fetch(base.replace(show, id) + path, { headers, method: "POST", body: JSON.stringify(data) });
  const large = "音".repeat(90000);
  for (const payload of [{show: {toml: large}, episodes: []}, {episodes: [{toml: large}]}, {episodes: [{toml: "a".repeat(1024 * 1024)}]}]) {
    const response = await request("preview", { protocol_version: 1, payload });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ issues: [{code: "preview_too_large"}] });
  }
  expect((await request("operations", await batch("original", 0, undefined, id))).status).toBe(200);
  const invalid = await request("preview", { protocol_version: 1, payload: { show: {toml: "a".repeat(256 * 1024)}, episodes: [] } });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ issues: [{code: "malformed_input"}] });
});

test("guarded edits validate the target and never replay displaced intent", async () => {
  expect((await SELF.fetch(base + "info")).status).toBe(401);
  const a = await batch("original", 0);
  expect((await post("operations", a)).status).toBe(200);
  expect(await (await post("operations?retry=1", a)).json()).toMatchObject({ acceptance: "already_accepted" });
  const original = a.payload.show.metadata.sha256;
  const preview = { protocol_version: 1, payload: { show: { mode: "update", original_sha256: original, toml: toml("new") }, episodes: [] } };
  expect(await (await post("preview", preview)).json()).toMatchObject({ changes: [{fields: ["title"]}] });
  const detail = showInfoSchema.parse(await (await get("info")).json());
  expect(detail.revision).toBe(1);
  expect(detail.toml).toBe(toml("original"));
  expect((await post("operations", await batch("new", 1, "b".repeat(64)))).status).toBe(409);
  expect(await (await post("operations", await batch("original", 1, original))).json()).toMatchObject({ acceptance: "unchanged", revision: 1 });
  const b = await batch("new", 1, original);
  expect(await (await post("operations", b)).json()).toMatchObject({ accepted_revision: 2 });
  const retry = await post("operations?retry=1", a);
  expect(retry.status).toBe(409);
  expect(await retry.json()).toMatchObject({ acceptance: "uncertain", issues: [{ code: "outcome_uncertain" }] });
  expect(await (await post("operations", a)).json()).toMatchObject({ acceptance: "rejected" });
  expect(await (await post("operations?retry=1", b)).json()).toMatchObject({ acceptance: "already_accepted" });
  expect((await post("operations", await batch("original", 2, b.payload.show.metadata.sha256))).status).toBe(200);
  expect(await (await post("operations?retry=1", b)).json()).toMatchObject({ acceptance: "uncertain" });
  expect((await get("episodes?cursor=bad!")).status).toBe(400);
  expect(episodePageSchema.parse(await (await get("episodes")).json())).toMatchObject({ revision: 3, episodes: [] });
  expect(await (await post("operations", await batch("fresh", 1, original))).json()).toMatchObject({ accepted_revision: 4 });
});

test("mixed versions fail before filtering, cleanup and alarm processing", async () => {
  await runInDurableObject(env.SHOWS.getByName(show), async (instance: ShowDO, state) => {
    state.storage.sql.exec("INSERT INTO episodes VALUES ('e-12345678','guid','{\"record_version\":1}')");
    await instance.alarm();
    expect(state.storage.sql.exec("SELECT * FROM publication_outcomes").toArray()).toHaveLength(0);
  });
  for (const path of ["inventory", "info", "episodes?status=published", "snapshot", "export"]) {
    expect(await (await get(path)).json()).toMatchObject({ issues: [{code: "unsupported_data_version"}] });
  }
  expect((await post("cleanup/claim", {})).status).toBe(409);
});

test("an alarm changing delivery without changing revision invalidates the next page", async () => {
  const id = "s-12345678";
  const url = base.replace(show, id);
  const get = (path: string) => SELF.fetch(url + path, { headers });
  const operation = await batch("original", 0, undefined, id);
  expect((await SELF.fetch(url + "operations", { headers, method: "POST", body: JSON.stringify(operation) })).status).toBe(200);
  const stub = env.SHOWS.getByName(id);
  await runInDurableObject(stub, async (_instance: ShowDO, state) => {
    for (const episode_id of ["e-12345678", "e-12345679"]) {
      const row = { record_version: 2, episode_id, title: episode_id, episode_number: null,
        metadata: { sha256: "a".repeat(64) }, status: "scheduled", time: { instant_ms: 1000 } };
      state.storage.sql.exec("INSERT INTO episodes VALUES (?, ?, ?)", episode_id, episode_id, JSON.stringify(row));
    }
  });
  const first = episodePageSchema.parse(await (await get("episodes?limit=1")).json());
  expect(first.next_cursor).toBeTruthy();
  const next = "episodes?limit=1&cursor=" + first.next_cursor;
  expect((await get(next + "&status=scheduled")).status).toBe(400);
  expect((await get(next)).status).toBe(200);
  await runInDurableObject(stub, async (_instance: ShowDO, state) => {
    state.storage.sql.exec("UPDATE episodes SET record_json=json_set(record_json, '$.status', 'publishing')");
  });
  expect((await get(next)).status).toBe(409);
});
