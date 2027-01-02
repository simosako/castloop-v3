import { afterEach, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { episodeSchema, parseToml, showSchema } from "@podaerie/domain";
import { abandonPendingOperation, assertNoPendingOperations, decidePull, ensureEmptyStateFile, initWorkspace, installPulledFile, newEpisode, newShow, readPendingOperation, removePendingOperation, resolveShowId, resolveWorkspaceShows, savePendingOperation } from "../src/workspace";
import { prepareMetadataBatch, refreshTarget, applyTimezoneNormalization, localObservation, planMetadataPush, preflightMetadata, prepareTimezoneNormalization, pullShow, recordAcceptedOperation, recoverReidentification, reidentifyEpisodeDraft, reidentifyShowDraft, saveImportBaseline } from "../src/metadata";
import type { MutationV4 as Operation } from "@podaerie/domain";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

test("initializes a workspace and creates valid unpublished show and episode drafts", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  const episodeId = await newEpisode(root, showId);
  const show = showSchema.parse(parseToml(await readFile(join(root, showId, "show.toml"), "utf8")));
  const episode = episodeSchema.parse(parseToml(await readFile(join(root, showId, episodeId, "episode.toml"), "utf8")));
  expect(show.publish).toBe(false);
  expect(episode.publish).toBe(false);
  expect(episode.show_id).toBe(show.id);
  await expect(newEpisode(root, "../../escape")).rejects.toThrow();
});

test("new drafts do not reuse synced or pending IDs when local directories are absent", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-reserved-ids-")); dirs.push(root);
  await initWorkspace(root);
  const oldShow = "s-01234567", newShowId = "s-12345678", oldEpisode = "e-01234567", pendingEpisode = "e-23456789", newEpisodeId = "e-3456789a";
  const ref = { key: "key", etag: '"etag"', size: 1, sha256: "a".repeat(64) };
  const file = { sha256: ref.sha256, deleted: true };
  const statePath = join(root, ".podaerie", "state.json");
  await writeFile(statePath, JSON.stringify({ version: 1, shows: { [oldShow]: { revision: 1, files: { "show.toml": file } } } }));
  const showCandidates = [oldShow, newShowId];
  expect(await newShow(root, () => showCandidates.shift()!)).toBe(newShowId);
  await expect(readFile(join(root, oldShow, "show.toml"))).rejects.toThrow();
  await writeFile(statePath, JSON.stringify({ version: 1, shows: {
    [oldShow]: { revision: 1, files: { "show.toml": file } },
    [newShowId]: { revision: 1, files: { "show.toml": file, [`${oldEpisode}/episode.toml`]: file } },
  } }));
  await savePendingOperation(root, newShowId, { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 1, action: "metadata.batch",
    payload: { episodes: [{ mode: "create", episode_id: pendingEpisode, toml:"source", guid: "urn:uuid:" + crypto.randomUUID() }] } });
  const episodeCandidates = [oldEpisode, pendingEpisode, newEpisodeId];
  expect(await newEpisode(root, newShowId, () => episodeCandidates.shift()!)).toBe(newEpisodeId);
  await expect(readFile(join(root, newShowId, oldEpisode, "episode.toml"))).rejects.toThrow();
  await expect(readFile(join(root, newShowId, pendingEpisode, "episode.toml"))).rejects.toThrow();
});

test("reidentifying an Episode preserves its local media and original TOML", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-reidentify-")); dirs.push(root);
  await initWorkspace(root);
  const show = await newShow(root), episode = await newEpisode(root, show);
  const path = join(root, show, episode, "episode.toml");
  await writeFile(path, `schema_version = 1\nid = "${episode}"\nshow_id = "${show}"\ntitle = "Example"\npublished_at = 2026-11-01T12:00:00+09:00\n# keep this in backup\n`);
  await writeFile(join(root, show, episode, "local.mp3"), "audio");
  const original = await readFile(path);
  await expect(reidentifyEpisodeDraft(root, show, episode, Buffer.from("stale"))).rejects.toThrow("changed after");
  expect(await readFile(path)).toEqual(original);
  const changed = await reidentifyEpisodeDraft(root, show, episode, original);
  expect(changed.episodeId).not.toBe(episode);
  expect(await readFile(changed.backup)).toEqual(original);
  expect(await readFile(join(root, show, changed.episodeId, "local.mp3"), "utf8")).toBe("audio");
  const metadata = episodeSchema.parse(parseToml(await readFile(changed.path, "utf8")));
  expect(metadata).toMatchObject({ id: changed.episodeId, show_id: show, title: "Example" });
  expect(String(metadata.published_at)).toContain("2026-11-01T12:00:00+09:00");
  await expect(readFile(path)).rejects.toThrow();
});

