import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { newGuid, newId, type MutationV4 } from "@castloop/domain";
import type { Installation } from "../../../scripts/live/cloud";
import { UncertainOperationError, detail, submitOperation } from "../src/api";
import { createR2Client, putR2Audio, putR2Cover } from "../src/r2";
import { inspectAudio } from "../src/media";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

type Json = (args: string[], code?: number) => Promise<any>;
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
export async function largeArchive(run: Installation, json: Json, png: Buffer, artwork?: Buffer) {
  const show = (run.second = newId("show"));
  await run.persist();
  const bucket = run.management;
  const origin = run.managementUrl;
  const source = createR2Client({
    bucket,
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
    accessKeyId: process.env.CASTLOOP_CLI_R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY!,
  });
  const path = join(SCRIPT_DIR, "../test/fixture.mp3");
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
      xml.includes(audio) && Buffer.from(await (await fetch(audio)).arrayBuffer()).equals(await readFile(path)),
      "Last enclosure differs",
    );
    if (artwork) {
      const url = run.deliveryUrl + "/" + show + "/" + eid(count) + "/covers/" +
        createHash("sha256").update(artwork).digest("hex") + ".png";
      ensure(xml.includes(url) && xml.includes("<dc:creator>Guest " + count + "</dc:creator>"), "Missing Episode overrides");
      ensure(artwork.equals(Buffer.from(await (await fetch(url)).arrayBuffer())), "Restored cover differs");
    }
    console.log("Verified", count, "GUIDs and final MP3", Buffer.byteLength(xml), "RSS bytes");
  };
  let revision = 0;
  const op = () => ({ operation_id: crypto.randomUUID(), expected_revision: revision, protocol_version: 4 as const });
  const submit = async (input: MutationV4) => {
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
    const batchSize = artwork ? 20 : 25;
    for (const count of artwork ? [50, 51] : [100, 499, 999]) {
      if (first > 1) ensure((await toggle(false)) === "applied", "Could not stop archive");
      for (let i = first; i <= count; i += batchSize) {
        const numbers = Array.from({ length: Math.min(batchSize, count - i + 1) }, (_, j) => i + j);
        const batch = op();
        const start = Date.now();
        const episodes = await Promise.all(numbers.map(async (i) => {
          const item = episode(i);
          if (!artwork) return item;
          const key = [show, eid(i), "_versions", batch.operation_id, "cover.png"].join("/");
          const ref = await putR2Cover(source, bucket, key, artwork, "image/png");
          return {
            ...item,
            toml: item.toml + `\nauthor="Guest ${i}"\nartwork="cover.png"`,
            artwork: {
              logical_name: "cover.png",
              cover: { ...ref, sha256: ref.sha256! },
              facts: { width: 1400, height: 1400, mime: "image/png" as const, alpha: false as const, color: "rgb" as const },
            },
          };
        }));
        await submit({ ...batch, ...(artwork ? { import_only: true as const } : {}), action: "metadata.batch", payload: { episodes } });
        if (artwork) console.log("Registered", numbers.length, "covers in", Date.now() - start, "ms");
        const actions = await Promise.all(numbers.map(upload));
        for (const apply of actions) ensure((await apply()) === "applied", "Registration failed");
        console.log("Staged", numbers.at(-1));
      }
      // Allow the shared purge quota to refill after stopping the first archive.
      if (artwork && first > 1) await delay(39000);
      const started = Date.now();
      const rebuild = artwork ? count > 50 : count > 100;
      if (rebuild) {
        await json(["show","publish",show],4);
        ensure((await fetch(feedUrl)).status === 404, "Unexpected public feed before confirmation");
      }
      const published = await json(["show","publish",show,...(rebuild ? ["--yes"] : [])]);
      ensure(published.data.delivery === "applied", "Archive publication failed");
      revision = published.data.accepted_revision;
      console.log("Published baseline", count, Date.now() - started, "ms");
      await check(count);
      if (artwork) { first = count + 1; continue; }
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
    if (artwork) return;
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
