/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { guardedOperationSchema, inspectFeedEpisode, operationSchema } from "@castloop/domain";
import type { ShowDO } from "../src";
import { managementRead } from "../src/management";
import { RevisionConflict } from "../src/storage";
import { acceptShowMetadata, MissingConsent, ValidationFailure, type EpisodeRecord } from "../src/show";
import { prepareCandidate } from "../src/candidate";
import { applyCandidate } from "../src/publication";

const put = async (key: string, text: string) => {
  const bytes = new TextEncoder().encode(text);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
  const stored = await env.MANAGEMENT_BUCKET.put(key, bytes, { customMetadata: { sha256 } });
  return { key, etag: stored!.httpEtag, size: bytes.length, sha256 };
};
const showToml = (showId: string) => `schema_version = 1\nid = "${showId}"\npublish = true\ntitle = "Show"\ndescription = "Description"\nwebsite = "https://example.com"\nlanguage = "en"\ntimezone = "UTC"\nartwork = "cover.png"\ncategories = [{name="Technology"}]\nexplicit = false\n`;

test("metadata and audio updates preserve GUID and do not recopy another Episode", async () => {
  const showId = "s-jkmnpqrs", first = "e-01234567", second = "e-12345678";
  const guid1 = "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", guid2 = "urn:uuid:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const op = (n: number) => `${n}2345678-1234-4234-8234-123456789abc`;
  const episodeText = (id: string, title: string) => `schema_version = 1\nid = "${id}"\nshow_id = "${showId}"\npublish = true\ntitle = "${title}"\ndescription = "Details"\ntimezone = "UTC"\npublished_at = 2020-01-01T00:00:00Z\n`;
  await runInDurableObject(env.SHOWS.getByName(showId), async (_instance: ShowDO, state) => {
    const accept = (n: number, revision: number, action: string, payload: object) => acceptShowMetadata(state.storage, env.MANAGEMENT_BUCKET, "https://delivery.example.test", showId,
      operationSchema.parse({ protocol_version: 1, operation_id: op(n), expected_revision: revision, action, payload }));
    const showText = showToml(showId);
    const show = await put(`${showId}/_versions/${op(1)}/show.toml`, showText);
    await accept(1, 0, "metadata.batch", { show: { mode: "create", metadata: show }, episodes: [] });
    const cover = await put(`${showId}/_versions/${op(2)}/cover.png`, "cover");
    await accept(2, 1, "cover.set", { logical_name: "cover.png", cover, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } });
    const previewShow = (toml: string) => managementRead(state.storage, env.MANAGEMENT_BUCKET, showId, "preview", "", {
      protocol_version: 1, payload: { show: { mode: "update", original_sha256: show.sha256, toml }, episodes: [] },
    });
    await expect(previewShow(showText.replace("cover.png", "missing.png"))).resolves.toMatchObject({
      changes: [{ feed: "none", audio: "none" }],
    });
    await expect(previewShow(showText.replace("true", "false").replace("cover.png", "missing.png"))).resolves.toMatchObject({
      changes: [{ feed: "remove", audio: "remove", consent: "yes" }],
    });
    state.storage.sql.exec("UPDATE show_control SET record_json=json_set(record_json, '$.restore_hold', json('true'))");
    await expect(previewShow(showText.replace("Description", "Changed"))).resolves.toMatchObject({
      changes: [{ feed: "none", audio: "none" }],
    });
    state.storage.sql.exec("UPDATE show_control SET record_json=json_set(record_json, '$.restore_hold', json('false'))");
    const meta1 = await put(`${showId}/${first}/_versions/${op(3)}/episode.toml`, episodeText(first, "Original"));
    const meta2 = await put(`${showId}/${second}/_versions/${op(3)}/episode.toml`, episodeText(second, "Other"));
    await accept(3, 2, "metadata.batch", { episodes: [{ mode: "create", episode_id: first, metadata: meta1, guid: guid1 }, { mode: "create", episode_id: second, metadata: meta2, guid: guid2 }] });
    const preview = (sha: string, toml: string) => managementRead(state.storage, env.MANAGEMENT_BUCKET, showId, "preview", "", {
      protocol_version: 1, payload: { episodes: [{ mode: "update", episode_id: first, original_sha256: sha, intent: "edit", proposed_at_ms: null, toml }] },
    });
    const before = () => ({
      control: state.storage.sql.exec("SELECT * FROM show_control").toArray(),
      episodes: state.storage.sql.exec("SELECT * FROM episodes").toArray(),
      outcomes: state.storage.sql.exec("SELECT * FROM publication_outcomes").toArray(),
    });
    const saved = before(), alarm = await state.storage.getAlarm();
    await expect(preview(meta1.sha256, episodeText(first, "No MP3"))).resolves.toMatchObject({ changes: [{ feed: "none", audio: "none" }] });
    expect(before()).toEqual(saved);
    expect(await state.storage.getAlarm()).toBe(alarm);
    const audio1 = await put(`${showId}/${first}/_versions/${op(4)}/audio.mp3`, "old audio");
    const audio2 = await put(`${showId}/${second}/_versions/${op(5)}/audio.mp3`, "other audio");
    await accept(4, 3, "audio.set", { episode_id: first, audio: audio1, facts: { mime: "audio/mpeg", duration_ms: 1000 } });
    await accept(5, 4, "audio.set", { episode_id: second, audio: audio2, facts: { mime: "audio/mpeg", duration_ms: 1000 } });
    const status = () => state.storage.sql.exec<{ status: string }>(
      "SELECT json_extract(record_json, '$.status') AS status FROM episodes WHERE episode_id = ?", first).one().status;
    const copies: string[] = [];
    const audioStatuses: string[] = [];
    const publish = async () => {
      const candidate = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, showId, Date.now());
      if (candidate.state !== "ready") throw new Error("Expected a ready candidate");
      try {
        expect(await applyCandidate(state.storage, env.DELIVERY_BUCKET, showId, candidate, async (source, path) => {
          copies.push(path);
          if (path === `${showId}/${first}/audio.mp3`) audioStatuses.push(status());
          const object = await env.MANAGEMENT_BUCKET.get(source.key);
          await env.DELIVERY_BUCKET.put(path, await object!.arrayBuffer());
        }, async () => {})).toBe("applied");
        return candidate.feed;
      } finally { candidate.release(); }
    };
    await publish();
    const original = `${showId}/${first}/audio.mp3`, other = `${showId}/${second}/audio.mp3`;
    expect(await (await env.DELIVERY_BUCKET.get(original))!.text()).toBe("old audio");
    copies.length = 0;
    await expect(preview(meta1.sha256, episodeText(first, "Updated"))).resolves.toMatchObject({ changes: [{ feed: "write", audio: "none" }] });
    await expect(preview(meta1.sha256, episodeText(first, "Original").replace("2020-", "2099-"))).resolves.toMatchObject({
      changes: [{ feed: "write", audio: "remove", consent: "force" }],
    });
    const edited = await put(`${showId}/${first}/_versions/${op(6)}/episode.toml`, episodeText(first, "Updated"));
    await accept(6, 5, "metadata.batch", { episodes: [{ mode: "update", episode_id: first, metadata: edited }] });
    const updatedFeed = await publish();
    expect(updatedFeed).toContain("<title>Updated</title>");
    expect(inspectFeedEpisode(updatedFeed, guid1, `https://delivery.example.test/${original}`)).toBe(true);
    expect(copies).toEqual([]);
    const replacement = await put(`${showId}/${first}/_versions/${op(7)}/audio.mp3`, "new audio");
    await accept(7, 6, "audio.set", { episode_id: first, audio: replacement, facts: { mime: "audio/mpeg", duration_ms: 2000 } });
    const replacedFeed = await publish();
    expect(inspectFeedEpisode(replacedFeed, guid1, `https://delivery.example.test/${original}`)).toBe(true);
    expect(inspectFeedEpisode(replacedFeed, guid2, `https://delivery.example.test/${other}`)).toBe(true);
    expect(copies).toEqual([original]);
    expect(audioStatuses).toEqual(["publishing", "published"]);
    expect(status()).toBe("published");
    expect(await (await env.DELIVERY_BUCKET.get(original))!.text()).toBe("new audio");
    const invalid = episodeText(first, "");
    await expect(preview(edited.sha256, invalid)).resolves.toMatchObject({ changes: [{ feed: "write", audio: "remove" }] });
    expect(await env.DELIVERY_BUCKET.head(original)).not.toBeNull();
    const invalidRef = await put(`${showId}/${first}/_versions/${op(8)}/episode.toml`, invalid);
    await accept(8, 7, "metadata.batch", { episodes: [{ mode: "update", episode_id: first, metadata: invalidRef }] });
    const withdrawn = await publish();
    expect(withdrawn).not.toContain(guid1);
    expect(withdrawn).toContain(guid2);
    expect(await env.DELIVERY_BUCKET.head(original)).toBeNull();
    expect(await (await env.DELIVERY_BUCKET.get(other))!.text()).toBe("other audio");
    expect(status()).toBe("error");

    // A cancellation during the next release must survive the stale completion.
    const repaired = episodeText(first, "Repaired");
    const repairRef = await put(`${showId}/${first}/_versions/${op(9)}/episode.toml`, repaired);
    await accept(9, 8, "metadata.batch", { episodes: [{ mode: "update", episode_id: first, metadata: repairRef }] });
    const candidate = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, showId, Date.now());
    if (candidate.state !== "ready") throw new Error("Expected a ready candidate");
    try {
      const operation_id = crypto.randomUUID();
      const metadata = await put(`${showId}/${first}/_versions/${operation_id}/episode.toml`, repaired.replace("publish = true", "publish = false"));
      const cancel = guardedOperationSchema.parse({ protocol_version: 1, operation_id, expected_revision: 9, action: "metadata.batch",
        payload: { episodes: [{ mode: "update", episode_id: first, metadata, original_sha256: repairRef.sha256, intent: "unpublish", proposed_at_ms: null }] } });
      const result = await applyCandidate(state.storage, env.DELIVERY_BUCKET, showId, candidate, async (source, path) => {
        await env.DELIVERY_BUCKET.put(path, await (await env.MANAGEMENT_BUCKET.get(source.key))!.arrayBuffer());
        if (path === original) {
          expect(status()).toBe("publishing");
          await acceptShowMetadata(state.storage, env.MANAGEMENT_BUCKET, "https://delivery.example.test", showId, cancel);
        }
      }, async () => {});
      expect(result).toBe("pending");
      expect(status()).toBe("unpublished");
    } finally { candidate.release(); }
    expect(await publish()).not.toContain(guid1);
    expect(await env.DELIVERY_BUCKET.head(original)).toBeNull();
    expect(status()).toBe("unpublished");
  });
});