test("reidentifying a Show updates Episode ownership and preserves original files", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-show-reidentify-")); dirs.push(root);
  await initWorkspace(root);
  const show = await newShow(root), episode = await newEpisode(root, show);
  const showPath = join(root, show, "show.toml"), episodePath = join(root, show, episode, "episode.toml");
  const showBytes = await readFile(showPath), episodeBytes = await readFile(episodePath);
  await writeFile(join(root, show, episode, "local.mp3"), "audio");
  await expect(reidentifyShowDraft(root, show, showBytes, [])).rejects.toThrow("Episode drafts changed");
  expect(await readFile(showPath)).toEqual(showBytes);
  const changed = await reidentifyShowDraft(root, show, showBytes, [{ episodeId: episode, bytes: episodeBytes }]);
  expect(changed.showId).not.toBe(show);
  expect(showSchema.parse(parseToml(await readFile(join(root, changed.showId, "show.toml"), "utf8"))).id).toBe(changed.showId);
  expect(episodeSchema.parse(parseToml(await readFile(join(root, changed.showId, episode, "episode.toml"), "utf8"))).show_id).toBe(changed.showId);
  expect(await readFile(join(root, changed.showId, episode, "local.mp3"), "utf8")).toBe("audio");
  expect(await readFile(changed.backups[0]!)).toEqual(showBytes);
  expect(await readFile(changed.backups[1]!)).toEqual(episodeBytes);
});

test("a failed Show reidentification restores already changed TOML and the original directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-show-reidentify-failure-")); dirs.push(root);
  await initWorkspace(root);
  const show = await newShow(root), episode = await newEpisode(root, show);
  const showPath = join(root, show, "show.toml"), episodePath = join(root, show, episode, "episode.toml");
  const showBytes = await readFile(showPath), episodeBytes = await readFile(episodePath);
  for (let i = 0; i < 1000; i++) await writeFile(`${episodePath}.bak${i ? `.${i}` : ""}`, "existing backup");
  await expect(reidentifyShowDraft(root, show, showBytes, [{ episodeId: episode, bytes: episodeBytes }])).rejects.toThrow("Could not create a unique backup");
  expect(await readFile(showPath)).toEqual(showBytes);
  expect(await readFile(episodePath)).toEqual(episodeBytes);
  expect(await readFile(`${episodePath}.bak`, "utf8")).toBe("existing backup");
});

test("interrupted Show ID change restores mixed TOML, but never overwrites later edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-id-recovery-")); dirs.push(root);
  await initWorkspace(root);
  const show = await newShow(root), episode = await newEpisode(root, show), next = "s-01234567";
  const originalShow = await readFile(join(root, show, "show.toml")), originalEpisode = await readFile(join(root, show, episode, "episode.toml"));
  const changedShow = Buffer.from(originalShow.toString().replace(show, next));
  const changedEpisode = Buffer.from(originalEpisode.toString().replace(show, next));
  await writeFile(join(root, show, episode, "audio.mp3"), "audio");
  const record = { version: 1, kind: "show", showId: show, oldId: show, newId: next, files: [
    { relative: "show.toml", original: originalShow.toString("base64"), replacement: changedShow.toString("base64") },
    { relative: join(episode, "episode.toml"), original: originalEpisode.toString("base64"), replacement: changedEpisode.toString("base64") },
  ] };
  await writeFile(join(root, ".podaerie", "reidentify.json"), JSON.stringify(record));
  await rename(join(root, show), join(root, next));
  await writeFile(join(root, next, "show.toml"), changedShow);
  await writeFile(join(root, next, episode, "episode.toml"), "administrator edit");
  await expect(recoverReidentification(root)).rejects.toThrow("was edited");
  expect(await readFile(join(root, next, "show.toml"))).toEqual(changedShow);
  expect(await readFile(join(root, next, episode, "episode.toml"), "utf8")).toBe("administrator edit");
  await writeFile(join(root, next, episode, "episode.toml"), originalEpisode);
  expect(await recoverReidentification(root)).toEqual({ oldId: show, newId: next });
  expect(await readFile(join(root, show, "show.toml"))).toEqual(originalShow);
  expect(await readFile(join(root, show, episode, "episode.toml"))).toEqual(originalEpisode);
  expect(await readFile(join(root, show, episode, "audio.mp3"), "utf8")).toBe("audio");
  expect(await recoverReidentification(root)).toBeNull();
});

