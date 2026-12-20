/// <reference types="@cloudflare/vitest-plugin/types" />
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { initializeSchema2 } from "../src/storage";

import { canonicalToml, publicationValue } from "@castloop/domain";
import { prepareVersion, insertEpisodeVersion, insertShowVersion, selectedEpisode, selectedShow } from "../src/versions";

function inDatabase(run: (storage: DurableObjectStorage) => void | Promise<void>) {
  return runInDurableObject(env.SHOWS.get(env.SHOWS.newUniqueId()), async (_instance: ShowDO, state) => {
    await state.storage.deleteAll();
    await run(state.storage);
  });
}

test("schema 2 initializes once and survives reopen", () => inDatabase(storage => {
  initializeSchema2(storage);
  storage.sql.exec("INSERT INTO rebuild(singleton,hold_id,phase) VALUES (1,'active','pending')");
  initializeSchema2(storage);
  expect(storage.sql.exec("SELECT schema_version FROM schema_meta").one().schema_version).toBe(2);
  expect(storage.sql.exec("SELECT hold_id FROM rebuild").one().hold_id).toBe("active");
}));

test("rejects schema 1, unknown and missing versions without writing", async () => {
  for (const version of [1, 3, null]) await inDatabase(storage => {
    const sql = storage.sql;
    sql.exec("CREATE TABLE old_data(value TEXT)");
    sql.exec("INSERT INTO old_data VALUES ('preserve')");
    if (version) {
      sql.exec("CREATE TABLE schema_meta(singleton INTEGER PRIMARY KEY, schema_version INTEGER)");
      sql.exec("INSERT INTO schema_meta VALUES(1,?)", version);
    }
    const before = sql.exec("SELECT * FROM sqlite_master").toArray();
    expect(() => initializeSchema2(storage)).toThrow("fresh deployment");
    expect(sql.exec("SELECT * FROM sqlite_master").toArray()).toEqual(before);
    expect(sql.exec("SELECT value FROM old_data").one().value).toBe("preserve");
  });
});

test("typed versions preserve drafts, categories, ordered history and published selection", () => inDatabase(async storage => {
  initializeSchema2(storage);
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
