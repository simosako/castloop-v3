import { join } from "node:path";
import { newGuid, newId, type MutationV3 } from "@castloop/domain";
import type { Installation } from "../../../scripts/live/cloud";
import { UncertainOperationError, detail, managementRequest, submitOperation } from "../src/api";
import { createR2Client, putR2Audio, putR2Cover } from "../src/r2";
import { inspectAudio } from "../src/media";

type Json = (args: string[], code?: number) => Promise<any>;
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
export async function largeArchive(run: Installation, json: Json, png: Buffer) {
  const show = (run.second = newId("show"));
  await run.persist();
  const bucket = run.management;
  const origin = run.managementUrl;
  const endpoint = (resource: string, body: object) =>
    managementRequest(origin, run.admin, show, resource, { protocol_version: 3, ...body }) as Promise<Record<string, any>>;
  const source = createR2Client({
    bucket,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
    accessKeyId: process.env.CASTLOOP_CLI_R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY!,
  });
  const path = join(import.meta.dir, "../test/fixture.mp3");
  const facts = await inspectAudio(path);
  const feedUrl = run.deliveryUrl + "/" + show + "/feed.xml";
  const guids = new Set<string>();
  const check = async (count: number) => {
    const xml = await (await fetch(feedUrl)).text();
    const found = [...xml.matchAll(/<guid[^>]*>([^<]+)/g)].map((m) => m[1]);
    ensure(
      found.length === count && new Set(found).size === count && found.every((g) => guids.has(g)),
      "Unexpected feed at " + count + ": " + found.length,
    );
    const audio = run.deliveryUrl + "/" + show + "/" + eid(count) + "/audio.mp3";
    ensure(
      xml.includes(audio) && Buffer.from(await (await fetch(audio)).arrayBuffer()).equals(await Bun.file(path).bytes()),
      "Last enclosure differs",
    );
    console.log("Verified", count, "GUIDs and final MP3", Buffer.byteLength(xml), "RSS bytes");
  };
  let revision = 0;
  const op = () => ({ operation_id: crypto.randomUUID(), expected_revision: revision, protocol_version: 3 as const });
  const submit = async (input: MutationV3) => {
    run.check();
    const r = await submitOperation(origin, run.admin, show, input).catch(async (err) => {
      if (!(err instanceof UncertainOperationError)) throw err;
      console.log("Retrying uncertain operation", input.operation_id);
      return submitOperation(origin, run.admin, show, input, undefined, true);
    });
    ensure(r.acceptance === "accepted" || r.acceptance === "already_accepted", "Unexpected acceptance");
    revision = r.accepted_revision;
    return r.delivery;
  };
  const toml = `schema_version=1
id="${show}"
publish=false
title="Synthetic archive"
description="Disposable verification"
website="https://example.org"
language="en"
timezone="UTC"
artwork="cover.png"
categories=[{name="Technology"}]
explicit=false`;
  const eid = (i: number) => "e-" + String(i).padStart(8, "0");
  const episode = (i: number) => {
    const guid = newGuid();
    guids.add(guid);
    return {
      episode_id: eid(i),
      mode: "create" as const,
      guid,
      toml: `schema_version=1
id="${eid(i)}"
show_id="${show}"
publish=true
title="Episode ${i}"
description="Test ${i} & details"
published_at=2020-01-01T00:00:00Z`,
    };
  };
  const toggle = async (active: boolean) => {
    const before = await detail(origin, run.admin, show);
    return submit({
      ...op(),
      action: "metadata.batch",
      payload: {
        episodes: [],
        confirm_show_stop: true,
        show: { mode: "update", original_sha256: before.sha256, toml: toml.replace("publish=false", "publish=" + active) },
      },
    });
  };
  const upload = async (i: number) => {
    run.check();
    const operation_id = crypto.randomUUID();
    const audio = await putR2Audio(source, bucket, show + "/" + eid(i) + "/_versions/" + operation_id + "/audio.mp3", path, facts);
    return () =>
      submit({
        ...op(),
        operation_id,
        action: "audio.set",
        payload: {
          episode_id: eid(i),
          audio: { ...audio, sha256: facts.sha256 },
          facts: { mime: facts.mime, duration_ms: facts.duration_ms },
        },
      });
  };
  try {
    await submit({ ...op(), action: "metadata.batch", payload: { show: { mode: "create", toml }, episodes: [] } });
    const coverOp = op();
    const cover = await putR2Cover(source, bucket, show + "/_versions/" + coverOp.operation_id + "/cover.png", png, "image/png");
    await submit({
      ...coverOp,
      action: "cover.set",
      payload: {
        cover: { ...cover, sha256: cover.sha256! },
        logical_name: "cover.png",
        facts: { width: 1400, height: 1400, mime: "image/png", alpha: false, color: "rgb" },
      },
    });
    let first = 1;
    for (const count of [100, 499, 999]) {
      if (first > 1) ensure((await toggle(false)) === "applied", "Could not stop archive");
      for (let i = first; i <= count; i += 25) {
        const numbers = Array.from({ length: Math.min(25, count - i + 1) }, (_, j) => i + j);
        await submit({ ...op(), action: "metadata.batch", payload: { episodes: numbers.map(episode) } });
        const actions = await Promise.all(numbers.map(upload));
        for (const apply of actions) ensure((await apply()) === "applied", "Registration failed");
        console.log("Staged", numbers.at(-1));
      }
      const started = Date.now();
      const result = await toggle(true);
      if (count === 100) ensure(result === "applied", "101-copy boundary failed");
      else {
        ensure(result === "failed", "Expected copy limit");
        ensure((await fetch(feedUrl)).status === 404, "Unexpected public feed before rebuild");
        const hold = await endpoint("recover", { action: "current" });
        await endpoint("recover", { action: "preview", hold_id: hold.hold_id });
        await json(["recover", show, "--rebuild", "--yes"]);
      }
      console.log("Published baseline", count, Date.now() - started, "ms");
      await check(count);
      const next = count + 1,
        apply = await upload(next);
      const start = Date.now();
      ensure(
        (await submit({ ...op(), action: "metadata.batch", payload: { episodes: [episode(next)] } })) === "blocked",
        "Incomplete Episode was eligible",
      );
      const audioStart = Date.now();
      ensure((await apply()) === "applied", "Increment failed");
      console.log("Added", next, "metadata", audioStart - start, "ms audio", Date.now() - audioStart, "ms");
      await check(next);
      first = next + 1;
    }
    await json(["check", "--show", show]);
    await json(["episode", "update", show, eid(1000), "--title", "Edited archive item"]);
    await check(1000);
    const bookmark = (await json(["restore", show, "--get-bookmark"])).data.bookmark;
    await json(["episode", "unpublish", show, eid(1000)]);
    await check(999);
    await json(["restore", show, "--bookmark", bookmark, "--yes"]);
    await json(["restore-resume", show, "--yes"]);
    await check(1000);
    await run.download(show);
  } finally {
    source.destroy();
  }
}
