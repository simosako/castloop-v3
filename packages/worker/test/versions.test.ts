/// <reference types="@cloudflare/vitest-plugin/types" />
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { initializeSchema } from "../src/storage";

import { canonicalToml, publicationValue } from "@castloop/domain";
import { versionSnapshot, episodePageSql, prepareVersion, insertEpisodeVersion, insertShowVersion, selectedEpisode, selectedShow } from "../src/versions";

function inDatabase(run: (storage: DurableObjectStorage) => void | Promise<void>) {
  return runInDurableObject(env.SHOWS.get(env.SHOWS.newUniqueId()), async (_instance: ShowDO, state) => {
    await state.storage.deleteAll();
    await run(state.storage);
  });
}

test("schema 3 initializes once and survives reopen", () => inDatabase(storage => {
  initializeSchema(storage);
  storage.sql.exec("INSERT INTO rebuild(singleton,hold_id,phase) VALUES (1,'active','pending')");
  initializeSchema(storage);
  expect(storage.sql.exec("SELECT schema_version FROM schema_meta").one().schema_version).toBe(3);
  expect(storage.sql.exec("SELECT hold_id FROM rebuild").one().hold_id).toBe("active");
}));

test("rejects schema 1, unknown and missing versions without writing", async () => {
  for (const version of [1, 4, null]) await inDatabase(storage => {
    const sql = storage.sql;
    sql.exec("CREATE TABLE old_data(value TEXT)");
    sql.exec("INSERT INTO old_data VALUES ('preserve')");
    if (version) {
      sql.exec("CREATE TABLE schema_meta(singleton INTEGER PRIMARY KEY, schema_version INTEGER)");
      sql.exec("INSERT INTO schema_meta VALUES(1,?)", version);
    }
    const before = sql.exec("SELECT * FROM sqlite_master").toArray();
    expect(() => initializeSchema(storage)).toThrow("fresh deployment");
    expect(sql.exec("SELECT * FROM sqlite_master").toArray()).toEqual(before);
    expect(sql.exec("SELECT value FROM old_data").one().value).toBe("preserve");
  });
});

test("typed versions preserve drafts, categories, ordered history and published selection", () => inDatabase(async storage => {
  initializeSchema(storage);
  const sql = storage.sql;
  const show = { schema_version: 1 as const, id: "s-01234567", publish: true, title: "番組", explicit: false,
    categories: [{ name: "Music", subcategory: "" }, { name: "Arts" }], admin: { name: "" } };
  const episode = { schema_version: 1 as const, id: "e-01234567", show_id: show.id, publish: true,
    episode_number: 1, explicit: false, timezone: "America/New_York", published_at: publicationValue("2026-11-01T01:30:00-04:00") };
  const stamp = { revision: 1, acceptedAt: 1 };
  const first = await prepareVersion(show, null);
  const item = await prepareVersion(episode, null);
  const instantMs = Date.parse("2026-11-01T05:30:00Z");
  storage.transactionSync(() => {
    insertShowVersion(sql, { ...first, ...stamp });
    insertEpisodeVersion(sql, { ...item, ...stamp, instantMs });
    sql.exec(`INSERT INTO show_control(singleton,show_id,revision,current_revision,published_revision,delivery_base,accepted_at_ms)
      VALUES(1,?,1,1,1,'https://example.test',1)`, show.id);
    sql.exec("INSERT INTO episodes(episode_id,guid,current_revision,status) VALUES(?,'stable',1,'draft')", episode.id);
  });
  expect(selectedEpisode(sql, episode.id, "published")).toBeNull();
  const current = selectedEpisode(sql, episode.id, "current")!;
  expect(canonicalToml(current.metadata)).toBe(canonicalToml(episode));
  expect(current.instantMs).toBe(instantMs);
  expect(current.sha256).toBe(item.sha256);
  const draft = await prepareVersion({ schema_version: 1, id: show.id, admin: {}, categories: [] }, null);
  insertShowVersion(sql, { ...draft, revision: 2, acceptedAt: 2 });
  sql.exec("UPDATE show_control SET revision=2,current_revision=2");
  expect(selectedShow(sql, "published")?.metadata).toEqual(show);
  expect(selectedShow(sql, "current")?.metadata).toEqual(draft.metadata);
  expect(() => storage.transactionSync(() => {
    insertShowVersion(sql, { ...first, revision: 3, acceptedAt: 3 });
    sql.exec("UPDATE show_control SET current_revision=3");
    insertShowVersion(sql, { ...first, ...stamp });
  })).toThrow();
  expect(selectedShow(sql, "current")?.revision).toBe(2);
  expect(sql.exec("SELECT COUNT(*) n FROM show_versions").one().n).toBe(2);
}));

