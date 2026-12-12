/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { showInfoSchema, episodePageSchema } from "@castloop/domain";

const headers = { authorization: "Bearer local-test-token", "content-type": "application/json" };
const show = "s-abcd0123", base = "https://example.test/v1/shows/" + show + "/";
const post = (path: string, data: unknown) => SELF.fetch(base + path, { headers, method: "POST", body: JSON.stringify(data) });
const get = (path: string) => SELF.fetch(base + path, { headers });
const toml = (title: string) => `schema_version=1\nid="${show}"\ntitle="${title}"\npublish=false\n`;
async function batch(title: string, revision: number, guard?: string) {
  const operation_id = crypto.randomUUID();
  const key = `${show}/_versions/${operation_id}/show.toml`, bytes = new TextEncoder().encode(toml(title));
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  const obj = await env.MANAGEMENT_BUCKET.put(key, bytes);
  return { protocol_version: 1, action: "metadata.batch", operation_id, expected_revision: revision,
    payload: { show: { ...(guard ? { mode: "update", original_sha256: guard } : { mode: "create" }),
      metadata: { key, etag: obj!.httpEtag, size: bytes.length, sha256 } }, episodes: [] } };
}

test("guarded edits validate the target and never replay displaced intent", async () => {
  expect((await SELF.fetch(base + "info")).status).toBe(401);
  const a = await batch("original", 0);
  expect((await post("operations", a)).status).toBe(200);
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
