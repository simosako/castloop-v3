/// <reference types="@cloudflare/vitest-plugin/types" />
import {managementRead} from "../src/management";
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

import type { ShowDO } from "../src";
import { acceptMutation } from "../src/acceptance";
import { UncertainReplay } from "../src/show";
import { mutationV3Schema, showInfoSchema, episodePageSchema } from "@castloop/domain";

const headers = { "Castloop-Protocol":"3", authorization: "Bearer local-test-token", "content-type": "application/json" };
const show = "s-abcd0123", base = "https://example.test/v1/shows/" + show + "/";
const post = (path: string, data: unknown) => SELF.fetch(base + path, { headers, method: "POST", body: JSON.stringify(data) });
const get = (path: string) => SELF.fetch(base + path, { headers });
const toml = (title: string, id = show) => `schema_version=1\nid="${id}"\ntitle="${title}"\npublish=false\n`;
async function batch(title: string, revision: number, guard?: string, id = show, extra = "") {
  const operation_id = crypto.randomUUID();
  return { protocol_version: 3, action: "metadata.batch", operation_id, expected_revision: revision,
    payload: { show: { ...(guard ? { mode: "update", original_sha256: guard } : { mode: "create" }),
      toml:toml(title,id)+extra }, episodes: [] } };
}

test("a create-only retry detects another acceptance during R2 preparation", async () => {
  const id = "s-23456789";
  const create = mutationV3Schema.parse(await batch("original", 0, undefined, id));
  const other = mutationV3Schema.parse(await batch("competing", 0, undefined, id));
  await runInDurableObject(env.SHOWS.getByName(id), async (_instance: ShowDO, state) => {
    const bucket = env.MANAGEMENT_BUCKET;
    const interleaved = {
      get: bucket.get.bind(bucket),
      async head(key: string) {
        await acceptMutation(state.storage, bucket, "https://example.test", id, other);
        return bucket.head(key);
      },
    } as R2Bucket;
    await expect(acceptMutation(state.storage, interleaved, "https://example.test", id, create, true)).rejects.toBeInstanceOf(UncertainReplay);
  });
});

test("previews distinguish oversized UTF-8 files and whole requests from malformed input", async () => {
  const id = "s-3456789a";
  const request = (path: string, data: unknown) => SELF.fetch(base.replace(show, id) + path, { headers, method: "POST", body: JSON.stringify(data) });
  const large = "音".repeat(90000);
  for (const payload of [{show: {toml: large}, episodes: []}, {episodes: [{toml: large}]}, {episodes: [{toml: "a".repeat(1024 * 1024)}]}]) {
    const response = await request("preview", { protocol_version: 3, payload });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ issues: [{code: "preview_too_large"}] });
  }
  expect((await request("operations", await batch("original", 0, undefined, id))).status).toBe(200);
  const invalid = await request("preview", { protocol_version: 3, payload: { show: {toml: "a".repeat(256 * 1024)}, episodes: [] } });
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ issues: [{code: "malformed_input"}] });
});

