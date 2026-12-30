import {canonicalToml,parseToml,showSchema} from "@castloop/domain";
import { expect, test } from "vitest";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { fileExists } from "../src/fs";
import { serveFetch, spawnCapture } from "../test/helpers";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

// Run only against the explicitly started local integration fixture. It exposes
// an unauthenticated test S3 adapter and must never be deployed.
test("standalone CLI syncs revisions with the real local management Worker and R2", async () => {
  const origin = process.env.CASTLOOP_LOCAL_INTEGRATION_ORIGIN;
  if (origin !== "http://127.0.0.1:18787") throw new Error("Expected the dedicated local integration fixture on 127.0.0.1:18787");
  const canonical = (source:string)=>canonicalToml(showSchema.parse(parseToml(source)));
  const base = await mkdtemp(join(tmpdir(), "castloop-real-worker-"));
  const first = join(base, "first"), second = join(base, "second"), collision = join(base, "collision");
  const binary = resolve(SCRIPT_DIR, "../../../dist/castloop.mjs");
  const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), CASTLOOP_ADMIN_TOKEN: "local-integration-token", CASTLOOP_CLI_R2_ACCESS_KEY_ID: "local-test", CASTLOOP_CLI_R2_SECRET_ACCESS_KEY: "local-test" };
  async function run(root: string, ...args: string[]) {
    const media = args.some(a=>["upload-audio","upload-cover","cleanup","inventory"].includes(a));
    const { code, stdout: output, stderr: error } = await spawnCapture(process.execPath, [binary, ...args], { cwd: root, env:media ? env : {...env,
      CASTLOOP_CLI_R2_ACCESS_KEY_ID:"",CASTLOOP_CLI_R2_SECRET_ACCESS_KEY:""} });
    return { code, output, error };
  }
  try {
    await mkdir(first);
    expect((await run(first, "init")).code).toBe(0);
    for (const [key, value] of [["management_url", origin!], ["r2_endpoint", origin!], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"], ["delivery_bucket", "test-delivery"]]) {
      const result = await run(first, "config", "set", key!, value!);
      expect(result.code).toBe(0);
    }
    for (const root of [second, collision]) {
      await mkdir(root);
      expect((await run(root, "init")).code).toBe(0);
      await copyFile(join(first, ".castloop/config.toml"), join(root, ".castloop/config.toml"));
    }
    const created = await run(first, "show", "new");
    expect(created.code).toBe(0);
    const showId = created.output.match(/s-[0-9abcdefghjkmnpqrstvwxyz]{8}/)?.[0];
    expect(showId).toBeDefined();
    const showPath = join(first, showId!, "show.toml");
    const original = await readFile(showPath, "utf8");
    expect((await fetch(`${origin}/__local-fixture/lose-operation`, { method: "POST" })).status).toBe(200);
    const pushed = await run(first, "push", "--show", showId!, "--json");
    const uncertain = JSON.parse(pushed.output) as { shows: { operation_id: string; acceptance: string; receipt_retained: boolean }[] };
    const uncertainOperationId = uncertain.shows[0]!.operation_id;
    expect({ code: pushed.code, error: pushed.error, body: uncertain }).toMatchObject({ code: 1, error: "", body: { shows: [{ show_id: showId, acceptance: "unknown", receipt_retained: true, operation_id: expect.any(String) }] } });
    const retried = await run(first, "operation", "retry", uncertainOperationId, "--json");
    expect({ code: retried.code, error: retried.error, body: JSON.parse(retried.output) }).toMatchObject({ code: 2, error: "", body: { show_id: showId, result: { acceptance: "already_accepted", accepted_revision: 1, validation_issues: expect.arrayContaining([expect.objectContaining({ path: "show.title" })]) } } });
    await mkdir(join(collision, showId!));
    await writeFile(join(collision, showId!, "show.toml"), original);
    const collided = await run(collision, "push", "--show", showId!, "--json");
    const collisionResult = JSON.parse(collided.output) as { show_id_changes: { old_show_id: string; new_show_id: string }[]; shows: { show_id: string; result: { acceptance: string } }[] };
    expect({ code: collided.code, error: collided.error }).toEqual({ code: 2, error: "" });
    expect(collisionResult.show_id_changes).toHaveLength(1);
    const freshShowId = collisionResult.show_id_changes[0]!.new_show_id;
    expect(freshShowId).not.toBe(showId);
    expect(collisionResult.shows[0]).toMatchObject({ show_id: freshShowId, result: { acceptance: "accepted" } });
    expect(await readFile(join(collision, freshShowId, "show.toml.bak"), "utf8")).toBe(original);
    const listed = await run(first, "show", "list", "--json");
    expect({ code: listed.code, body: JSON.parse(listed.output) }).toMatchObject({ code: 0, body: { shows: expect.arrayContaining([expect.objectContaining({ show_id: showId, revision: 1 })]) } });
    const pulled = await run(second, "pull", "--show", showId!, "--json");
    expect({ code: pulled.code, error: pulled.error, body: JSON.parse(pulled.output) }).toMatchObject({ code: 0, error: "", body: { shows: [{ show_id: showId, revision: 1 }] } });
    expect(await readFile(join(second, showId!, "show.toml"), "utf8")).toBe(canonical(original));
    const local = `${original}\n# local edit\n`, remote = original.replace('title = ""','title = "Remote"');
    await writeFile(join(second, showId!, "show.toml"), local);
    await writeFile(showPath, remote);
    const updated = await run(first, "push", "--show", showId!, "--json");
    expect({ code: updated.code, output: JSON.parse(updated.output) }).toMatchObject({ code: 2, output: { shows: [{ result: { accepted_revision: 2 } }] } });
    const stale = await run(second, "push", "--show", showId!, "--json");
    expect({ code: stale.code, output: JSON.parse(stale.output) }).toMatchObject({ code: 3, output: { shows: [{ show_id: showId, acceptance: "rejected" }] } });
    const conflict = await run(second, "pull", "--show", showId!, "--json");
    expect({ code: conflict.code, output: JSON.parse(conflict.output) }).toMatchObject({ code: 0, output: { shows: [{ revision: 2, backups: [join(second, showId!, "show.toml.bak")] }] } });
    expect(await readFile(join(second, showId!, "show.toml"), "utf8")).toBe(canonical(remote));
    expect(await readFile(join(second, showId!, "show.toml.bak"), "utf8")).toBe(local);
    const publicResponse = await fetch(`${origin}/public/${showId}/feed.xml`);
    expect(publicResponse.status).toBe(404);
    const publishedShow = `schema_version = 1\nid = "${showId}"\npublish = true\ntitle = "Local Integration Show"\ndescription = "Show description"\nwebsite = "https://example.com"\nlanguage = "en"\ntimezone = "UTC"\nartwork = "cover.png"\ncategories = [{name="Technology"}]\nexplicit = false\n`;
    await writeFile(showPath, publishedShow);
    const enabled = await run(first, "push", "--show", showId!, "--json");
    expect(JSON.parse(enabled.output)).toMatchObject({ shows: [{ result: { acceptance: "accepted", accepted_revision: 3 } }] });
    const image = new PNG({ width: 1400, height: 1400 });
    image.data.fill(255);
    const coverPath = join(base, "cover.png");
    await writeFile(coverPath, PNG.sync.write(image, { colorType: 2 }));
    const cover = await run(first, "show", "upload-cover", showId!, coverPath, "--json");
    expect({ code: cover.code, output: JSON.parse(cover.output), error: cover.error }).toMatchObject({ code: 0, error: "", output: { result: { acceptance: "accepted" } } });
    const madeEpisode = await run(first, "episode", "new", showId!);
    expect(madeEpisode.code).toBe(0);
    expect(madeEpisode.output).toContain("episode.toml");
    const episodeId = madeEpisode.output.match(/e-[0-9abcdefghjkmnpqrstvwxyz]{8}/)?.[0];
    expect(episodeId).toBeDefined();
    const episodePath = join(first, showId!, episodeId!, "episode.toml");
    await writeFile(episodePath, `schema_version = 1\nid = "${episodeId}"\nshow_id = "${showId}"\npublish = true\ntitle = "Local episode"\ndescription = "Episode description"\npublished_at = 2020-01-01T00:00:00Z\n`);
    const episodePush = await run(first, "push", "--show", showId!, "--json");
    expect(JSON.parse(episodePush.output)).toMatchObject({ shows: [{ result: { acceptance: "accepted" } }] });
    const audioPath = resolve(SCRIPT_DIR, "../test/fixture.mp3");
    const audio = await run(first, "episode", "upload-audio", showId!, episodeId!, audioPath, "--json");
    {
      expect(JSON.parse(audio.output)).toMatchObject({result:{acceptance:"accepted"}});
      const info = await run(second,"episode","info",showId!,episodeId!,"--json");
      expect(JSON.parse(info.output).data.audio.mime).toBe("audio/mpeg");
      const before = await readFile(join(second,showId!,"show.toml"));
      const state = await readFile(join(second,".castloop","state.json"));
      await fetch(origin+"/__local-fixture/interrupt-pull",{method:"POST"});
      expect((await run(second,"pull","--show",showId!)).code).toBe(1);
      expect(await readFile(join(second,showId!,"show.toml"))).toEqual(before);
      expect(await readFile(join(second,".castloop","state.json"))).toEqual(state);
      expect((await run(second,"pull","--show",showId!)).code).toBe(0);
      expect(await readFile(join(second,showId!,episodeId!,"episode.toml"),"utf8")).toContain("Local episode");
      expect(await (await fetch(origin+"/__local-fixture/toml-requests")).json()).toEqual({count:0});
    }
    expect({ code: audio.code, error: audio.error, output: JSON.parse(audio.output) }).toMatchObject({ code: 0, error: "", output: { result: { acceptance: "accepted", delivery: "applied" } } });
    if (process.env.CASTLOOP_LOCAL_LARGE_AUDIO === "1") {
      for (const name of ["50mib-silence.mp3", "100mib-silence.mp3"]) {
        const largePath = resolve(SCRIPT_DIR, `../../../.local-test/mp3-decoder/${name}`);
        const uploaded = await run(first, "episode", "upload-audio", showId!, episodeId!, largePath, "--json");
        expect({ code: uploaded.code, error: uploaded.error, output: JSON.parse(uploaded.output) }).toMatchObject({ code: 0, error: "", output: { result: { acceptance: "accepted", delivery: "applied" } } });
        const expected = createHash("sha256"), actual = createHash("sha256");
        for await (const chunk of createReadStream(largePath)) expected.update(chunk);
        const response = await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`);
        expect(response.status).toBe(200);
        expect(response.body).not.toBeNull();
        for await (const chunk of response.body!) actual.update(chunk);
        expect(actual.digest("hex")).toBe(expected.digest("hex"));
      }
      const restoredAudio = await run(first, "episode", "upload-audio", showId!, episodeId!, audioPath, "--json");
      expect({ code: restoredAudio.code, error: restoredAudio.error }).toEqual({ code: 0, error: "" });
    }
    const checked = await run(first, "check", "--show", showId!, "--json");
    expect({ code: checked.code, body: JSON.parse(checked.output) }).toMatchObject({ code: 0, body: { checks: [{ show_id: showId, result: { issues: [] } }] } });
    const inventory = await run(first, "inventory", "--show", showId!, "--json");
    expect({ code: inventory.code, body: JSON.parse(inventory.output) }).toMatchObject({ code: 0, body: { shows: [{ show_id: showId, issues: [], records: expect.arrayContaining([expect.objectContaining({ kind: "audio", episode_id: episodeId, state: "present" })]) }] } });
    const preview = await run(first, "cleanup", "--show", showId!, "--older-than", "1", "--json");
    expect({ code: preview.code, body: JSON.parse(preview.output) }).toMatchObject({ code: 0, body: { apply_requested: false, previews: [{ show_id: showId, candidates: [] }] } });
    const feed = await fetch(`${origin}/public/${showId}/feed.xml`);
    expect(feed.status).toBe(200);
    const initialFeed = await feed.text();
    expect(initialFeed).toContain("Local episode");
    const guid = initialFeed.match(/<guid[^>]*>([^<]+)<\/guid>/)?.[1];
    expect(guid).toBeDefined();
    const media = await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`);
    expect(media.status).toBe(200);
    expect(Buffer.from(await media.arrayBuffer())).toEqual(await readFile(audioPath));
    expect((await run(first,"episode","upload-audio",showId!,episodeId!,audioPath,"--json")).code).toBe(0);
    const aged = await fetch(`${origin}/__local-fixture/age/${showId}`, { method: "POST" });
    const rebuild = await run(first,"recover",showId!,"--rebuild","--yes","--json");
    expect({code:rebuild.code,data:JSON.parse(rebuild.output)}).toMatchObject({code:0,data:{data:{action:"done",expected_count:2}}});
    expect(await (await fetch(origin+"/public/"+showId+"/feed.xml")).text()).toContain(guid!);
    expect(aged.status).toBe(200);
    expect((await aged.json() as { count: number }).count).toBeGreaterThan(2);
    const initialDeletes = await (await fetch(`${origin}/__local-fixture/delete-count`)).json() as { count: number };
    expect((await fetch(`${origin}/__local-fixture/lose-claim`, { method: "POST" })).status).toBe(200);
    const uncertainClaim = await run(first, "cleanup", "--show", showId!, "--older-than", "1", "--apply", "--yes", "--json");
    expect({ code: uncertainClaim.code, error: uncertainClaim.error, body: JSON.parse(uncertainClaim.output) }).toMatchObject({ code: 1, error: "", body: { events: expect.arrayContaining([expect.objectContaining({ type: "claim_prepared", show_id: showId })]) } });
    expect((await (await fetch(`${origin}/__local-fixture/delete-count`)).json() as { count: number }).count).toBe(initialDeletes.count);
    expect((await fetch(`${origin}/__local-fixture/lose-completion`, { method: "POST" })).status).toBe(200);
    // Recover the server-side claim from a different workspace without its receipt.
    const cleanup = await run(second, "cleanup", "--show", showId!, "--older-than", "1", "--apply", "--yes", "--json");
    const cleanupBody = JSON.parse(cleanup.output) as { events: { type: string; key?: string; issues?: string[] }[] };
    expect({ code: cleanup.code, error: cleanup.error }).toEqual({ code: 1, error: "" });
    expect(cleanupBody.events.some(event => event.type === "pending")).toBe(false);
    const beforeRetry = await (await fetch(`${origin}/__local-fixture/delete-count`)).json() as { count: number };
    expect(beforeRetry.count).toBeGreaterThan(initialDeletes.count);
    const cleanupRetry = await run(first, "cleanup", "--show", showId!, "--older-than", "1", "--apply", "--yes", "--json");
    expect({ code: cleanupRetry.code, error: cleanupRetry.error, body: JSON.parse(cleanupRetry.output) }).toMatchObject({ code: 0, error: "", body: { events: expect.arrayContaining([expect.objectContaining({ type: "pending", show_id: showId })]) } });
    expect((JSON.parse(cleanupRetry.output) as { events: { type: string; issues?: string[] }[] }).events.some(event => event.type === "skipped" && event.issues?.includes("protected"))).toBe(true);
    const afterRetry = await (await fetch(`${origin}/__local-fixture/delete-count`)).json() as { count: number };
    expect(afterRetry.count).toBe(beforeRetry.count);
    const afterCleanup = await run(first, "check", "--show", showId!, "--json");
    expect({ code: afterCleanup.code, body: JSON.parse(afterCleanup.output) }).toMatchObject({ code: 0, body: { checks: [{ show_id: showId, result: { issues: [] } }] } });
    expect(Buffer.from(await (await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`)).arrayBuffer())).toEqual(await readFile(audioPath));
    const episodeBody = await readFile(episodePath, "utf8");
    await writeFile(showPath, publishedShow.replace('title = "Local Integration Show"', 'title = "Invalid\\u0001"'));
    const invalidShow = await run(first, "push", "--show", showId!, "--json");
    expect({ code: invalidShow.code, body: JSON.parse(invalidShow.output) }).toMatchObject({ code: 2, body: { shows: [{ result: { acceptance: "accepted", validation_issues: expect.arrayContaining([expect.objectContaining({ path: "show.title" })]) } }] } });
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).toContain("Local episode");
    expect(Buffer.from(await (await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`)).arrayBuffer())).toEqual(await readFile(audioPath));
    await writeFile(episodePath, episodeBody.replace("Local episode", "Update while invalid"));
    const invalidUpdate = await run(first, "push", "--show", showId!, "--json");
    expect({ code: invalidUpdate.code, body: JSON.parse(invalidUpdate.output) }).toMatchObject({ code: 2, body: { shows: [{ acceptance: "rejected" }] } });
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).not.toContain("Update while invalid");
    await writeFile(showPath, publishedShow);
    await writeFile(episodePath, episodeBody);
    const repaired = await run(first, "push", "--show", showId!, "--json");
    expect({ code: repaired.code, body: JSON.parse(repaired.output) }).toMatchObject({ code: 0, body: { shows: [{ result: { acceptance: "accepted" } }] } });
    await writeFile(episodePath, episodeBody.replace('title = "Local episode"', 'title = "Invalid\\u0002"'));
    const invalidEpisode = await run(first, "push", "--show", showId!, "--json");
    expect({ code: invalidEpisode.code, body: JSON.parse(invalidEpisode.output) }).toMatchObject({ code: 2, body: { shows: [{ result: { acceptance: "accepted", validation_issues: expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining("title") })]) } }] } });
    expect((await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`)).status).toBe(404);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).not.toContain(guid!);
    await writeFile(episodePath, episodeBody.replace("Local episode", "Updated episode"));
    const changed = await run(first, "push", "--show", showId!, "--json");
    expect({ code: changed.code, body: JSON.parse(changed.output) }).toMatchObject({ code: 0, body: { shows: [{ result: { acceptance: "accepted", delivery: "applied" } }] } });
    const updatedFeed = await (await fetch(`${origin}/public/${showId}/feed.xml`)).text();
    expect(updatedFeed).toContain("Updated episode");
    expect(updatedFeed).toContain(guid!);
    const replacementPath = join(base, "replacement.mp3");
    const replacement = Buffer.concat([await readFile(audioPath), Buffer.alloc(128)]);
    await writeFile(replacementPath, replacement);
    const replaced = await run(first, "episode", "upload-audio", showId!, episodeId!, replacementPath, "--json");
    expect({ code: replaced.code, body: JSON.parse(replaced.output) }).toMatchObject({ code: 0, body: { result: { acceptance: "accepted", delivery: "applied" } } });
    expect(Buffer.from(await (await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`)).arrayBuffer())).toEqual(replacement);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).toContain(guid!);
    const removed = await run(first, "episode", "delete", showId!, episodeId!, "--yes", "--json");
    expect({ code: removed.code, body: JSON.parse(removed.output) }).toMatchObject({ code: 0, body: { result: { acceptance: "accepted", delivery: "applied" } } });
    expect((await fetch(`${origin}/public/${showId}/${episodeId}/audio.mp3`)).status).toBe(404);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).not.toContain("Updated episode");
    const scheduledDraft = await run(first, "episode", "new", showId!);
    const scheduledId = scheduledDraft.output.match(/e-[0-9abcdefghjkmnpqrstvwxyz]{8}/)?.[0];
    expect(scheduledId).toBeDefined();
    const release = new Date(Date.now() + 3600000).toISOString();
    await writeFile(join(first, showId!, scheduledId!, "episode.toml"), `schema_version = 1\nid = "${scheduledId}"\nshow_id = "${showId}"\npublish = true\ntitle = "Scheduled episode"\ndescription = "Future release"\npublished_at = ${release}\n`);
    const scheduledMeta = await run(first, "push", "--show", showId!, "--json");
    expect(JSON.parse(scheduledMeta.output)).toMatchObject({ shows: [{ result: { acceptance: "accepted" } }] });
    const scheduledAudio = await run(first, "episode", "upload-audio", showId!, scheduledId!, audioPath, "--json");
    expect({ code: scheduledAudio.code, body: JSON.parse(scheduledAudio.output) }).toMatchObject({ code: 0, body: { result: { acceptance: "accepted", delivery: "scheduled" } } });
    expect((await fetch(`${origin}/public/${showId}/${scheduledId}/audio.mp3`)).status).toBe(404);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).not.toContain("Scheduled episode");
    const showEdit = await run(first, "show", "update", showId!, "--title", "Show with a reservation", "--json");
    expect(JSON.parse(showEdit.output).data).toMatchObject({ delivery: "applied", local_refresh: "updated" });
    const info = await run(first, "episode", "info", showId!, scheduledId!, "--json");
    const details = JSON.parse(info.output).data;
    expect(details).toMatchObject({ status: "scheduled", episode_id: scheduledId });
    const list = await run(first, "episode", "list", showId!, "--status", "scheduled", "--search", "SCHEDULED", "--limit", "1", "--json");
    expect(JSON.parse(list.output).data.episodes).toMatchObject([{ episode_id: scheduledId, status: "scheduled" }]);
    const move = ["episode", "schedule", showId!, scheduledId!, "--at", new Date(Date.now() + 8000).toISOString(), "--if-hash", details.sha256, "--json"];
    const schedulePreview = await run(first, ...move, "--dry-run");
    expect(JSON.parse(schedulePreview.output)).toMatchObject({ exit_code: 0, data: { changes: [{ fields: ["published_at"] }] } });
    const moved = await run(first, ...move);
    expect(JSON.parse(moved.output)).toMatchObject({ exit_code: 0, data: { delivery: "scheduled", local_refresh: "updated" } });
    expect((await run(second, ...move)).code).toBe(3);
    const deadline = Date.now() + 30000;
    let releasedFeed = "";
    do {
      await delay(300);
      releasedFeed = await (await fetch(`${origin}/public/${showId}/feed.xml`)).text();
    } while (!releasedFeed.includes("Scheduled episode") && Date.now() < deadline);
    expect(releasedFeed).toContain("Scheduled episode");
    expect(Buffer.from(await (await fetch(`${origin}/public/${showId}/${scheduledId}/audio.mp3`)).arrayBuffer())).toEqual(await readFile(audioPath));
    const published = await run(second, "episode", "info", showId!, scheduledId!, "--json");
    expect(JSON.parse(published.output).data).toMatchObject({ status: "published", guid: details.guid });
    const later = ["episode", "schedule", showId!, scheduledId!, "--at", release, "--json"];
    expect((await run(first, ...later)).code).toBe(4);
    expect((await run(first, ...later, "--force")).code).toBe(0);
    expect((await run(first, "episode", "unpublish", showId!, scheduledId!, "--json")).code).toBe(0);
    const cancelled = await run(first, "episode", "info", showId!, scheduledId!, "--json");
    expect(JSON.parse(cancelled.output).data.status).toBe("unpublished");
    expect((await run(first, ...later)).code).toBe(0);
    expect((await fetch(`${origin}/public/${showId}/${scheduledId}/audio.mp3`)).status).toBe(404);
    expect((await run(first, "episode", "publish", showId!, scheduledId!, "--json")).code).toBe(0);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).toContain(details.guid);
    const scheduledPath = join(first, showId!, scheduledId!, "episode.toml");
    await writeFile(scheduledPath, (await readFile(scheduledPath, "utf8")).replace("publish = true", "publish = false"));
    const withdrawn = await run(first, "push", "--show", showId!, "--json");
    expect({ code: withdrawn.code, body: JSON.parse(withdrawn.output) }).toMatchObject({ code: 0, body: { shows: [{ result: { acceptance: "accepted", delivery: "applied" } }] } });
    expect((await fetch(`${origin}/public/${showId}/${scheduledId}/audio.mp3`)).status).toBe(404);
    expect(await (await fetch(`${origin}/public/${showId}/feed.xml`)).text()).not.toContain("Scheduled episode");
    await writeFile(showPath, publishedShow.replace("publish = true", "publish = false"));
    const stopUnconfirmed = await run(first, "push", "--show", showId!, "--json");
    expect(stopUnconfirmed.code).toBe(4);
    expect((await fetch(`${origin}/public/${showId}/feed.xml`)).status).toBe(200);
    const stopped = await run(first, "push", "--show", showId!, "--yes", "--json");
    expect({ code: stopped.code, body: JSON.parse(stopped.output) }).toMatchObject({ code: 0, body: { shows: [{ result: { acceptance: "accepted", delivery: "applied" } }] } });
    expect((await fetch(`${origin}/public/${showId}/feed.xml`)).status).toBe(404);
    expect((await fetch(`${origin}/public/${showId}/${scheduledId}/audio.mp3`)).status).toBe(404);

    const deleted = await run(first, "show", "delete", showId!, "--yes", "--json");
    expect({ code: deleted.code, body: JSON.parse(deleted.output) }).toMatchObject({ code: 0, body: { result: { acceptance: "accepted", delivery: "applied" } } });
    expect((await fetch(`${origin}/public/${showId}/feed.xml`)).status).toBe(404);
    // An old saved intent cannot overwrite a newer revision from another workspace.
    const newShow = await run(first, "show", "new");
    const otherId = newShow.output.match(/s-[0-9abcdefghjkmnpqrstvwxyz]{8}/)?.[0];
    expect(otherId).toBeDefined();
    expect((await fetch(`${origin}/__local-fixture/lose-operation`, { method: "POST" })).status).toBe(200);
    const lost = await run(first, "push", "--show", otherId!, "--json");
    const lostId = (JSON.parse(lost.output) as { shows: { operation_id: string }[] }).shows[0]!.operation_id;
    expect(lost.code).toBe(1);
    expect((await run(second, "pull", "--show", otherId!, "--json")).code).toBe(0);
    const otherFile = join(second, otherId!, "show.toml");
    const newer = (await readFile(otherFile,"utf8")).replace('title = ""','title = "Newer"');
    await writeFile(otherFile, newer);
    const newerPush = await run(second, "push", "--show", otherId!, "--json");
    expect({ code: newerPush.code, body: JSON.parse(newerPush.output) }).toMatchObject({ code: 2, body: { shows: [{ result: { accepted_revision: 2 } }] } });
    const staleRetry = await run(first, "operation", "retry", lostId, "--json");
    expect(staleRetry.code).toBe(1);
    expect(JSON.parse(staleRetry.output)).toMatchObject({ operation_id: lostId, acceptance: "unknown", receipt_retained: true, exit_code: 1 });
    const pending = join(first, ".castloop", "pending", lostId + ".json");
    expect(JSON.parse(await readFile(pending, "utf8")).operation.operation_id).toBe(lostId);
    const latest = await run(first, "pull", "--show", otherId!, "--json");
    expect({ code: latest.code, body: JSON.parse(latest.output) }).toMatchObject({ code: 0, body: { shows: [{ revision: 2 }] } });
    expect(await readFile(join(first, otherId!, "show.toml"), "utf8")).toBe(newer);
    expect((await run(first, "operation", "abandon", lostId, "--yes", "--json")).code).toBe(0);
  } finally { await rm(base, { recursive: true, force: true }); }
}, 120000);