test("pull decisions preserve divergent edits and tombstones", () => {
  expect(decidePull("a", "a", "a")).toBe("keep");
  expect(decidePull("a", "b", "a")).toBe("keep");
  expect(decidePull("a", "a", "b")).toBe("install");
  expect(decidePull("a", "b", "b")).toBe("keep");
  expect(decidePull("a", "b", "c")).toBe("backup-and-install");
  expect(decidePull(null, "local", "remote")).toBe("backup-and-install");
  expect(decidePull("a", "b", null)).toBe("tombstone");
});

test("install preserves existing backups and refuses to replace a missing source", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  const path = join(root, "show.toml");
  await writeFile(path, "local");
  await writeFile(`${path}.bak`, "older");
  expect(await installPulledFile(path, new TextEncoder().encode("remote"), true)).toBe(`${path}.bak.1`);
  expect(await readFile(`${path}.bak`, "utf8")).toBe("older");
  expect(await readFile(`${path}.bak.1`, "utf8")).toBe("local");
  expect(await readFile(path, "utf8")).toBe("remote");
  await expect(installPulledFile(join(root, "missing"), new TextEncoder().encode("x"), true)).rejects.toThrow();
  await expect(readFile(join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("preflight validates every targeted TOML and preserves source bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  const episodeId = await newEpisode(root, showId);
  const showPath = join(root, showId, "show.toml");
  const episodePath = join(root, showId, episodeId, "episode.toml");
  const files = [{ path: showPath, kind: "show" as const, showId }, { path: episodePath, kind: "episode" as const, showId, episodeId }];
  const checked = await preflightMetadata(files);
  expect(Buffer.from(checked[0]!.bytes).toString()).toBe(await readFile(showPath, "utf8"));
  await writeFile(episodePath, 'schema_version = 1\nid = "e-01234567"\nshow_id = "s-01234567"\nunknown = true\n');
  await expect(preflightMetadata(files)).rejects.toThrow(episodePath);
});

test("pull stages a consistent snapshot, preserves divergent local edits and does not fetch tombstones", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = "s-01234567";
  const episodeId = "e-01234567";
  const path = join(root, showId, "show.toml");
  const content = (title: string) => Buffer.from(`schema_version = 1\nid = "${showId}"\ntitle = "${title}"\n`);
  const epBytes = Buffer.from(`schema_version = 1\nid = "${episodeId}"\nshow_id = "${showId}"\n`);
  const ref = (key: string, bytes: Buffer) => ({ key, etag: '"etag"', size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  let showBytes = content("original");
  let revision = 1;
  let deleted = false;
  const deps = {
    async getPage() { return { protocol_version:4,show_id:showId,revision,entries:[
      {episode_id:null,deleted:false,toml:showBytes.toString(),sha256:ref("show",showBytes).sha256},
      deleted ? {episode_id:episodeId,deleted} : {episode_id:episodeId,deleted,toml:epBytes.toString(),sha256:ref("ep",epBytes).sha256}
    ],next_cursor:null}; }
  };
  await pullShow(root, showId, deps);
  expect(await readFile(path, "utf8")).toBe(showBytes.toString());
  const local = content("local edit");
  await writeFile(path, local);
  revision = 2;
  showBytes = content("remote edit");
  deleted = true;

  const result = await pullShow(root, showId, deps);
  expect(await readFile(path, "utf8")).toBe(showBytes.toString());
  expect(await readFile(`${path}.bak`, "utf8")).toBe(local.toString());
  expect(result.tombstones).toEqual([`${episodeId}/episode.toml`]);

  expect(JSON.parse(await readFile(join(root, ".podaerie/state.json"), "utf8")).shows[showId].revision).toBe(2);
});

test("revision drift between pages leaves local files and baseline unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = "s-01234567";
  const baseline = await readFile(join(root, ".podaerie/state.json"), "utf8");
  const ref = { key: "show", etag: '"etag"', size: 1, sha256: "a".repeat(64) };
  const deps = {
    async getPage(cursor?: string) { return { protocol_version: 4, show_id: showId, revision:cursor?2:1,
      entries:[{episode_id:cursor?"e-01234567":null,deleted:true}],next_cursor:cursor?null:"next"}; }
  };
  await expect(pullShow(root, showId, deps)).rejects.toThrow("changed during pull");
  expect(await readFile(join(root, ".podaerie/state.json"), "utf8")).toBe(baseline);
  await expect(readFile(join(root, showId, "show.toml"))).rejects.toThrow();
});

test("a later backup failure leaves every pulled file and baseline unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = "s-01234567", episodeId = "e-01234567";
  const showPath = join(root, showId, "show.toml"), episodePath = join(root, showId, episodeId, "episode.toml");
  const show = (title: string) => Buffer.from(`schema_version = 1\nid = "${showId}"\ntitle = "${title}"\n`);
  const episode = (title: string) => Buffer.from(`schema_version = 1\nid = "${episodeId}"\nshow_id = "${showId}"\ntitle = "${title}"\n`);
  const ref = (key: string, bytes: Buffer) => ({ key, etag: '"etag"', size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  let revision = 1, showBytes = show("original"), episodeBytes = episode("original");
  const deps = {
    async getPage() { return { protocol_version: 4, show_id: showId, revision,entries:[
      {episode_id:null,deleted:false,toml:showBytes.toString(),sha256:ref("show",showBytes).sha256},
      {episode_id:episodeId,deleted:false,toml:episodeBytes.toString(),sha256:ref("ep",episodeBytes).sha256}
    ],next_cursor:null}; }
  };
  await pullShow(root, showId, deps);
  const baseline = await readFile(join(root, ".podaerie/state.json"));
  const localShow = show("local"), localEpisode = episode("local");
  await writeFile(showPath, localShow);
  await writeFile(episodePath, localEpisode);
  await Promise.all(Array.from({ length: 1000 }, (_, n) => mkdir(`${episodePath}.bak${n ? `.${n}` : ""}`)));
  revision = 2; showBytes = show("remote"); episodeBytes = episode("remote");
  await expect(pullShow(root, showId, deps)).rejects.toThrow("Could not back up");
  expect(await readFile(showPath)).toEqual(localShow);
  expect(await readFile(episodePath)).toEqual(localEpisode);
  expect(await readFile(`${showPath}.bak`)).toEqual(localShow);
  expect(await readFile(join(root, ".podaerie/state.json"))).toEqual(baseline);
});

test("timezone normalization preserves the existing episode zone and backs up original bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  const path = join(root, "episode.toml");
  const original = Buffer.from('# Keep this comment\nschema_version = 1\nid = "e-01234567"\nshow_id = "s-01234567"\npublished_at = 2026-11-01T01:30:00-04:00\n');
  await writeFile(path, original);
  const preview = prepareTimezoneNormalization(original, "Asia/Tokyo", "America/New_York");
  expect(preview.insertedTimezone).toBe("America/New_York");
  expect(await applyTimezoneNormalization(path, preview)).toBe(`${path}.bak`);
  expect(await readFile(`${path}.bak`)).toEqual(original);
  const episode = episodeSchema.parse(parseToml(await readFile(path, "utf8")));
  expect(episode.timezone).toBe("America/New_York");
  expect(String(episode.published_at)).toContain("-04:00");
  const alreadyNormalized = await readFile(path);
  const unchanged = prepareTimezoneNormalization(alreadyNormalized, "Asia/Tokyo");
  expect(unchanged.insertedTimezone).toBeNull();
  expect(Buffer.from(unchanged.normalized)).toEqual(alreadyNormalized);
  await writeFile(path, original);
  const stalePreview = prepareTimezoneNormalization(original, "Asia/Tokyo");
  await writeFile(path, "changed");
  await expect(applyTimezoneNormalization(path, stalePreview)).rejects.toThrow("changed after");
  expect(await readFile(path, "utf8")).toBe("changed");
});

test("push preflights the encoded inline batch including all TOML", () => {
  const showId = "s-01234567";
  const plan = { showId, baseline: undefined, show: null, showSource: null, episodes: [] };
  const bytes = new Uint8Array(256 * 1024).fill(97);
  const episodes = Array.from({ length: 4 }, (_, i) => ({
    file: { path: "episode.toml", kind: "episode" as const, showId, episodeId: "e-" + String(i).padStart(8, "0"), bytes },
    baseline: undefined, preview: { original: bytes, normalized: bytes, insertedTimezone: null }, at: null,
  }));
  expect(prepareMetadataBatch(plan, episodes.slice(0, 3), false, false).payload.episodes).toHaveLength(3);
  expect(() => prepareMetadataBatch(plan, episodes, false, false)).toThrow("episode.toml");
});

test("a 1 MiB request leaves room for a readable receipt and one extra byte is rejected before saving", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-limit-")); dirs.push(root);
  await initWorkspace(root);
  const showId = "s-01234567";
  const episodes = Array.from({length:4},(_,i)=>({mode:"create" as const,episode_id:"e-0000000"+i,
    guid:"urn:uuid:"+crypto.randomUUID(),toml:i===3?"あ":"a".repeat(256*1024)}));
  const operation:Operation={protocol_version:4,operation_id:crypto.randomUUID(),expected_revision:0,action:"metadata.batch",payload:{episodes}};
  episodes[3]!.toml+="x".repeat(1024*1024-Buffer.byteLength(JSON.stringify(operation)));
  const saved = await savePendingOperation(root, showId, operation, "f".repeat(64));
  expect(await readPendingOperation(root, operation.operation_id)).toEqual(saved);
  await removePendingOperation(root, operation.operation_id);
  episodes[3]!.toml += "x";
  await expect(savePendingOperation(root, showId, operation)).rejects.toThrow("1 MiB");
  await expect(assertNoPendingOperations(root, [showId])).resolves.toBeUndefined();
});

test("pending receipts preserve exact retry intent and reject tampering or ID reuse", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const operation: Operation = { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 0, action: "show.delete", payload: { confirmed: true } };
  const saved = await savePendingOperation(root, "s-01234567", operation);
  await expect(assertNoPendingOperations(root, ["s-abcdefgh"])).resolves.toBeUndefined();
  await expect(assertNoPendingOperations(root, ["s-01234567"])).rejects.toThrow(`operation retry ${operation.operation_id}`);
  expect(await readPendingOperation(root, operation.operation_id)).toEqual(saved);
  expect(await savePendingOperation(root, "s-01234567", operation)).toEqual(saved);
  await expect(savePendingOperation(root, "s-01234567", { ...operation, expected_revision: 1 })).rejects.toThrow("different intent");
  await expect(readPendingOperation(root, "../escape")).rejects.toThrow("Invalid operation ID");
  const path = join(root, ".podaerie", "pending", `${operation.operation_id}.json`);
  const tampered = JSON.parse(await readFile(path, "utf8"));
  tampered.operation.expected_revision = 4;
  await writeFile(path, JSON.stringify(tampered));
  await expect(readPendingOperation(root, operation.operation_id)).rejects.toThrow("fingerprint mismatch");
  await expect(assertNoPendingOperations(root, ["s-01234567"])).rejects.toThrow("fingerprint mismatch");
  await writeFile(path, JSON.stringify(saved));
  await removePendingOperation(root, operation.operation_id);
  await expect(assertNoPendingOperations(root, ["s-01234567"])).resolves.toBeUndefined();
  await expect(readFile(path)).rejects.toThrow();
});

