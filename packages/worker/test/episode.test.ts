/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { prepareCandidate } from "../src/candidate";
import { applyCandidate, withdrawDeletedShow } from "../src/publication";
import { acceptShowMetadata, checkShow, ValidationFailure } from "../src/show";
import { operationSchema } from "@castloop/domain";

test("episode batches preserve GUID and time, reject invalid show changes, and save incomplete episodes", async () => {
  const show = "s-23456789";
  const ep = "e-01234567";
  const path = `https://example.test/v1/shows/${show}/operations`;
  const headers = { authorization: "Bearer local-test-token", "content-type": "application/json" };
  const guid = "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const operationId = (n: number) => `${n}2345678-1234-4234-8234-123456789abc`;
  const put = async (key: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), x => x.toString(16).padStart(2, "0")).join("");
    const object = await env.MANAGEMENT_BUCKET.put(key, bytes, { customMetadata: { sha256 } });
    return { key, etag: object!.httpEtag, size: bytes.length, sha256 };
  };
  // Exercise source acceptance separately from the automatic executor so this
  // test can inject failures at specific publication stages below.
  const accept = async (operation: unknown) => runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    try { return Response.json(await acceptShowMetadata(state.storage, env.MANAGEMENT_BUCKET, "https://delivery.example.test", show, operationSchema.parse(operation))); }
    catch (error) { if (error instanceof ValidationFailure) return new Response(error.message, { status: 400 }); throw error; }
  });
  const send = async (revision: number, id: string, payload: object) => accept({ protocol_version: 1, operation_id: id, expected_revision: revision, action: "metadata.batch", payload });
  const showText = (zone: string, title = "Show") => `schema_version = 1\nid = "${show}"\npublish = true\ntitle = "${title}"\ndescription = "Description"\nwebsite = "https://example.com"\nlanguage = "en"\ntimezone = "${zone}"\nartwork = "cover.png"\ncategories = [{name="Technology"}]\nexplicit = false\n`;
  const s0 = await put(`${show}/_versions/${operationId(1)}/show.toml`, showText("Asia/Tokyo"));
  expect((await send(0, operationId(1), { show: { mode: "create", metadata: s0 }, episodes: [] })).status).toBe(200);
  const cover = await put(`${show}/_versions/${operationId(2)}/cover.png`, "fixture");
  expect((await accept({ protocol_version: 1, operation_id: operationId(2), expected_revision: 1, action: "cover.set", payload: { logical_name: "cover.png", cover, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } } })).status).toBe(200);
  const episodeText = (title: string) => `schema_version = 1\nid = "${ep}"\nshow_id = "${show}"\npublish = true\ntitle = "${title}"\ndescription = "Details"\ntimezone = "Asia/Tokyo"\npublished_at = 2026-11-01T12:00:00+09:00\n`;
  const e0 = await put(`${show}/${ep}/_versions/${operationId(3)}/episode.toml`, episodeText("First"));
  const create = await send(2, operationId(3), { episodes: [{ mode: "create", episode_id: ep, metadata: e0, guid }] });
  expect(create.status).toBe(200);
  expect(await create.json()).toMatchObject({ acceptance: "accepted", accepted_revision: 3, validation_issues: expect.arrayContaining([expect.objectContaining({ path: `episodes.${ep}.audio` })]) });
  const readEpisode = () => runInDurableObject(env.SHOWS.getByName(show), (_instance: ShowDO, state) => JSON.parse(state.storage.sql.exec<{ record_json: string }>("SELECT record_json FROM episodes WHERE episode_id = ?", ep).one().record_json));
  const initial = await readEpisode();
  expect(initial.guid).toBe(guid);
  expect(initial.time.instant_ms).toBe(Date.parse("2026-11-01T03:00:00Z"));
  const audio = await put(`${show}/${ep}/_versions/${operationId(9)}/audio.mp3`, "local audio fixture");
  const audioOp = { protocol_version: 1, operation_id: operationId(9), expected_revision: 3, action: "audio.set", payload: { episode_id: ep, audio, facts: { mime: "audio/mpeg", duration_ms: 1000 } } };
  const audioResponse = await accept(audioOp);
  expect(audioResponse.status).toBe(200);
  expect(await audioResponse.json()).toMatchObject({ acceptance: "accepted", accepted_revision: 4, validation_issues: [] });
  expect((await readEpisode()).audio.ref.key).toBe(audio.key);
  const collision = { protocol_version: 1, operation_id: "b2345678-1234-4234-8234-123456789abc", expected_revision: 4, action: "metadata.batch", payload: { episodes: [{ mode: "create", episode_id: ep, metadata: e0, guid }] } };
  const collisionResponse = await SELF.fetch(path, { method: "POST", headers, body: JSON.stringify(collision) });
  expect(collisionResponse.status).toBe(409);
  expect(await collisionResponse.json()).toMatchObject({ acceptance: "rejected", issues: [{ code: "identity_conflict", path: `episodes.${ep}.id` }] });
  const staleResponse = await SELF.fetch(path, { method: "POST", headers, body: JSON.stringify({ ...collision, expected_revision: 3 }) });
  expect(staleResponse.status).toBe(409);
  expect(await staleResponse.json()).toMatchObject({ acceptance: "rejected", issues: [{ code: "revision_conflict", path: "" }] });
  expect((await readEpisode()).guid).toBe(guid);
  const batchId = "a2345678-1234-4234-8234-123456789abc";
  const changedShow = await put(`${show}/_versions/${batchId}/show.toml`, showText("Asia/Tokyo", "Not committed"));
  const malformedEpisode = await put(`${show}/${ep}/_versions/${batchId}/episode.toml`, `schema_version = 1\nid = "${ep}"\nshow_id = "${show}"\ntitle = 123\n`);
  const batch = { protocol_version: 1, operation_id: batchId, expected_revision: 4, action: "metadata.batch", payload: {
    show: { mode: "update", original_sha256: s0.sha256, metadata: changedShow }, episodes: [{ mode: "update", episode_id: ep, original_sha256: e0.sha256, intent: "edit", proposed_at_ms: null, metadata: malformedEpisode }],
  } };
  const rejectedBatch = await SELF.fetch(path, { method: "POST", headers, body: JSON.stringify(batch) });
  expect(rejectedBatch.status).toBe(400);
  expect(await rejectedBatch.json()).toMatchObject({ acceptance: "rejected", operation_id: batchId, issues: [expect.objectContaining({ code: "malformed_input" })] });
  await runInDurableObject(env.SHOWS.getByName(show), (_instance: ShowDO, state) => {
    const control = JSON.parse(state.storage.sql.exec<{ record_json: string }>("SELECT record_json FROM show_control").one().record_json);
    expect(control).toMatchObject({ revision: 4, metadata: s0 });
    expect(state.storage.sql.exec("SELECT object_key FROM source_assets WHERE object_key IN (?, ?)", changedShow.key, malformedEpisode.key).toArray()).toHaveLength(0);
  });
  expect((await readEpisode()).metadata).toEqual(e0);
  await env.MANAGEMENT_BUCKET.put(audio.key, "local audio fixture", { customMetadata: { sha256: "b".repeat(64) } });
  await env.MANAGEMENT_BUCKET.put(cover.key, "fixture", { customMetadata: { sha256: "b".repeat(64) } });
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    const checked = await checkShow(state.storage, env.MANAGEMENT_BUCKET, show);
    expect(checked.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "dependency_unavailable", path: "show.artwork" }),
      expect.objectContaining({ code: "dependency_unavailable", path: `episodes.${ep}.audio` }),
    ]));
  });
  await env.MANAGEMENT_BUCKET.put(audio.key, "local audio fixture", { customMetadata: { sha256: audio.sha256 } });
  await env.MANAGEMENT_BUCKET.put(cover.key, "fixture", { customMetadata: { sha256: cover.sha256 } });
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    const at = initial.time.instant_ms as number;
    const scheduled = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, at - 1);
    if (scheduled.state !== "ready") throw new Error("Expected ready candidate");
    expect(scheduled.nextAlarm).toBe(at);
    expect(scheduled.feed).not.toContain(guid);
    expect(state.storage.sql.exec("SELECT object_key FROM source_pins").toArray()).toHaveLength(4);
    scheduled.release();
    expect(state.storage.sql.exec("SELECT object_key FROM source_pins").toArray()).toHaveLength(0);
    const due = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, at);
    if (due.state !== "ready") throw new Error("Expected ready candidate");
    expect(due.feed).toContain(guid);
    expect(due.feed).toContain(`/${show}/${ep}/audio.mp3`);
    expect(due.episodes).toEqual([expect.objectContaining({ id: ep, state: "eligible", at })]);
    expect(due.nextAlarm).toBeNull();
    due.release();
    state.storage.sql.exec("UPDATE source_assets SET state = 'delete_claimed', claim_operation_id = ? WHERE object_key = ?", "cleanup", audio.key);
    await expect(prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, at)).rejects.toThrow("unavailable or retired");
    expect(state.storage.sql.exec("SELECT object_key FROM source_pins").toArray()).toHaveLength(0);
    state.storage.sql.exec("UPDATE source_assets SET state = 'present', claim_operation_id = NULL WHERE object_key = ?", audio.key);
    const status = () => state.storage.sql.exec<{ status: string }>(
      "SELECT json_extract(record_json, '$.status') AS status FROM episodes WHERE episode_id = ?", ep).one().status;
    expect(status()).toBe("scheduled");
    const firstAttempt = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, at);
    if (firstAttempt.state !== "ready") throw new Error("Expected ready candidate");
    const events: string[] = [];
    const copyStatuses: string[] = [];
    const copy = async (source: { key: string }, destination: string, mime: string) => {
      copyStatuses.push(status());
      events.push(`copy ${mime}`);
      if (mime === "audio/mpeg") throw new Error("injected copy failure");
      const sourceObject = await env.MANAGEMENT_BUCKET.get(source.key);
      await env.DELIVERY_BUCKET.put(destination, await sourceObject!.arrayBuffer());
    };
    expect(await applyCandidate(state.storage, env.DELIVERY_BUCKET, show, firstAttempt, copy, async paths => { events.push(`purge ${paths.join(",")}`); })).toBe("failed");
    firstAttempt.release();
    expect(copyStatuses).toEqual(["publishing", "publishing"]);
    expect(status()).toBe("error");
    copyStatuses.length = 0;
    expect(await env.DELIVERY_BUCKET.head(`${show}/feed.xml`)).toBeNull();
    expect(state.storage.sql.exec<{ state: string }>("SELECT state FROM publication_outcomes WHERE target = ?", ep).one().state).toBe("failed");
    const recovery = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, at, true);
    if (recovery.state !== "ready") throw new Error("Expected ready recovery candidate");
    events.length = 0;
    const successfulCopy = async (source: { key: string }, destination: string, mime: string) => {
      copyStatuses.push(status());
      events.push(`copy ${mime}`);
      const sourceObject = await env.MANAGEMENT_BUCKET.get(source.key);
      await env.DELIVERY_BUCKET.put(destination, await sourceObject!.arrayBuffer());
    };
    const purgeStatuses: string[] = [];
    expect(await applyCandidate(state.storage, env.DELIVERY_BUCKET, show, recovery, successfulCopy, async paths => {
      purgeStatuses.push(status());
      events.push(`purge ${paths.join(",")}`);
    }, "recover")).toBe("applied");
    expect(copyStatuses).toEqual(["publishing", "publishing"]);
    expect(purgeStatuses).toEqual(["publishing", "publishing"]);
    expect(status()).toBe("published");
    recovery.release();
    expect(events[0]).toBe("copy image/png");
    expect(events[1]).toBe("copy audio/mpeg");
    expect(events[2]).toContain(`/${show}/${ep}/audio.mp3`);
    expect(events[3]).toBe(`purge /${show}/feed.xml`);
    expect(await (await env.DELIVERY_BUCKET.get(`${show}/feed.xml`))!.text()).toContain(guid);
    expect(await env.DELIVERY_BUCKET.head(`${show}/${ep}/audio.mp3`)).not.toBeNull();
    expect(state.storage.sql.exec("SELECT object_key FROM source_pins").toArray()).toHaveLength(0);
  });
  const checked = await SELF.fetch(`https://example.test/v1/shows/${show}/check`, { headers });
  expect(checked.status).toBe(200);
  expect(await checked.json()).toMatchObject({ revision: 4, issues: [], outcomes: expect.arrayContaining([expect.objectContaining({ target: ep, state: "applied" })]) });
  const e1 = await put(`${show}/${ep}/_versions/${operationId(4)}/episode.toml`, episodeText("Renamed"));
  expect((await send(4, operationId(4), { episodes: [{ mode: "update", episode_id: ep, metadata: e1 }] })).status).toBe(200);
  const renamed = await readEpisode();
  expect(renamed.time).toEqual(initial.time);
  expect(renamed.guid).toBe(guid);
  expect(renamed.audio.ref.key).toBe(audio.key);
  const badShow = await put(`${show}/_versions/${operationId(5)}/show.toml`, showText("Asia/Tokyo", ""));
  const e2 = await put(`${show}/${ep}/_versions/${operationId(5)}/episode.toml`, episodeText("Never accepted"));
  const combined = await send(5, operationId(5), { show: { mode: "update", metadata: badShow }, episodes: [{ mode: "update", episode_id: ep, metadata: e2 }] });
  expect(combined.status).toBe(400);
  expect((await readEpisode()).metadata.key).toBe(e1.key);
  await runInDurableObject(env.SHOWS.getByName(show), (_instance: ShowDO, state) => {
    const row = state.storage.sql.exec<{ record_json: string }>("SELECT record_json FROM publication_outcomes WHERE target = ?", ep).one();
    const record = JSON.parse(row.record_json);
    record.state = "failed";
    state.storage.sql.exec("UPDATE publication_outcomes SET state = 'failed', record_json = ? WHERE target = ?", JSON.stringify(record), ep);
  });
  const changedZone = await put(`${show}/_versions/${operationId(6)}/show.toml`, showText("America/New_York"));
  expect((await send(5, operationId(6), { show: { mode: "update", metadata: changedZone }, episodes: [] })).status).toBe(200);
  expect((await readEpisode()).time).toEqual(initial.time);
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    expect(state.storage.sql.exec<{ state: string }>("SELECT state FROM publication_outcomes WHERE target = ?", ep).one().state).toBe("failed");
    const candidate = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, initial.time.instant_ms);
    if (candidate.state !== "ready") throw new Error("Expected ready candidate");
    expect(candidate.episodes).toEqual([expect.objectContaining({ id: ep, state: "failed" })]);
    expect(candidate.feed).not.toContain(guid);
    candidate.release();
  });
  const invalid = await put(`${show}/_versions/${operationId(7)}/show.toml`, showText("America/New_York", ""));
  expect((await send(6, operationId(7), { show: { mode: "update", metadata: invalid }, episodes: [] })).status).toBe(200);
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    const candidate = await prepareCandidate(state.storage, env.MANAGEMENT_BUCKET, show, initial.time.instant_ms);
    expect(candidate).toMatchObject({ state: "hold", issues: expect.arrayContaining([expect.objectContaining({ path: "title" })]) });
    candidate.release();
  });
  const refused = await put(`${show}/${ep}/_versions/${operationId(8)}/episode.toml`, episodeText("Refused"));
  expect((await send(7, operationId(8), { episodes: [{ mode: "update", episode_id: ep, metadata: refused }] })).status).toBe(400);
  expect((await readEpisode()).metadata.key).toBe(e1.key);
  // Withdrawal requests remain eligible even when current show metadata is invalid or unavailable.
  await env.MANAGEMENT_BUCKET.delete(invalid.key);
  const deleteEpisode = { protocol_version: 1, operation_id: "a2345678-1234-4234-8234-123456789abc", expected_revision: 7, action: "episode.delete", payload: { episode_id: ep, confirmed: true } };
  expect((await SELF.fetch(path, { method: "POST", headers, body: JSON.stringify(deleteEpisode) })).status).toBe(200);
  expect((await readEpisode()).deleted).toBe(true);
  await env.DELIVERY_BUCKET.put(`${show}/feed.xml`, "old feed");
  await env.DELIVERY_BUCKET.put(`${show}/${ep}/audio.mp3`, "old audio");
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => { await state.storage.setAlarm(2_000_000_000_000); });
  const deleteShow = { protocol_version: 1, operation_id: "b2345678-1234-4234-8234-123456789abc", expected_revision: 8, action: "show.delete", payload: { confirmed: true } };
  const deleted = await SELF.fetch(path, { method: "POST", headers, body: JSON.stringify(deleteShow) });
  expect(await deleted.json()).toMatchObject({ acceptance: "accepted", accepted_revision: 9, delivery: "applied" });
  expect(await env.DELIVERY_BUCKET.head(`${show}/feed.xml`)).toBeNull();
  expect(await env.DELIVERY_BUCKET.head(`${show}/${ep}/audio.mp3`)).toBeNull();
  await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
    expect(await state.storage.getAlarm()).toBeNull();
    expect(state.storage.sql.exec<{ state: string }>("SELECT state FROM publication_outcomes WHERE target = 'show-withdrawal'").one().state).toBe("applied");
    expect(state.storage.sql.exec<{ record_json: string }>("SELECT record_json FROM show_control").one().record_json).toContain('"deleted":true');
  });
  const afterDelete = await SELF.fetch(`https://example.test/v1/shows/${show}/check`, { headers });
  expect(await afterDelete.json()).toMatchObject({ revision: 9, outcomes: expect.arrayContaining([expect.objectContaining({ target: "show-withdrawal", state: "applied" })]) });
  expect(await env.MANAGEMENT_BUCKET.head(e1.key)).not.toBeNull();
});