const crossings = ["before", "overdue", "publishing", "published", "failed", "other", "expired"] as const;
for (const [index, crossing] of crossings.entries()) for (const force of [false, true]) {
  test(`schedule rechecks delivery and time after preview: ${crossing}, force=${force}`, async () => {
    const showId = `s-987654${index}${Number(force)}`, target = "e-01234567", other = "e-12345678";
    const due = Date.UTC(2090, 0, 1), proposed = due + 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(due - 60_000);
    try {
      await runInDurableObject(env.SHOWS.getByName(showId), async (_instance: ShowDO, state) => {
        const storage = state.storage, bucket = env.MANAGEMENT_BUCKET, delivery = env.DELIVERY_BUCKET;
        const ids = crossing === "other" ? [target, other] : [target];
        const toml = (id: string, at: number) =>
          `schema_version=1\nid="${id}"\nshow_id="${showId}"\npublish=true\ntitle="Title"\ndescription="Details"\ntimezone="UTC"\npublished_at=${new Date(at).toISOString()}\n`;
        const create = crypto.randomUUID(), createEpisodes = crypto.randomUUID();
        const show = await put(`${showId}/_versions/${create}/show.toml`, showToml(showId));
        const episodes = await Promise.all(ids.map(async id => ({
          mode: "create", episode_id: id, guid: "urn:uuid:" + crypto.randomUUID(),
          metadata: await put(`${showId}/${id}/_versions/${createEpisodes}/episode.toml`, toml(id, id === other ? due - 30_000 : due)),
        })));
        let revision = 0;
        const setup = async (operation_id: string, action: string, payload: object) => {
          await acceptShowMetadata(storage, bucket, "https://delivery.example.test", showId, operationSchema.parse({
            protocol_version: 1, operation_id, expected_revision: revision, action, payload,
          }));
          revision++;
        };
        await setup(create, "metadata.batch", { show: { mode: "create", metadata: show }, episodes: [] });
        const coverId = crypto.randomUUID();
        await setup(coverId, "cover.set", { logical_name: "cover.png", cover: await put(`${showId}/_versions/${coverId}/cover.png`, "cover"),
          facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } });
        await setup(createEpisodes, "metadata.batch", { episodes });
        for (const id of ids) {
          const audioId = crypto.randomUUID();
          await setup(audioId, "audio.set", { episode_id: id, audio: await put(`${showId}/${id}/_versions/${audioId}/audio.mp3`, "audio"),
            facts: { mime: "audio/mpeg", duration_ms: 1000 } });
        }

        const record = (id: string): EpisodeRecord => JSON.parse(storage.sql.exec<{ record_json: string }>(
          "SELECT record_json FROM episodes WHERE episode_id=?", id).one().record_json);
        const snapshot = async () => ({
          control: storage.sql.exec("SELECT * FROM show_control").toArray(),
          episodes: storage.sql.exec("SELECT * FROM episodes ORDER BY episode_id").toArray(),
          outcomes: storage.sql.exec("SELECT * FROM publication_outcomes ORDER BY target").toArray(),
          assets: storage.sql.exec("SELECT * FROM source_assets ORDER BY object_key").toArray(),
          alarm: await storage.getAlarm(),
        });
        const edit = { mode: "update", episode_id: target, original_sha256: episodes[0]!.metadata.sha256,
          intent: "schedule", proposed_at_ms: proposed, ...(force ? { confirm_withdrawal: true } : {}) };
        const next = toml(target, proposed);
        expect(record(target).status).toBe("scheduled");
        const initial = await snapshot();
        await expect(managementRead(storage, bucket, showId, "preview", "", { protocol_version: 1,
          payload: { episodes: [{ ...edit, toml: next }] } })).resolves.toMatchObject({
          observed_at_ms: due - 60_000, changes: [{ episode_id: target, consent: "none" }],
        });
        expect(await snapshot()).toEqual(initial);

        const operation_id = crypto.randomUUID();
        const metadata = await put(`${showId}/${target}/_versions/${operation_id}/episode.toml`, next);
        const operation = guardedOperationSchema.parse({ protocol_version: 1, action: "metadata.batch", operation_id,
          expected_revision: revision, payload: { episodes: [{ ...edit, metadata }] } });
        const submit = () => acceptShowMetadata(storage, bucket, "https://delivery.example.test", showId, operation);
        const reject = async (reason: typeof RevisionConflict | typeof MissingConsent | typeof ValidationFailure) => {
          const before = await snapshot();
          await expect(submit()).rejects.toBeInstanceOf(reason);
          expect(await snapshot()).toEqual(before);
        };

        // Use the actual publication path so the TOML hash stays unchanged across release.
        clock.mockReturnValue(crossing === "expired" ? proposed : crossing === "before" || crossing === "other" ? due - 1 : due + 1);
        let checkedInFlight = false;
        const publish = async () => {
          const candidate = await prepareCandidate(storage, bucket, showId, Date.now());
          if (candidate.state !== "ready") throw new Error("Expected a ready candidate");
          try {
            return await applyCandidate(storage, delivery, showId, candidate, async (source, path) => {
              if (path === `${showId}/${target}/audio.mp3`) {
                if (crossing === "failed") throw new Error("Simulated audio copy failure");
                if (crossing === "publishing") {
                  expect(record(target).status).toBe("publishing");
                  await reject(RevisionConflict);
                  checkedInFlight = true;
                }
              }
              await delivery.put(path, await (await bucket.get(source.key))!.arrayBuffer());
            }, async () => {}, "alarm");
          } finally { candidate.release(); }
        };
        if (["publishing", "published", "failed", "other"].includes(crossing)) {
          expect(await publish()).toBe(crossing === "failed" ? "failed" : "applied");
        }
        if (crossing === "publishing") {
          expect(checkedInFlight).toBe(true);
          expect(record(target).status).toBe("published");
          return;
        }
        if (crossing === "failed") {
          expect(record(target).status).toBe("error");
          return reject(RevisionConflict);
        }
        if (crossing === "expired") return reject(ValidationFailure);
        if (crossing === "published") {
          expect(record(target).status).toBe("published");
          if (!force) return reject(MissingConsent);
        }
        if (crossing === "other") expect(record(other).status).toBe("published");
        await expect(submit()).resolves.toMatchObject({ accepted_revision: revision + 1 });
        expect(record(target)).toMatchObject({ status: "scheduled", metadata, guid: episodes[0]!.guid, time: { instant_ms: proposed } });
        expect(await storage.getAlarm()).toBe(proposed);
        if (crossing === "other") expect(record(other).status).toBe("published");
        if (crossing === "published") {
          expect(await publish()).toBe("applied");
          expect(await delivery.head(`${showId}/${target}/audio.mp3`)).toBeNull();
          expect(await (await delivery.get(`${showId}/feed.xml`))!.text()).not.toContain(episodes[0]!.guid);
        }
      });
    } finally { clock.mockRestore(); }
  });
}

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
      acceptShowMetadata(storage, bucket, "https://delivery.example.test", showId,
        (action === "metadata.batch" ? guardedOperationSchema : operationSchema).parse({
          protocol_version: 1, operation_id, expected_revision, action, payload,
        }));
    const create = crypto.randomUUID(), artwork = crypto.randomUUID(), add = crypto.randomUUID();
    const show = await put(`${showId}/_versions/${create}/show.toml`, showToml(showId));
    await accept(create, 0, { show: { mode: "create", metadata: show }, episodes: [] });
    const cover = await put(`${showId}/_versions/${artwork}/cover.png`, "cover");
    await accept(artwork, 1, { logical_name: "cover.png", cover,
      facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } }, "cover.set");
    const episodes = await Promise.all(ids.map(async (id, i) => ({
      mode: "create", episode_id: id, guid: "urn:uuid:" + crypto.randomUUID(),
      metadata: await put(`${showId}/${id}/_versions/${add}/episode.toml`, episode(id, i)),
    })));
    await accept(add, 2, { episodes });
    storage.sql.exec("UPDATE episodes SET record_json=json_set(record_json, '$.deleted', json('true')) WHERE episode_id=?", ids[3]!);
    const change = crypto.randomUUID();
    const serial = showToml(showId) + 'type = "serial"\n';
    const guard = { mode: "update", original_sha256: show.sha256 };
    const metadata = await put(`${showId}/_versions/${change}/show.toml`, serial);
    const preview = (edits: object[]) => managementRead(storage, bucket, showId, "preview", "", {
      protocol_version: 1, payload: { show: { ...guard, toml: serial }, episodes: edits },
    });
    const submit = (edits: object[]) => accept(change, 3, { show: { ...guard, metadata }, episodes: edits });
    const snapshot = () => ["show_control", "episodes", "publication_outcomes", "source_assets"].map(table =>
      storage.sql.exec(`SELECT * FROM ${table}`).toArray());
    const saved = snapshot();
    for (const call of [preview, submit]) {
      await expect(call([])).rejects.toThrow(/episode_number.*e-01234567  Part 0\ne-12345678  Part 1$/s);
    }
    const inline = [], staged = [];
    for (const [i, id] of ids.slice(0, 2).entries()) {
      const update = { mode: "update", original_sha256: episodes[i]!.metadata.sha256, episode_id: id,
        intent: "edit", proposed_at_ms: null };
      const toml = episode(id, i) + `episode_number = ${i + 1}\n`;
      inline.push({ ...update, toml });
      staged.push({ ...update, metadata: await put(`${showId}/${id}/_versions/${change}/episode.toml`, toml) });
    }
    await expect(preview(inline.slice(0, 1))).rejects.toThrow(/again:\ne-12345678  Part 1$/);
    await expect(submit(staged.slice(0, 1))).rejects.toThrow(/again:\ne-12345678  Part 1$/);
    await expect(preview(inline)).resolves.toMatchObject({ protocol_version: 1 });
    expect(snapshot()).toEqual(saved);
    await expect(submit(staged)).resolves.toMatchObject({ acceptance: "accepted", accepted_revision: 4 });
  });
});