test("abandoning preserves a receipt and refuses to overwrite a different record", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-abandon-")); dirs.push(root);
  await initWorkspace(root);
  const operation: Operation = { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 0, action: "show.delete", payload: { confirmed: true } };
  const saved = await savePendingOperation(root, "s-01234567", operation);
  const directory = join(root, ".podaerie", "abandoned"), path = join(directory, `${operation.operation_id}.json`);
  await mkdir(directory);
  await writeFile(path, "different");
  await expect(abandonPendingOperation(root, operation.operation_id)).rejects.toThrow("different contents");
  expect(await readPendingOperation(root, operation.operation_id)).toEqual(saved);
  await rm(path);
  expect(await abandonPendingOperation(root, operation.operation_id)).toEqual(saved);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(saved);
  await expect(readPendingOperation(root, operation.operation_id)).rejects.toThrow();
  await expect(assertNoPendingOperations(root, ["s-01234567"])).resolves.toBeUndefined();
});

test("accepted operations advance only the remote baseline without overwriting local edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  const path = join(root, showId, "show.toml");
  const local = await readFile(path, "utf8");
  const ref = { key: `${showId}/_versions/test/show.toml`, etag: '"etag"', size: 5, sha256: "a".repeat(64) };
  const operation: Operation = { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 0, action: "metadata.batch", payload: { show: { mode: "create", toml:local }, episodes: [] } };
  await recordAcceptedOperation(root, showId, operation, 1,[{episode_id:null,sha256:ref.sha256}]);
  const state = JSON.parse(await readFile(join(root, ".podaerie", "state.json"), "utf8"));
  expect(state.shows[showId]).toMatchObject({ revision: 1, files: { "show.toml": { sha256: ref.sha256, deleted: false } } });
  expect(await readFile(path, "utf8")).toBe(local);
  await expect(recordAcceptedOperation(root, showId, operation, 3)).rejects.toThrow("hash");
  const staleDelete: Operation = { protocol_version: 4, operation_id: "22345678-1234-4234-8234-123456789abc", expected_revision: 5, action: "show.delete", payload: { confirmed: true } };
  expect(await recordAcceptedOperation(root, showId, staleDelete, 6)).toBe(false);
  expect(JSON.parse(await readFile(join(root, ".podaerie", "state.json"), "utf8")).shows[showId].revision).toBe(1);
});

