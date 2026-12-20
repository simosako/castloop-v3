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
import { canonicalToml, newGuid, publicationValue, type MetadataV2, type MutationV2 } from "@castloop/domain";
import { acceptMutation } from "../src/acceptance";
import { selectedEpisode, selectedShow } from "../src/versions";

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


const show = { schema_version: 1, id: showId, title: "番組", description: "description", website: "https://example.test",
  language: "ja", timezone: "Asia/Tokyo", artwork: "cover.png", explicit: false, categories: [{ name: "Music" }] } as const;
const episode = { schema_version: 1 as const, show_id: showId, id: episodeId, title: "episode",
  description: "description", publish: true, published_at: publicationValue("2026-12-01T12:00:00") };
const showToml = canonicalToml({ ...show, categories: [...show.categories] });
const batch = (expected_revision: number, payload: MetadataV2["payload"]): MetadataV2 => ({
  protocol_version: 2, operation_id: crypto.randomUUID(), expected_revision, action: "metadata.batch", payload
});
const create = () => batch(0, { show: { mode: "create", toml: showToml }, episodes: [] });
function submit(storage: DurableObjectStorage, op: MutationV2, replay = false) {
  return acceptMutation(storage, bucket, "https://example.test/", showId, op, replay);
}
async function artwork(expected_revision: number) {
  const operation_id = crypto.randomUUID();
  const cover = await put(`${showId}/_versions/${operation_id}/cover.png`);
  return { protocol_version: 2, operation_id, expected_revision, action: "cover.set", payload: {
    cover, logical_name: "cover.png", facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false }
  } } as const;
}

async function seed(storage: DurableObjectStorage) {
  const guid = newGuid();
  const created = await submit(storage, create());
  expect(created.validation_issues.map(issue => issue.path)).toEqual(["show.artwork"]);
  const cover = await artwork(1);
  expect((await submit(storage, cover)).validation_issues).toEqual([]);
  const add = batch(2, { episodes: [{ mode: "create", episode_id: episodeId, guid, toml: canonicalToml(episode) }] });
  expect((await submit(storage, add)).validation_issues.map(issue => issue.path)).toEqual([`episodes.${episodeId}.audio`]);
  return { guid, cover: cover.payload.cover, add };
}