test("an unrelated missing MP3 does not block a valid reservation or its receipt", async () => {
  const showId = "s-456789ab", target = "e-01234567", other = "e-12345678";
  const due = Date.now() + 3600000;
  const episode = (id: string, at: number) => `schema_version = 1
id = "${id}"
show_id = "${showId}"
publish = true
title = "Episode"
description = "Details"
timezone = "UTC"
published_at = ${new Date(at).toISOString()}
`;
  const operation = (operation_id: string, expected_revision: number, action: string, payload: object) =>
    (action === "metadata.batch" ? guardedOperationSchema : operationSchema).parse({
      protocol_version: 1, operation_id, expected_revision, action, payload,
    });
  const create = crypto.randomUUID(), artwork = crypto.randomUUID(), add = crypto.randomUUID();
  const show = await put(`${showId}/_versions/${create}/show.toml`, showToml(showId));
  const cover = await put(`${showId}/_versions/${artwork}/cover.png`, "cover");
  const stub = env.SHOWS.getByName(showId);
  await stub.operation(showId, operation(create, 0, "metadata.batch", { show: { mode: "create", metadata: show }, episodes: [] }));
  await stub.operation(showId, operation(artwork, 1, "cover.set", { logical_name: "cover.png", cover,
    facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } }));
  const episodes = await Promise.all([target, other].map(async id => ({
    mode: "create", episode_id: id, guid: "urn:uuid:" + crypto.randomUUID(),
    metadata: await put(`${showId}/${id}/_versions/${add}/episode.toml`, episode(id, due)),
  })));
  expect(await stub.operation(showId, operation(add, 2, "metadata.batch", { episodes }))).toMatchObject({ data: { delivery: "blocked" } });
  const upload = crypto.randomUUID();
  const audio = await put(`${showId}/${target}/_versions/${upload}/audio.mp3`, "audio");
  expect(await stub.operation(showId, operation(upload, 3, "audio.set", { episode_id: target, audio,
    facts: { mime: "audio/mpeg", duration_ms: 1000 } }))).toMatchObject({ data: { delivery: "scheduled" } });
  const move = crypto.randomUUID(), later = due + 60000;
  const metadata = await put(`${showId}/${target}/_versions/${move}/episode.toml`, episode(target, later));
  const schedule = operation(move, 4, "metadata.batch", { episodes: [{ mode: "update", episode_id: target,
    original_sha256: episodes[0]!.metadata.sha256, intent: "schedule", proposed_at_ms: later, metadata }] });
  expect(await stub.operation(showId, schedule)).toMatchObject({ data: { delivery: "scheduled", validation_issues: [] } });
  expect(await stub.operation(showId, schedule, true)).toMatchObject({ data: { acceptance: "already_accepted", delivery: "scheduled" } });
  await runInDurableObject(stub, async (_instance: ShowDO, state) => {
    expect(await state.storage.getAlarm()).toBe(later);
    expect(state.storage.sql.exec("SELECT json_extract(record_json, '$.status') AS status FROM episodes WHERE episode_id=?", other).one()).toEqual({ status: "error" });
  });
});