test("push preflight groups changed show and episode metadata in one show plan", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  expect((await planMetadataPush(root, showId))[0]?.show).not.toBeNull();
  const episodeId = await newEpisode(root, showId);
  const plan = (await planMetadataPush(root, showId))[0]!;
  expect(plan.show).not.toBeNull();
  expect(plan.episodes.map(file => file.episodeId)).toEqual([episodeId]);
});

test("guarded refresh and retry retain local edits and tolerate unrelated revision gaps", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-test-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root), path = join(root, showId, "show.toml");
  const original = createHash("sha256").update(await readFile(path)).digest("hex");
  const sha256 = createHash("sha256").update("new").digest("hex");
  const metadata = { key: "key", etag: '"etag"', size: 3, sha256 };
  const op = { protocol_version: 4 as const, operation_id: crypto.randomUUID(), expected_revision: 7,
    action: "metadata.batch" as const, payload: { show: { mode: "update" as const, toml:"new", original_sha256: original }, episodes: [] } };
  await savePendingOperation(root, showId, op, original);
  expect((await readPendingOperation(root, op.operation_id)).local_hash).toBe(original);
  await writeFile(path, "local edit");
  expect(await refreshTarget(path, original, "new", sha256)).toBe(false);
  expect(await readFile(path, "utf8")).toBe("local edit");
  await rm(path);
  expect(await refreshTarget(path, original, "new", sha256)).toBe(false);
  await writeFile(path, "new");
  expect(await refreshTarget(path, original, "new", sha256)).toBe(true);
  expect(await recordAcceptedOperation(root, showId, op, 9,[{episode_id:null,sha256}])).toBe(true);
  const state = JSON.parse(await readFile(join(root, ".podaerie", "state.json"), "utf8"));
  expect(state.shows[showId].files["show.toml"].sha256).toBe(sha256);
  expect(state.shows[showId].revision).not.toBe(9);
});