test.each(["recover", "cancel", "stop"])("a title edit cannot bypass delivery failure before %s", async route => {
  const show = { recover: "s-01010101", cancel: "s-02020202", stop: "s-03030303" }[route]!;
  const ep = "e-01234567";
  const base = `https://example.test/v1/shows/${show}/`;
  const post = (path: string, body: object) => SELF.fetch(base + path, { method: "POST",
    headers: { authorization: "Bearer local-test-token", "content-type": "application/json" }, body: JSON.stringify({ protocol_version: 1, ...body }) });
  const put = async (key: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), x => x.toString(16).padStart(2, "0")).join("");
    const object = await env.MANAGEMENT_BUCKET.put(key, bytes, { customMetadata: { sha256 } });
    return { key, etag: object!.httpEtag, size: bytes.length, sha256 };
  };
  let revision = 0;
  const send = async (operation_id: string, action: string, payload: object) => {
    const response = await post("operations", { operation_id, expected_revision: revision, action, payload });
    expect(response.status).toBe(200);
    revision++;
    return response.json();
  };
  const read = () => runInDurableObject(env.SHOWS.getByName(show), (_instance: ShowDO, state) => {
    const sql = state.storage.sql;
    return {
      episode: JSON.parse(sql.exec<{record_json: string}>("SELECT record_json FROM episodes").one().record_json),
      outcome: JSON.parse(sql.exec<{record_json: string}>("SELECT record_json FROM publication_outcomes WHERE target=?", ep).one().record_json),
    };
  });
  const showText = `schema_version=1\nid="${show}"\npublish=true\ntitle="Show"\ndescription="Details"\nwebsite="https://example.com"\nlanguage="en"\ntimezone="UTC"\nartwork="cover.png"\ncategories=[{name="Technology"}]\nexplicit=false\n`;
  const text = `schema_version=1\nid="${ep}"\nshow_id="${show}"\npublish=true\ntitle="Original"\ndescription="Details"\npublished_at=2020-01-01T00:00:00Z\n`;
  const id = crypto.randomUUID();
  const metadata = await put(`${show}/_versions/${id}/show.toml`, showText);
  await send(id, "metadata.batch", { show: { mode: "create", metadata }, episodes: [] });
  const coverId = crypto.randomUUID();
  const cover = await put(`${show}/_versions/${coverId}/cover.png`, "cover");
  await send(coverId, "cover.set", { logical_name: "cover.png", cover, facts: { mime: "image/png", width: 1400, height: 1400, color: "rgb", alpha: false } });
  const episode = async (toml: string, guard: object) => {
    const operation_id = crypto.randomUUID();
    const metadata = await put(`${show}/${ep}/_versions/${operation_id}/episode.toml`, toml);
    return { operation_id, payload: { episodes: [{ episode_id: ep, metadata, ...guard }] }, metadata };
  };
  const create = await episode(text, { mode: "create", guid: "urn:uuid:" + crypto.randomUUID() });
  await send(create.operation_id, "metadata.batch", create.payload);
  const audioId = crypto.randomUUID();
  const audio = await put(`${show}/${ep}/_versions/${audioId}/audio.mp3`, "audio");
  const copier = env.COPIER as unknown as { setFailure(path: string): Promise<void>; reset(): Promise<void>; history(): Promise<string[]> };
  await copier.reset();
  try {
    await copier.setFailure(`/${ep}/audio.mp3`);
    expect(await send(audioId, "audio.set", { episode_id: ep, audio, facts: { mime: "audio/mpeg", duration_ms: 1000 } })).toMatchObject({ delivery: "failed" });
    await copier.setFailure("");
    const edit = await episode(text.replace("Original", "Edited"), { mode: "update", original_sha256: create.metadata.sha256, intent: "edit", proposed_at_ms: null });
    expect(await send(edit.operation_id, "metadata.batch", edit.payload)).toMatchObject({ acceptance: "accepted", delivery: "failed" });
    expect(await read()).toMatchObject({ episode: { status: "error", title: "Edited" }, outcome: { state: "failed", error: { code: "delivery_failed" } } });
    const future = text.replace("2020-", "2099-");
    const guard = { mode: "update", original_sha256: edit.metadata.sha256, intent: "schedule", proposed_at_ms: Date.parse("2099-01-01T00:00:00Z"), confirm_withdrawal: true };
    expect((await post("preview", { payload: { episodes: [{ ...guard, episode_id: ep, toml: future }] } })).status).toBe(409);
    const move = await episode(future, guard);
    expect((await post("operations", { expected_revision: revision, operation_id: move.operation_id, action: "metadata.batch", payload: move.payload })).status).toBe(409);
    if (route === "recover") {
      const result = await post("recover", { operation_id: crypto.randomUUID(), expected_revision: revision, episode_id: ep });
      expect(await result.json()).toMatchObject({ delivery: "applied" });
      expect(await read()).toMatchObject({ episode: { status: "published" }, outcome: { state: "applied", error: null } });
      expect(await (await env.DELIVERY_BUCKET.get(`${show}/feed.xml`))!.text()).toContain("Edited");
      return;
    }
    if (route === "cancel") {
      const cancel = await episode(text.replace("publish=true", "publish=false"), { mode: "update", original_sha256: edit.metadata.sha256, intent: "unpublish", proposed_at_ms: null });
      await send(cancel.operation_id, "metadata.batch", cancel.payload);
      guard.original_sha256 = cancel.metadata.sha256;
      expect(await read()).toMatchObject({ episode: { status: "unpublished" }, outcome: { state: "applied", error: null } });
    } else {
      const stopId = crypto.randomUUID();
      const stopped = await put(`${show}/_versions/${stopId}/show.toml`, showText.replace("publish=true", "publish=false"));
      await runInDurableObject(env.SHOWS.getByName(show), async (_instance: ShowDO, state) => {
        await acceptShowMetadata(state.storage, env.MANAGEMENT_BUCKET, "", show, operationSchema.parse({
          protocol_version: 1, expected_revision: revision, operation_id: stopId, action: "metadata.batch",
          payload: { show: { mode: "update", metadata: stopped }, episodes: [], confirm_show_stop: true },
        }));
        expect(await withdrawDeletedShow(state.storage, env.DELIVERY_BUCKET, show, async () => { throw new Error("purge failed"); })).toBe("failed");
      });
      revision++;
      expect(await read()).toMatchObject({ episode: { status: "error" }, outcome: { state: "failed" } });
      const recovery = await post("recover", { operation_id: crypto.randomUUID(), expected_revision: revision });
      expect(await recovery.json()).toMatchObject({ delivery: "applied" });
      expect(await read()).toMatchObject({ episode: { status: "scheduled" }, outcome: { state: "pending", error: null } });
    }
    const reschedule = await episode(future, { ...guard, confirm_withdrawal: undefined });
    await send(reschedule.operation_id, "metadata.batch", reschedule.payload);
    expect(await read()).toMatchObject({ episode: { status: "scheduled", time: { instant_ms: guard.proposed_at_ms } } });
    expect((await copier.history()).filter(path => path.endsWith("audio.mp3"))).toHaveLength(1);
  } finally { await copier.reset(); }
});