test("SQLite filters, orders and pages the same visible Episodes used for Show info", async () => {
  const id = "s-789abcde", url = base.replace(show, id);
  const create = await batch("original", 0, undefined, id, 'timezone="Asia/Tokyo"\n');

  expect((await SELF.fetch(url + "operations", { headers, method: "POST", body: JSON.stringify(create) })).status).toBe(200);
  const midnight = Date.parse("2026-01-02T00:00:00+09:00");
  await runInDurableObject(env.SHOWS.getByName(id), (_instance: ShowDO, state) => {

    for (const n of [3, 4, 1, 2, 5, 6]) {
      const episode_id = "e-0000000" + n;
      const record = { record_version: 2, episode_id, deleted: n === 6, episode_number: n === 4 ? null : 2,
        title: n === 4 ? null : "東京 Bun_100%", status: n === 4 ? "draft" : n === 5 ? "publishing" : "scheduled",
        time: n === 4 ? null : { instant_ms: midnight + (n === 1 ? -1 : n === 5 ? 1 : 0) } };
      state.storage.sql.exec("INSERT INTO episode_versions(episode_id,revision,sha256,accepted_at_ms,episode_number,title,instant_ms) VALUES (?,1,?,0,?,?,?)",
        episode_id,"a".repeat(64),record.episode_number,record.title,record.time?.instant_ms ?? null);
      state.storage.sql.exec("INSERT INTO episodes(episode_id,guid,current_revision,deleted,status) VALUES (?,?,1,?,?)",episode_id,episode_id,+record.deleted,record.status);
    }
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
  await runInDurableObject(env.SHOWS.getByName(id), (_instance: ShowDO,state) => {
    state.storage.sql.exec("UPDATE episodes SET status='published' WHERE episode_id='e-00000003'");
  });
  expect((await SELF.fetch(url+"episodes?sort=oldest&status=scheduled&limit=1&cursor="+first.next_cursor,{headers})).status).toBe(409);
});

test("preview and acceptance agree on incomplete drafts without staging TOML", async () => {
  const create = await batch("First",0);
  const accepted = await (await post("operations",create)).json() as {targets:{sha256:string}[]};
  const change = await batch("Second",1,accepted.targets[0]!.sha256);
  const preview = await post("preview",{protocol_version:3,payload:change.payload});
  expect(await preview.json()).toMatchObject({changes:[{fields:["title"]}], validation_issues:expect.any(Array)});
  expect(await (await get("info")).json()).toMatchObject({revision:1});
  expect(await (await post("operations",change)).json()).toMatchObject({accepted_revision:2});
  expect(await (await post("operations",change)).json()).toMatchObject({acceptance:"already_accepted"});
  expect((await post("operations",await batch("Third",1,accepted.targets[0]!.sha256))).status).toBe(409);
  expect((await post("operations?retry=1",create)).status).toBe(409);
  expect((await env.MANAGEMENT_BUCKET.list({prefix:show+"/"})).objects.map(o=>o.key)).toEqual([show+"/"]);
});

const put = async (key: string, text: string) => {
  const bytes = new TextEncoder().encode(text);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  const stored = await env.MANAGEMENT_BUCKET.put(key, bytes, { customMetadata: { sha256 } });
  return { key, etag: stored!.httpEtag, size: bytes.length, sha256 };
};
const showToml = (showId: string) => `schema_version = 1\nid = "${showId}"\npublish = true\ntitle = "Show"\ndescription = "Description"\nwebsite = "https://example.com"\nlanguage = "en"\ntimezone = "UTC"\nartwork = "cover.png"\ncategories = [{name="Technology"}]\nexplicit = false\n`;

test("serial conversion checks the entire proposed batch before preview or acceptance", async () => {
  const showId = "s-01234567";
  const ids = ["e-01234567", "e-12345678", "e-23456789", "e-3456789a"];
  const episode = (id: string, index: number) => `schema_version = 1
id = "${id}"
show_id = "${showId}"
title = "Part ${index}"
publish = ${index !== 2}
published_at = ${index === 1 ? 2099 : 2020}-01-01T00:00:00Z
timezone = "UTC"
description = "Details"
`;
  await runInDurableObject(env.SHOWS.getByName(showId), async (_instance: ShowDO, { storage }) => {
    const bucket = env.MANAGEMENT_BUCKET;
    const accept = (operation_id: string, expected_revision: number, payload: object, action = "metadata.batch") =>
      acceptMutation(storage, bucket, "https://delivery.example.test", showId,
        mutationV3Schema.parse({
          protocol_version: 3, operation_id, expected_revision, action, payload,
        }));
    const create = crypto.randomUUID(), artwork = crypto.randomUUID(), add = crypto.randomUUID();
    const show = showToml(showId);
    const created = await accept(create, 0, { show: { mode: "create", toml: show }, episodes: [] });
    const cover = await put(`${showId}/_versions/${artwork}/cover.png`, "cover");
    await accept(artwork, 1, { logical_name: "cover.png", cover,
      facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } }, "cover.set");
    const episodes = await Promise.all(ids.map(async (id, i) => ({
      mode: "create", episode_id: id, guid: "urn:uuid:" + crypto.randomUUID(),
      toml:episode(id,i),
    })));
    const added = await accept(add, 2, { episodes });
    storage.sql.exec("UPDATE episodes SET deleted=1 WHERE episode_id=?", ids[3]!);
    const change = crypto.randomUUID();
    const serial = showToml(showId) + 'type = "serial"\n';
    const guard = { mode: "update", original_sha256: created.targets[0]!.sha256 };
    const preview = (edits: object[]) => managementRead(storage, showId, "preview", "", {
      protocol_version: 3, payload: { show: { ...guard, toml: serial }, episodes: edits },
    });
    const submit = (edits: object[]) => accept(change, 3, { show: { ...guard, toml:serial }, episodes: edits });
    const snapshot = () => ["show_control", "episodes", "publication_outcomes", "source_assets"].map(table =>
      storage.sql.exec(`SELECT * FROM ${table}`).toArray());
    const saved = snapshot();
    for (const call of [preview, submit]) {
      await expect(call([])).rejects.toThrow(/episode_number.*e-01234567  Part 0\ne-12345678  Part 1$/s);
    }
    const inline = [];
    for (const [i, id] of ids.slice(0, 2).entries()) {
      const update = { mode: "update", original_sha256: added.targets[i]!.sha256, episode_id: id,
        intent: "edit", proposed_at_ms: null };
      const toml = episode(id, i) + `episode_number = ${i + 1}\n`;
      inline.push({ ...update, toml });
    }
    await expect(preview(inline.slice(0, 1))).rejects.toThrow(/again:\ne-12345678  Part 1$/);
    await expect(submit(inline.slice(0, 1))).rejects.toThrow(/again:\ne-12345678  Part 1$/);
    await expect(preview(inline)).resolves.toMatchObject({ protocol_version: 3 });
    expect(snapshot()).toEqual(saved);
    await expect(submit(inline)).resolves.toMatchObject({ acceptance: "accepted", accepted_revision: 4 });
  });
});

test("preview and acceptance enforce the same new Episode identities", async () => {
  const showId = "s-56789abc";
  const send = (route: string, body: object) => SELF.fetch(`https://example.test/v1/shows/${showId}/${route}`, {
    method: "POST", headers: { "Castloop-Protocol":"3", authorization: "Bearer local-test-token", "content-type": "application/json" },
    body: JSON.stringify({ protocol_version: 3, ...body }),
  });
  const create = crypto.randomUUID(), artwork = crypto.randomUUID();
  const show = showToml(showId);
  const cover = await put(`${showId}/_versions/${artwork}/cover.png`, "cover");
  expect((await send("operations", { operation_id: create, expected_revision: 0, action: "metadata.batch",
    payload: { show: { mode: "create", toml: show }, episodes: [] } })).status).toBe(200);
  expect((await send("operations", { operation_id: artwork, expected_revision: 1, action: "cover.set",
    payload: { logical_name: "cover.png", cover, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } } })).status).toBe(200);

  const episode = (episode_id: string, guid = "urn:uuid:" + crypto.randomUUID()) => ({ mode: "create", episode_id, guid });
  const check = async (expected_revision: number, items: ReturnType<typeof episode>[], status: number) => {
    const operation_id = crypto.randomUUID();
    const inline = items.map(item => ({ ...item, toml: `schema_version=1\nid="${item.episode_id}"\nshow_id="${showId}"\n` }));
    const preview = await send("preview", { payload: { episodes: inline } });
    const commit = await send("operations", { operation_id, expected_revision, action: "metadata.batch", payload: { episodes: inline } });
    for (const response of [preview, commit]) {
      expect(response.status).toBe(status);
      if (status === 409) expect(await response.json()).toMatchObject({ issues: [{ code: "identity_conflict" }] });
      else await response.text();
    }
  };
  const first = episode("e-01234567"), second = episode("e-12345678");
  await check(2, [first], 200);
  await check(3, [episode(first.episode_id)], 409);
  await check(3, [episode(second.episode_id, first.guid)], 409);
  await check(3, [episode(second.episode_id, "not-a-guid")], 400);
  await check(3, [second, episode("e-23456789", second.guid)], 409);
  expect((await send("operations", { operation_id: crypto.randomUUID(), expected_revision: 3, action: "episode.delete",
    payload: { episode_id: first.episode_id, confirmed: true } })).status).toBe(200);
  await check(4, [episode(first.episode_id)], 409);
  await check(4, [episode(second.episode_id, first.guid)], 409);
  await check(4, [second, episode("e-23456789")], 200);
});