test("a failed direct rename preserves the original TOML and removes the temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-rename-")); dirs.push(root);
  const path = join(root, "episode.toml");
  await writeFile(path, "original");
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const failRename = async () => { throw new Error("injected rename failure"); };
  await expect(refreshTarget(path, digest("original"), "edited", digest("edited"), failRename)).rejects.toThrow("injected rename failure");
  expect(await readFile(path, "utf8")).toBe("original");
  expect(await readdir(root)).toEqual(["episode.toml"]);
});

test("pull compares local formatting and remote canonical values independently", () => {
  expect(decidePull("canonical", "formatted", "new", "formatted")).toBe("install");
  expect(decidePull("canonical", "edited", "canonical", "formatted")).toBe("keep");
  expect(decidePull("canonical", "edited", "new", "formatted")).toBe("backup-and-install");
});

test("inline receipts retain exact TOML and refuse incompatible replay without deleting files", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-inline-")); dirs.push(root);
  await initWorkspace(root);
  const show = await newShow(root);
  const path = join(root, show, "show.toml");
  const toml = await readFile(path, "utf8");
  const id = crypto.randomUUID();
  const saved = await savePendingOperation(root, show, { protocol_version: 4, operation_id: id, expected_revision: 0,
    action: "metadata.batch", payload: { show: { mode: "create", toml }, episodes: [] } });
  expect(saved.version).toBe(2);
  await expect(readPendingOperation(root, id, 1)).rejects.toThrow("Incompatible");
  expect(await readPendingOperation(root, id, 2)).toEqual(saved);
  expect(await readFile(path, "utf8")).toBe(toml);
  await removePendingOperation(root, id);
});