test("schema 2 rejects invalid input, retains incomplete drafts and replays before stale guards", () => database(async storage => {
  const sql = storage.sql;
  await expect(submit(storage, batch(0, { show: { mode: "create", toml: "bad =" }, episodes: [] }))).rejects.toThrow();
  expect(sql.exec("SELECT * FROM show_control").toArray()).toEqual([]);
  const op = create();
  const first = await submit(storage, op);
  expect((await bucket.head(showId + "/"))?.size).toBe(0);
  expect(await submit(storage, op, true)).toEqual({ ...first, acceptance: "already_accepted" });
  await expect(submit(storage, { ...op, expected_revision: 1 })).rejects.toThrow("reused");
  await expect(submit(storage, create())).rejects.toThrow("already in use");
  const edit = (title: string) => batch(1, { show: { mode: "update", original_sha256: first.targets[0]!.sha256,
    toml: showToml.replace("番組", title) }, episodes: [] });
  expect((await submit(storage, edit("番組"))).acceptance).toBe("unchanged");
  const results = await Promise.allSettled([submit(storage, edit("A")), submit(storage, edit("B"))]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
  expect(sql.exec("SELECT COUNT(*) n FROM show_versions").one().n).toBe(2);
  expect(sql.exec("SELECT last_receipt FROM show_control").one().last_receipt).not.toContain("schema_version");
  await expect(submit(storage, op, true)).rejects.toThrow("displaced");
}));

test("media replacement preserves GUID, old delivery, latest media on text edits and cleanup guards", () => database(async storage => {
  const { guid, cover } = await seed(storage);
  const sql = storage.sql;
  const current = () => selectedEpisode(sql, episodeId, "current")!;
  const draft = current();
  expect(draft.metadata.timezone).toBe("Asia/Tokyo");
  expect(draft.instantMs).toBe(Date.parse("2026-12-01T03:00:00Z"));
  const first = await audio(3);
  expect((await submit(storage, first)).validation_issues).toEqual([]);
  sql.exec("UPDATE episodes SET published_revision=current_revision,status='published'");
  sql.exec("UPDATE show_control SET published_revision=current_revision");
  const replacement = await audio(4);
  const updated = await submit(storage, replacement);
  expect(updated.targets[0]!.sha256).toBe(draft.sha256);
  expect((await submit(storage, replacement, true)).acceptance).toBe("already_accepted");
  await expect(submit(storage, await audio(4))).rejects.toThrow("revision");
  const newArt = await artwork(5);
  await submit(storage, newArt);
  expect(selectedShow(sql, "current")?.asset).toBe(newArt.payload.cover.key);
  expect(selectedShow(sql, "published")?.asset).toBe(cover.key);
  const titleEdit = batch(3, { episodes: [{ mode: "update", episode_id: episodeId,
    original_sha256: draft.sha256, intent: "edit", proposed_at_ms: null, toml: canonicalToml({ ...episode, title: "updated" }) }] });
  expect((await submit(storage, titleEdit)).accepted_revision).toBe(7);
  expect(current()).toMatchObject({ guid, asset: replacement.payload.audio.key, metadata: { title: "updated" } });
  expect(selectedEpisode(sql, episodeId, "published")).toMatchObject({ guid, asset: first.payload.audio.key });
  const refs = [cover, first.payload.audio, replacement.payload.audio, newArt.payload.cover];
  const claim = () => claimMedia(storage, showId, crypto.randomUUID(), refs, 1, later);
  expect(claim().claimed).toEqual([]);
  sql.exec("UPDATE episodes SET published_revision=current_revision");
  sql.exec("UPDATE show_control SET published_revision=current_revision");
  expect(claim().claimed).toEqual([cover, first.payload.audio]);
  expect(sql.exec("SELECT COUNT(*) n FROM episode_versions").one().n).toBe(4);
}));

test("a failed version insert rolls back registration, pointers, outcomes and receipt", () => database(async storage => {
  await seed(storage);
  const sql = storage.sql;
  const before = sql.exec("SELECT * FROM show_control").one();
  const outcomes = sql.exec("SELECT * FROM publication_outcomes").toArray();
  const op = await audio(3);
  sql.exec(`CREATE TRIGGER reject_version BEFORE INSERT ON episode_versions
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
  await expect(submit(storage, op)).rejects.toThrow();
  expect(sql.exec("SELECT * FROM show_control").one()).toEqual(before);
  expect(sql.exec("SELECT * FROM publication_outcomes").toArray()).toEqual(outcomes);
  expect(sql.exec("SELECT COUNT(*) n FROM source_assets WHERE kind='audio'").one().n).toBe(0);
  expect(selectedEpisode(sql, episodeId, "current")?.revision).toBe(3);
  sql.exec("DROP TRIGGER reject_version");
  expect((await submit(storage, op)).accepted_revision).toBe(4);
}));

test("logical deletion reserves identities, keeping assets until withdrawal succeeds", () => database(async storage => {
  const { guid, cover, add } = await seed(storage);
  const sql = storage.sql;
  const upload = await audio(3);
  await submit(storage, upload);
  const claim = () => claimMedia(storage, showId, crypto.randomUUID(), [upload.payload.audio, cover], 1, later);
  await submit(storage, { protocol_version: 2, operation_id: crypto.randomUUID(), expected_revision: 4,
    action: "episode.delete", payload: { episode_id: episodeId, confirmed: true } });
  expect(claim().claimed).toEqual([]);
  await expect(submit(storage, batch(5, add.payload))).rejects.toThrow("already in use");
  await expect(submit(storage, batch(5, { episodes: [{ mode: "create", episode_id: "e-12345678", guid,
    toml: canonicalToml({ ...episode, id: "e-12345678" }) }] }))).rejects.toThrow("GUID");
  sql.exec("UPDATE publication_outcomes SET state='applied' WHERE target=?", episodeId);
  expect(claim().claimed).toEqual([upload.payload.audio]);
  await submit(storage, { protocol_version: 2, operation_id: crypto.randomUUID(), expected_revision: 5,
    action: "show.delete", payload: { confirmed: true } });
  expect(claim().claimed).toEqual([]);
  sql.exec("UPDATE publication_outcomes SET state='applied' WHERE target='show-withdrawal'");
  expect(claim().claimed).toEqual([cover]);
  await expect(submit(storage, create())).rejects.toThrow("deleted");
  expect(sql.exec("SELECT COUNT(*) n FROM episode_versions").one().n).toBe(2);
}));