test("1,000 Episodes with history use indexed selected versions and revision-bound pages", () => inDatabase(async storage => {
  initializeSchema(storage);
  const sql = storage.sql;
  const show = await prepareVersion({ schema_version: 1, id: "s-01234567" }, null);
  insertShowVersion(sql, { ...show, revision: 1, acceptedAt: 1 });
  sql.exec(`INSERT INTO show_control(singleton,show_id,revision,current_revision,delivery_base,accepted_at_ms)
    VALUES(1,?,4,1,'https://example.test',1)`, show.metadata.id);
  sql.exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1000)
    INSERT INTO episode_versions(episode_id,revision,sha256,accepted_at_ms,title)
    SELECT printf('e-%08d',i),r,?,1,CASE WHEN r=4 THEN 'current' ELSE 'history' END
    FROM ids CROSS JOIN (SELECT 2 r UNION ALL SELECT 3 UNION ALL SELECT 4)`, "a".repeat(64));
  sql.exec(`INSERT INTO episodes(episode_id,guid,current_revision,published_revision,status)
    SELECT episode_id,episode_id,4,3,'draft' FROM episode_versions WHERE revision=4`);
  const plan = sql.exec("EXPLAIN QUERY PLAN " + episodePageSql, "").toArray().map(row => row.detail).join("\n");
  expect(plan).toMatch(/SEARCH v USING INDEX .*episode_id=\? AND revision=\?/);
  const page = versionSnapshot(storage, show.metadata.id);
  expect(page.entries).toHaveLength(100);
  expect(page.entries[99]).toMatchObject({ episode_id: "e-00000099", toml: expect.stringContaining("current") });
  expect(versionSnapshot(storage, show.metadata.id, page.next_cursor!).entries[0]?.episode_id).toBe("e-00000100");
  sql.exec("UPDATE show_control SET revision=5");
  expect(() => versionSnapshot(storage, show.metadata.id, page.next_cursor!)).toThrow("pull again");
}));

test("snapshot counts UTF-8 and escaped bytes, preserving every entry across the byte boundary", () => inDatabase(async storage => {
  initializeSchema(storage);
  const sql = storage.sql;
  const show = await prepareVersion({ schema_version: 1, id: "s-01234567" }, null);
  insertShowVersion(sql, { ...show, revision: 1, acceptedAt: 1 });
  sql.exec(`INSERT INTO show_control(singleton,show_id,revision,current_revision,delivery_base,accepted_at_ms)
    VALUES(1,?,2,1,'https://example.test',1)`, show.metadata.id);
  for (let i = 0; i < 7; i++) {
    const id = "e-0000000" + i;
    const item = await prepareVersion({ schema_version: 1, id, show_id: show.metadata.id, description: '話"'.repeat(42500) }, null);
    insertEpisodeVersion(sql, { ...item, revision: 2, acceptedAt: 1, instantMs: null });
    sql.exec("INSERT INTO episodes(episode_id,guid,current_revision,status,deleted) VALUES(?,?,2,'draft',?)", id, id, Number(i === 6));
  }
  const first = versionSnapshot(storage, show.metadata.id);
  expect(first.next_cursor).toBeTruthy();
  const second = versionSnapshot(storage, show.metadata.id, first.next_cursor!);
  for (const page of [first, second]) expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThanOrEqual(1024 ** 2);
  const all = [...first.entries, ...second.entries];
  expect(all).toHaveLength(8);
  expect(new Set(all.map(item => item.episode_id)).size).toBe(8);
  expect(all.at(-1)).toEqual({ episode_id: "e-00000006", deleted: true });
}));

test("upgrades populated v0.3.0 metadata in place and preserves it on reopen", () => inDatabase(async storage => {
  initializeSchema(storage);
  const sql = storage.sql;
  // Recreate the v0.3.0 layout before inserting any records.
  sql.exec("DROP TABLE show_transfer");
  sql.exec("ALTER TABLE episodes DROP COLUMN guid_permalink");
  sql.exec("UPDATE schema_meta SET schema_version=2");
  const show = { schema_version: 1 as const, id: "s-01234567" };
  const episode = { schema_version: 1 as const, id: "e-01234567", show_id: show.id };
  const key = show.id + "/" + episode.id + "/_versions/" + crypto.randomUUID() + "/audio.mp3";
  insertShowVersion(sql, { ...await prepareVersion(show, null), revision: 1, acceptedAt: 1 });
  sql.exec(`INSERT INTO show_control(singleton,show_id,revision,current_revision,published_revision,delivery_base,last_receipt,accepted_at_ms)
    VALUES(1,?,3,1,1,'https://example.org','{"response":{"protocol_version":2}}',3)`, show.id);
  sql.exec(`INSERT INTO source_assets(object_key,kind,episode_id,size,etag,mime,duration_ms,registered_at_ms,stored_at_ms,state)
    VALUES(?,'audio',?,100,'etag','audio/mpeg',500,2,2,'present')`, key, episode.id);
  for (const revision of [2, 3])
    insertEpisodeVersion(sql, { ...await prepareVersion({ ...episode, title: "Version " + revision }, key),
      instantMs: null, revision, acceptedAt: revision });
  sql.exec(`INSERT INTO episodes VALUES(?,'stable',3,2,0,'published')`, episode.id);
  sql.exec("INSERT INTO delivery_refs VALUES(?,2,?,?)", episode.id, key, show.id + "/" + episode.id + "/audio.mp3");
  const snapshot = () => ["show_control", "show_versions", "episode_versions", "source_assets", "delivery_refs"]
    .map(table => sql.exec("SELECT * FROM " + table).toArray());
  const before = snapshot();
  for (let open = 0; open < 2; open++) {
    initializeSchema(storage);
    expect(snapshot()).toEqual(before);
    expect(sql.exec("SELECT schema_version FROM schema_meta").one().schema_version).toBe(3);
    expect(sql.exec("SELECT * FROM show_transfer").toArray()).toEqual([]);
    expect(selectedEpisode(sql, episode.id, "published")).toMatchObject({ revision: 2, guid: "stable", isPermaLink: false, asset: key });
    expect(selectedEpisode(sql, episode.id, "current")).toMatchObject({ revision: 3, guid: "stable", isPermaLink: false, asset: key });
  }
}));