test("resolveShowId omits <show> only when the workspace unambiguously contains one Show", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-single-show-")); dirs.push(root);
  await initWorkspace(root);
  expect(await resolveWorkspaceShows(root)).toEqual([]);
  await expect(resolveShowId(root)).rejects.toThrow("No Show found in workspace");
  expect(await resolveShowId(root, "s-01234567")).toBe("s-01234567");
  await expect(resolveShowId(root, "bad")).rejects.toThrow("Invalid show ID");

  const first = await newShow(root);
  expect(await resolveWorkspaceShows(root)).toEqual([first]);
  expect(await resolveShowId(root)).toBe(first);

  // Deleted Show in state.json does not break single-Show detection.
  await writeFile(join(root, ".podaerie", "state.json"), JSON.stringify({
    version: 1,
    shows: { "s-99999999": { revision: 2, files: { "show.toml": { sha256: "a".repeat(64), deleted: true } } } },
  }));
  expect(await resolveShowId(root)).toBe(first);

  // A second active Show (in state or on disk) makes omission ambiguous.
  const second = await newShow(root);
  expect((await resolveWorkspaceShows(root)).sort()).toEqual([first, second].sort());
  await expect(resolveShowId(root)).rejects.toThrow("Multiple Shows found in workspace");
});

test("pullShow hydrates missing state.json on a fresh clone without clobbering divergent TOML or overwriting corrupt state", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-fresh-clone-")); dirs.push(root);
  await initWorkspace(root);
  const statePath = join(root, ".podaerie", "state.json");
  await rm(statePath);

  const matchingShow = "s-11111111";
  const divergentShow = "s-22222222";
  const matchingToml = `schema_version = 1\nid = "${matchingShow}"\ntitle = "Same"\n`;
  const remoteDivergentToml = `schema_version = 1\nid = "${divergentShow}"\ntitle = "Remote"\n`;
  const localDivergentToml = `schema_version = 1\nid = "${divergentShow}"\ntitle = "Local"\n`;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  await mkdir(join(root, matchingShow), { recursive: true });
  await writeFile(join(root, matchingShow, "show.toml"), matchingToml);
  await mkdir(join(root, divergentShow), { recursive: true });
  await writeFile(join(root, divergentShow, "show.toml"), localDivergentToml);

  const matchingResult = await pullShow(root, matchingShow, {
    async getPage() {
      return {
        protocol_version: 4,
        show_id: matchingShow,
        revision: 3,
        entries: [{ episode_id: null, deleted: false, toml: matchingToml, sha256: sha(matchingToml) }],
        next_cursor: null,
      };
    },
  });
  expect(matchingResult.backups).toEqual([]);
  expect(await readdir(join(root, matchingShow))).toEqual(["show.toml"]);
  expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual({
    version: 1,
    shows: {
      [matchingShow]: {
        revision: 3,
        files: { "show.toml": { sha256: sha(matchingToml), local_sha256: sha(matchingToml), deleted: false } },
      },
    },
  });

  // Remove state.json again to verify divergent TOML hydration creates .bak and installs remote copy.
  await rm(statePath);
  const divergentResult = await pullShow(root, divergentShow, {
    async getPage() {
      return {
        protocol_version: 4,
        show_id: divergentShow,
        revision: 5,
        entries: [{ episode_id: null, deleted: false, toml: remoteDivergentToml, sha256: sha(remoteDivergentToml) }],
        next_cursor: null,
      };
    },
  });
  expect(divergentResult.backups).toEqual([join(root, divergentShow, "show.toml.bak")]);
  expect(await readFile(join(root, divergentShow, "show.toml"), "utf8")).toBe(remoteDivergentToml);
  expect(await readFile(join(root, divergentShow, "show.toml.bak"), "utf8")).toBe(localDivergentToml);

  // Corrupt JSON and invalid schema must never be overwritten by pullShow.
  for (const corrupt of ["{not-json", JSON.stringify({ version: 99, shows: {} })]) {
    await writeFile(statePath, corrupt);
    await expect(pullShow(root, matchingShow, {
      async getPage() {
        return {
          protocol_version: 4,
          show_id: matchingShow,
          revision: 4,
          entries: [{ episode_id: null, deleted: false, toml: matchingToml, sha256: sha(matchingToml) }],
          next_cursor: null,
        };
      },
    })).rejects.toThrow();
    expect(await readFile(statePath, "utf8")).toBe(corrupt);
  }
});

