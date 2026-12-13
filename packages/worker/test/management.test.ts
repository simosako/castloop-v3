/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { initializeSchema } from "../src/storage";
import type { ShowDO } from "../src";
import { acceptShowMetadata, UncertainReplay } from "../src/show";
import { operationSchema, showInfoSchema, episodePageSchema } from "@castloop/domain";

const headers = { authorization: "Bearer local-test-token", "content-type": "application/json" };
const show = "s-abcd0123", base = "https://example.test/v1/shows/" + show + "/";
const post = (path: string, data: unknown) => SELF.fetch(base + path, { headers, method: "POST", body: JSON.stringify(data) });
const get = (path: string) => SELF.fetch(base + path, { headers });
const toml = (title: string, id = show) => `schema_version=1\nid="${id}"\ntitle="${title}"\npublish=false\n`;
async function batch(title: string, revision: number, guard?: string, id = show, extra = "") {
  const operation_id = crypto.randomUUID();
  const key = `${id}/_versions/${operation_id}/show.toml`, bytes = new TextEncoder().encode(toml(title, id) + extra);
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
      const row = { record_version: 2, deleted: false, episode_id, title: episode_id, episode_number: null,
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

test("displaced retries preserve uncertainty for every non-metadata operation", async () => {
  const id = "s-456789ab";
  const send = (data: unknown, retry = false) => SELF.fetch(base.replace(show, id) + "operations" + (retry ? "?retry=1" : ""),
    { headers, method: "POST", body: JSON.stringify(data) });
  const create = await batch("original", 0, undefined, id);
  expect((await send(create)).status).toBe(200);
  const ref = create.payload.show.metadata;
  for (const change of [
    { action: "audio.set", payload: { episode_id: "e-01234567", audio: ref, facts: { mime: "audio/mpeg", duration_ms: 1000 } } },
    { action: "cover.set", payload: { logical_name: "cover.png", cover: ref, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } } },
    { action: "episode.delete", payload: { episode_id: "e-01234567", confirmed: true } },
    { action: "show.delete", payload: { confirmed: true } },
    { action: "delivery.set", payload: { target_base: "https://new.example.test", confirmed: true } },
  ]) {
    const op = { protocol_version: 1, operation_id: crypto.randomUUID(), expected_revision: 0, ...change };
    const retry = await send(op, true);
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ operation_id: op.operation_id, acceptance: "uncertain", issues: [{ code: "outcome_uncertain" }] });
    expect(await (await send(op)).json()).toMatchObject({ acceptance: "rejected", issues: [{ code: "revision_conflict" }] });
  }
  const deletion = { protocol_version: 1, operation_id: crypto.randomUUID(), expected_revision: 1, action: "show.delete", payload: { confirmed: true } };
  expect(await (await send(deletion, true)).json()).toMatchObject({ acceptance: "accepted", accepted_revision: 2 });
  expect(await (await send(deletion, true)).json()).toMatchObject({ acceptance: "already_accepted", accepted_revision: 2 });
  expect(await (await send({ ...deletion, expected_revision: 2 }, true)).json()).toMatchObject({ acceptance: "rejected", issues: [{ code: "identity_conflict" }] });
});

test("SQLite filters, orders and pages the same visible Episodes used for Show info", async () => {
  const id = "s-789abcde", url = base.replace(show, id);
  const create = await batch("original", 0, undefined, id, 'timezone="Asia/Tokyo"\n');
  const metadata = create.payload.show.metadata;
  expect((await SELF.fetch(url + "operations", { headers, method: "POST", body: JSON.stringify(create) })).status).toBe(200);
  const midnight = Date.parse("2026-01-02T00:00:00+09:00");
  await runInDurableObject(env.SHOWS.getByName(id), (_instance: ShowDO, state) => {
    state.storage.sql.exec("DROP INDEX episodes_newest");
    for (const n of [3, 4, 1, 2, 5, 6]) {
      const episode_id = "e-0000000" + n;
      const record = { record_version: 2, episode_id, deleted: n === 6, episode_number: n === 4 ? null : 2,
        title: n === 4 ? null : "東京 Bun_100%", status: n === 4 ? "draft" : n === 5 ? "publishing" : "scheduled",
        time: n === 4 ? null : { instant_ms: midnight + (n === 1 ? -1 : n === 5 ? 1 : 0) }, metadata };
      state.storage.sql.exec("INSERT INTO episodes VALUES (?, ?, ?)", episode_id, episode_id, JSON.stringify(record));
    }
    initializeSchema(state.storage);
    initializeSchema(state.storage);
    expect(state.storage.sql.exec("SELECT episode_id FROM episodes INDEXED BY episodes_newest WHERE json_extract(record_json, '$.deleted') = 0").toArray()).toHaveLength(5);
  });
  const page = async (query = "") => episodePageSchema.parse(await (await SELF.fetch(url + "episodes?" + query, { headers })).json());
  const list = async (query = "") => (await page(query)).episodes.map(row => Number(row.episode_id.slice(-1)));
  expect(await list()).toEqual([5, 2, 3, 1, 4]);
  expect(await list("sort=oldest")).toEqual([1, 2, 3, 5, 4]);
  expect(await list("search=" + encodeURIComponent("京 bUN_100%") + "&episode_number=2&status=scheduled&limit=2")).toEqual([2, 3]);
  expect(await list("search=Bun%25100")).toEqual([]);
  expect(await list("search=" + encodeURIComponent("' OR 1=1 --"))).toEqual([]);
  expect(await list("episode_id=e-00000003&episode_number=2")).toEqual([3]);
  expect(await list("episode_id=e-00000003&status=published")).toEqual([]);
  expect(await list("before=2026-01-02")).toEqual([1]);
  expect(await list("after=2026-01-01")).toEqual([5, 2, 3]);
  expect(await list("after=2026-01-01T15:00:00Z")).toEqual([5]);
  expect(await list("before=2026-01-02T00:00:00%2B09:00")).toEqual([1]);
  const first = await page("sort=oldest&status=scheduled&limit=1");
  const last = await page("sort=oldest&status=scheduled&limit=2&cursor=" + first.next_cursor);
  expect(last.episodes.map(row => row.episode_id)).toEqual(["e-00000002", "e-00000003"]);
  expect(last.next_cursor).toBeNull();
  expect(last.observed_at_ms).toBe(first.observed_at_ms);
  const info = showInfoSchema.parse(await (await SELF.fetch(url + "info", { headers })).json());
  expect(info.next_reservation).toEqual(first.episodes[0]);
  expect(info.counts).toMatchObject({ draft: 1, scheduled: 3, publishing: 1, published: 0 });
});