import { collectSnapshot, fetchSnapshotPage } from "../src/api";
import { prepareImport } from "../src/import";
import { initWorkspace } from "../src/workspace";

test("private import retries lost registrations and verifies mixed-format Episodes", async () => {
  const origin = "http://127.0.0.1:18787";
  expect(process.env.CASTLOOP_LOCAL_INTEGRATION_ORIGIN).toBe(origin);
  const root = await mkdtemp(join(tmpdir(), "castloop-bulk-"));
  const source = "https://example.org/rss";
  const count = Number(process.env.CASTLOOP_LOCAL_ARCHIVE_SIZE ?? 36);
  if (![36,100,101,1000].includes(count)) throw Error("Unexpected test size");
  const custom = PNG.sync.write(new PNG({width:1401,height:1401}),{colorType:2});
  const xml = `<rss><channel><title>Demo</title><description>About</description><link>https://example.org/</link>
    <itunes:category text="Technology"/><itunes:explicit>false</itunes:explicit><language>ja</language>
    <itunes:image href="https://example.org/pic"/>
    ${Array.from({length:count},(_,i)=>`<item><title>Episode ${i}</title><dc:creator>Guest ${i}</dc:creator>
    ${count === 36 ? '<itunes:image href="https://example.org/custom"/>' : ""}<guid>guid-${i}</guid><description>Notes</description>
    <pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate><enclosure url="https://example.org/${i}"/></item>`).join("")}</channel></rss>`;
  let lost = 0, checks = 0;
  let rejectCover = false;
  type Edit = { episode_id: string; artwork?: { cover: { etag: string } } };
  const batches = new Map<string, Edit[]>();
  let afterPreview: (() => Promise<void>) | undefined;
  const audio = new Set<string>();
  const proxy = await serveFetch(async (request) => {
    const url = new URL(request.url);
    const op = url.pathname.endsWith("/operations") ? await request.clone().json() as {action:string;operation_id:string;payload:{episodes?:Edit[]}} : null;
    const edits = op?.payload.episodes;
    if (op && edits?.length) {
      batches.set(op.operation_id, edits);
      if (rejectCover && batches.size === 2) {
        // Invalidate only the final staged reference. The Worker still verifies every object.
        rejectCover = false;
        edits.at(-1)!.artwork!.cover.etag = '"stale"';
        return fetch(origin + url.pathname + url.search, {
          method: request.method, headers: request.headers, body: JSON.stringify(op),
        });
      }
    }
    if (url.pathname.endsWith("/check") && !url.search) checks++;
    if (op?.action === "audio.set") audio.add(op.operation_id);
    const response = await fetch(origin+url.pathname+url.search,{method:request.method,headers:request.headers,
      body:request.body ? await request.arrayBuffer() : undefined});
    if (url.pathname.endsWith("/preview") && response.ok && afterPreview) {
      const edit = afterPreview;
      afterPreview = undefined;
      await edit();
    }
    if (response.ok && ((!lost && op?.payload.episodes?.length) || (lost === 1 && op?.action === "audio.set"))) {
      lost++;
      return new Response("interrupted",{status:503});
    }
    return response;
  });
  const run = async (...args:string[]) => {
    const { code, stdout: out, stderr: err } = await spawnCapture(process.execPath, [resolve(SCRIPT_DIR,"../../../dist/castloop.mjs"),...args], { cwd:root,
      env:{...process.env,XDG_CONFIG_HOME:join(root,"config"),CASTLOOP_ADMIN_TOKEN:"local-integration-token",
        CASTLOOP_CLI_R2_ACCESS_KEY_ID:"local-test",CASTLOOP_CLI_R2_SECRET_ACCESS_KEY:"local-test"} });
    return {code,out,err};
  };
  try {
    const input = await prepareImport(root,source,{timezone:"Asia/Tokyo"},async url => {
      if (url === source) return new Response(xml);
      if (url.endsWith("custom")) return new Response(new Uint8Array(custom));
      if (url.endsWith("pic")) return new Response(new Uint8Array(PNG.sync.write(new PNG({width:1400,height:1400}),{colorType:2})));
      return new Response(await readFile(join(SCRIPT_DIR,"../test/fixture."+["mp3","m4a","aac"][Number(url.split("/").pop())%3])));
    });
    expect(input.issues).toEqual([]);
    await initWorkspace(root);
    const config = join(root,".castloop/config.toml");
    const settings = `management_url = "${proxy.url.origin}"
r2_endpoint = "${origin}"
account_id = "${"a".repeat(32)}"
management_bucket = "test-bucket"
delivery_bucket = "test-delivery"`;
    await writeFile(config,settings);
    const upload = () => run("import","upload","--json");
    const showFile = join(root,input.plan.toml);
    const unpublished = await readFile(showFile,"utf8");
    await writeFile(showFile,unpublished.replace(/publish\s*=\s*false/,"publish = true"));
    expect((await upload()).code).toBe(2);
    expect(await fileExists(join(root,".castloop/import/upload.json"))).toBe(false);
    await writeFile(showFile,unpublished);
    if (count === 36) {
      // Four otherwise valid TOMLs exceed 900,000 UTF-8 bytes, but fit the 1 MiB request limit.
      for (const item of input.plan.items.slice(0, 4)) {
        const path = join(root, item.toml);
        await writeFile(path, (await readFile(path, "utf8")) + "\n#" + "あ".repeat(75_000));
      }
    }
    const first = await upload();
    expect(lost,first.out+first.err).toBe(1);
    await writeFile(config,settings.replace("test-delivery","other-bucket"));
    expect((await upload()).code).toBe(3);
    await writeFile(config,settings);
    if (count === 36) {
      rejectCover = true;
      const rejected = await upload();
      expect(rejected.code, rejected.out + rejected.err).toBe(3);
      expect(JSON.parse(rejected.out).issues).toContainEqual(expect.objectContaining({ code: "identity_conflict" }));
      const [accepted, refused] = [...batches.values()];
      expect(accepted).toHaveLength(3);
      expect(refused).toHaveLength(20);
      const bytes = (items: Edit[]) => Buffer.byteLength(JSON.stringify(items));
      expect(bytes(accepted!)).toBeLessThanOrEqual(900_000);
      expect(bytes([...accepted!, refused![0]!])).toBeGreaterThan(900_000);
      const id = input.plan.show_id;
      const snapshot = await collectSnapshot(id, cursor => fetchSnapshotPage(origin, "local-integration-token", id, cursor));
      expect(snapshot.entries.slice(1).map(e => e.episode_id)).toEqual(accepted!.map(e => e.episode_id).sort());
      expect((await fetch(origin + "/public/" + id + "/feed.xml")).status).toBe(404);
      expect(audio.size).toBe(0);
    }
    const writesUrl=origin+"/__local-fixture/interrupt-audio";
    await fetch(writesUrl,{method:"POST"});
    const interrupted = await upload();
    expect(interrupted.code, interrupted.out + interrupted.err).toBe(1);
    if (count === 36) {
      const attempts = [...batches.values()];
      expect(attempts.map(batch => batch.length)).toEqual([3, 20, 20, 13]);
      expect(attempts[2]!.map(e => e.episode_id)).toEqual(attempts[1]!.map(e => e.episode_id));
    }
    expect(audio.size).toBe(0);
    expect(await (await fetch(writesUrl)).json()).toHaveLength(1);
    const second = await upload();
    expect(lost,second.out+second.err).toBe(2);
    const verified = await upload();
    expect(verified.code,verified.out+verified.err).toBe(0);
    expect(JSON.parse(verified.out)).toMatchObject({completed:count-1,skipped:1,unresolved:0,publish:false});
    expect(checks).toBe(1);
    expect(audio.size).toBe(count);
    expect(JSON.parse((await upload()).out).skipped).toBe(count);
    expect(audio.size).toBe(count);
    const writes = await (await fetch(writesUrl)).json() as string[];
    expect(writes).toHaveLength(count+1);
    expect(writes[0]).not.toBe(writes[1]);
    expect(writes[0]!.split("/")[1]).toBe(writes[1]!.split("/")[1]);
    expect((await run("push")).code).toBe(0);
    const show = input.plan.show_id;
    const firstItem = input.plan.items[0]!;
    const imageUrl = origin+"/public/"+show+"/"+firstItem.episode_id+"/covers/"+firstItem.cover?.sha256+".png";
    if (count === 36) expect((await fetch(imageUrl)).status).toBe(404);
    expect((await fetch(origin+"/public/"+firstItem.audio!.path)).status).toBe(404);
    const feed = origin+"/public/"+show+"/feed.xml";
    expect((await fetch(feed)).status).toBe(404);
    if (count > 100) {
      const decline = await run("show","publish",show,"--json");
      expect(decline.code,decline.out).toBe(4);
      // Change only an Episode after the Worker prepares the preview, leaving the Show hash unchanged.
      let editResult = "preview not requested";
      afterPreview = async () => {
        const edit = await run("episode","update",show,input.plan.items[0]!.episode_id,"--title","Revised","--json");
        editResult = edit.code === 0 ? "edited" : edit.out+edit.err;
      };
      const stale = await run("show","publish",show,"--json","--yes");
      expect(editResult).toBe("edited");
      expect(stale.code,stale.out+stale.err).toBe(3);
      expect((await fetch(feed)).status).toBe(404);
    }
    const published = await run("show","publish",show,"--json",...(count>100 ? ["--yes"] : []));
    expect(published.code,published.out+published.err).toBe(0);
    const enabled = await readFile(showFile,"utf8");
    expect((await upload()).code).toBe(2);
    await writeFile(showFile,unpublished);
    expect((await upload()).code).toBe(3);
    await writeFile(showFile,enabled);
    const rss = await (await fetch(feed)).text();
    for (const item of input.plan.items) {
      expect(rss).toContain(item.guid);
      expect(rss).toContain(item.audio!.path);
    }
    for (const item of input.plan.items.slice(0,3)) {
      const file = await fetch(origin+"/public/"+item.audio!.path);
      expect(Buffer.from(await file.arrayBuffer())).toEqual(await readFile(join(root,item.audio!.path)));
    }
    expect(rss).toContain("<dc:creator>Guest 0</dc:creator>");
    if (count === 36) {
      expect(custom.equals(Buffer.from(await (await fetch(imageUrl)).arrayBuffer()))).toBe(true);
      const episode = (verb:string, ...args:string[]) => run("episode",verb,show,firstItem.episode_id,...args,"--json");
      const edit = await episode("update","--author","Revised","--clear-artwork");
      expect(edit.code,edit.out+edit.err).toBe(0);
      expect(await (await fetch(feed)).text()).toContain("<dc:creator>Revised</dc:creator>");
      expect((await fetch(imageUrl)).status).toBe(404);
      expect((await fetch(origin+"/public/"+firstItem.audio!.path)).status).toBe(200);
      const hash = JSON.parse((await episode("info")).out).data.sha256;
      const restored = await episode("upload-cover",join(root,firstItem.cover!.path),"--if-hash",hash);
      expect(restored.code,restored.out+restored.err).toBe(0);
      expect(custom.equals(Buffer.from(await (await fetch(imageUrl)).arrayBuffer()))).toBe(true);
      expect((await episode("update","--clear-author")).code).toBe(0);
      expect(await (await fetch(feed)).text()).not.toContain("<dc:creator>Revised</dc:creator>");
    }
    const changed = await run("episode","upload-audio",show,firstItem.episode_id,join(SCRIPT_DIR,"../test/fixture.m4a"),"--json");
    expect(changed.code,changed.out+changed.err).toBe(0);
    expect((await fetch(origin+"/public/"+firstItem.audio!.path)).status).toBe(404);
    const updated = await (await fetch(feed)).text();
    expect(updated).toContain(firstItem.guid);
    expect(updated).toContain(firstItem.episode_id+"/audio.m4a");
    const transfer = async (body:object) => {
      const response = await fetch(origin+"/v1/shows/"+show+"/redirect",{method:"POST",headers:{
        Authorization:"Bearer local-integration-token","Castloop-Protocol":"4","Content-Type":"application/json"},
        body:JSON.stringify({show_id:show,protocol_version:4,...body})});
      expect(response.status).toBe(200);
      return await response.json() as {revision:number};
    };
    const destination="https://example.org/new.xml?test=1";
    const start={expected_revision:(await transfer({action:"status"})).revision,action:"start",operation_id:crypto.randomUUID(),destination};
    await transfer(start);
    const redirected=await fetch(feed+"?source=old",{redirect:"manual"});
    expect(redirected.status).toBe(301);
    expect(redirected.headers.get("location")).toBe(destination);
    expect((await fetch(origin+"/public/"+input.plan.items[1]!.audio!.path)).status).toBe(200);
    const cancel={action:"cancel",operation_id:crypto.randomUUID(),expected_revision:(await transfer({action:"status"})).revision};
    await transfer(cancel);
    const restored=await fetch(feed,{redirect:"manual"});
    expect(restored.status).toBe(200);
    expect(await restored.text()).toBe(updated);
    const resumed=await transfer({...cancel,step:"complete"});
    const restart={...start,operation_id:crypto.randomUUID(),expected_revision:resumed.revision};
    await transfer(restart);
    const status=await transfer({...restart,step:"complete"});
    const finish={action:"finish",operation_id:crypto.randomUUID(),expected_revision:status.revision,confirmed:true};
    await transfer(finish);
    expect((await fetch(feed,{redirect:"manual"})).status).toBe(301);
    await transfer({...finish,step:"release"});
    expect((await fetch(feed,{redirect:"manual"})).status).toBe(404);
    await transfer({...finish,step:"complete"});
    expect((await fetch(origin+"/public/"+input.plan.items[1]!.audio!.path)).status).toBe(404);
  } finally { await proxy.stop(true); await rm(root,{recursive:true,force:true}); }
},900_000);