test("ensureEmptyStateFile initializes absent state.json and refuses corrupt state.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-empty-state-")); dirs.push(root);
  await initWorkspace(root);
  const statePath = join(root, ".podaerie", "state.json");
  await rm(statePath);

  await ensureEmptyStateFile(root);
  expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual({ version: 1, shows: {} });

  // Preserves valid existing state.
  const existing = JSON.stringify({
    version: 1,
    shows: { "s-11111111": { revision: 2, files: { "show.toml": { sha256: "a".repeat(64), deleted: false } } } },
  });
  await writeFile(statePath, existing);
  await ensureEmptyStateFile(root);
  expect(await readFile(statePath, "utf8")).toBe(existing);

  // Rejects corrupt state without overwriting.
  await writeFile(statePath, "{broken");
  await expect(ensureEmptyStateFile(root)).rejects.toThrow();
  expect(await readFile(statePath, "utf8")).toBe("{broken");
});

test("baseline-dependent write helpers fail clearly with pull guidance when state.json is absent", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-missing-baseline-")); dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  const statePath = join(root, ".podaerie", "state.json");
  await rm(statePath);

  await expect(planMetadataPush(root)).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull before pushing.");
  await expect(newShow(root)).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull first.");
  await expect(newEpisode(root, showId)).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull first.");
  await expect(localObservation(root, showId, "show.toml")).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull first.");
  const op: Operation = {
    protocol_version: 4,
    operation_id: "12345678-1234-4234-8234-123456789abc",
    expected_revision: 0,
    action: "show.delete",
    payload: { confirmed: true },
  };
  await expect(recordAcceptedOperation(root, showId, op, 1)).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull first.");
  await expect(saveImportBaseline(root, showId, { revision: 1, files: {} })).rejects.toThrow("Local baseline (.podaerie/state.json) is missing; run podaerie pull first.");
  // Missing baseline must not create new local draft directories.
  expect((await readdir(root)).sort()).toEqual([".podaerie", showId].sort());
});