test("preview and acceptance enforce the same new Episode identities", async () => {
  const showId = "s-56789abc";
  const send = (route: string, body: object) => SELF.fetch(`https://example.test/v1/shows/${showId}/${route}`, {
    method: "POST", headers: { authorization: "Bearer local-test-token", "content-type": "application/json" },
    body: JSON.stringify({ protocol_version: 1, ...body }),
  });
  const create = crypto.randomUUID(), artwork = crypto.randomUUID();
  const show = await put(`${showId}/_versions/${create}/show.toml`, showToml(showId));
  const cover = await put(`${showId}/_versions/${artwork}/cover.png`, "cover");
  expect((await send("operations", { operation_id: create, expected_revision: 0, action: "metadata.batch",
    payload: { show: { mode: "create", metadata: show }, episodes: [] } })).status).toBe(200);
  expect((await send("operations", { operation_id: artwork, expected_revision: 1, action: "cover.set",
    payload: { logical_name: "cover.png", cover, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } } })).status).toBe(200);

  const episode = (episode_id: string, guid = "urn:uuid:" + crypto.randomUUID()) => ({ mode: "create", episode_id, guid });
  const check = async (expected_revision: number, items: ReturnType<typeof episode>[], status: number) => {
    const operation_id = crypto.randomUUID();
    const inline = items.map(item => ({ ...item, toml: `schema_version=1\nid="${item.episode_id}"\nshow_id="${showId}"\n` }));
    const staged = await Promise.all(inline.map(async ({ toml, ...item }) => ({
      ...item, metadata: await put(`${showId}/${item.episode_id}/_versions/${operation_id}/episode.toml`, toml),
    })));
    const preview = await send("preview", { payload: { episodes: inline } });
    const commit = await send("operations", { operation_id, expected_revision, action: "metadata.batch", payload: { episodes: staged } });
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
