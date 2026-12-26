import { test, expect, vi } from "vitest";
import { env } from "cloudflare:workers";
import { fixture, feed, copier, id, ep, showText, text } from "./publication-fixture";
import { clearPrefix, commitDelivery } from "../src/publication";
import { prepareCandidate } from "../src/candidate";

test("failed alarm needs explicit recovery and keeps another future reservation", () =>
  fixture(async (f) => {
    const due = Date.UTC(2090, 0, 1);
    await f.create(ep, new Date(due).toISOString());
    await f.audio();
    await f.create("e-11111111", new Date(due + 60000).toISOString());
    await f.audio("e-11111111");
    expect(await f.storage.getAlarm()).toEqual(due);
    const clock = vi.spyOn(Date, "now").mockReturnValue(due);
    try {
      await copier.setFailure(ep);
      await f.instance.alarm();
      expect(f.sql.exec("SELECT status FROM episodes WHERE episode_id=?", ep).one().status).toBe("error");
      await copier.reset();
      await f.instance.alarm();
      expect(await copier.history()).toEqual([]);
      expect(await f.recover()).toMatchObject({ data: { delivery: "scheduled" } });
      expect(await feed()).toContain(ep);
      expect(await f.storage.getAlarm()).toBe(due + 60000);
    } finally {
      clock.mockRestore();
    }
  }));
test("failed group, retry, invalid withdrawal and stale delivery guard", () =>
  fixture(async (f) => {
    await f.create();
    await copier.setFailure(ep);
    expect((await f.audio()).delivery).toBe("failed");
    expect(await feed()).not.toContain(ep);
    await copier.reset();
    await f.recover(ep);
    expect(await copier.history()).toEqual(["/" + id + "/" + ep + "/audio.mp3"]);
    const old = prepareCandidate(f.sql, id, Date.now());
    await f.edit(text().replace("Episode", ""));
    expect(() => commitDelivery(f.sql, old, "alarm")).toThrow("Stale");
    expect(await feed()).not.toContain(ep);
  }));
test("stop clears only the Show prefix, re-enable reuses the GUID", () =>
  fixture(async (f) => {
    await f.create();
    await f.audio();
    const original = (await feed())!.match(/<guid[^>]*>([^<]+)/)![1]!;
    await env.DELIVERY_BUCKET.put("s-11111111/feed.xml", "other");
    await f.editShow(showText.replace("true", "false"));
    expect(await feed()).toBeUndefined();
    expect(await f.instance.publicRoute(id)).toMatchObject({ state: "missing" });
    expect(await env.DELIVERY_BUCKET.head("s-11111111/feed.xml")).toBeTruthy();
    await f.editShow(showText);
    expect(await feed()).toContain(original);
  }));
test("prefix pagination rejects foreign paths before deletes", async () => {
  const del = vi.fn();
  const list = vi
    .fn()
    .mockResolvedValueOnce({ objects: [{ key: id + "/x" }], truncated: true, cursor: "more" })
    .mockResolvedValueOnce({ objects: [{ key: "other" }], truncated: false });
  await expect(clearPrefix({ list, delete: del } as unknown as R2Bucket, id)).rejects.toThrow("Unexpected");
  expect(del).not.toHaveBeenCalled();
});

test("unpublish removes a partial first copy even without a published revision", () =>
  fixture(async (f) => {
    await f.create();
    await copier.setFailure(ep);
    expect((await f.audio()).delivery).toBe("failed");
    await copier.reset();
    const key = id + "/" + ep + "/audio.mp3";
    await env.DELIVERY_BUCKET.put(key, "partial");
    await f.edit(text().replace("publish=true", "publish=false"));
    expect(await env.DELIVERY_BUCKET.head(key)).toBeNull();
    expect(await feed()).not.toContain(ep);
  }));

for (const failure of ["feed write", "feed purge", "withdraw after failed purge"] as const)
  test("MP3 to M4A replacement handles " + failure, () => fixture(async f => {
    const instance = f.instance as unknown as {env:Env};
    const bindings = instance.env;
    const bucket = bindings.DELIVERY_BUCKET;
    const prefix = id+"/"+ep+"/audio.";
    const old = prefix+"mp3", replacement = prefix+"m4a";
    // The standard copier records paths only. Materialize copies for deletion assertions.
    const write = bucket.put.bind(bucket);
    const events: string[] = [];
    let failPurge = false;
    instance.env = Object.assign(Object.create(bindings), {
      COPIER: {async copy(items: {path:string; mime:string}[]) {
        for (const item of items) await write(item.path, item.mime);
      }},
      DELIVERY_SERVICE: {async purge(paths:string[]) {
        events.push(...paths);
        if (failPurge && paths.includes("/"+id+"/feed.xml")) throw Error("feed purge failed");
      }},
    });
    try {
      await f.create();
      await f.audio();
      expect(await feed()).toContain(old);
      events.length = 0;
      const put = vi.spyOn(bucket,"put");
      if (failure === "feed write") put.mockRejectedValueOnce(Error("feed write failed"));
      else failPurge = true;
      try {
        expect((await f.audio(ep,"audio/mp4")).delivery).toBe("failed");
        expect(await bucket.head(old)).toBeTruthy();
        expect(await bucket.head(replacement)).toBeTruthy();
        if (failure === "feed write") {
          expect(put.mock.calls[0]?.[0]).toBe(id+"/feed.xml");
        } else {
          expect(events).toEqual(["/"+replacement,"/"+id+"/feed.xml"]);
          expect(await feed()).toContain(replacement);
        }
      } finally { put.mockRestore(); failPurge = false; }
      if (failure === "withdraw after failed purge") {
        await bucket.put(prefix+"aac","leftover");
        await f.edit(text().replace("publish=true","publish=false"));
        expect(await feed()).not.toContain(ep);
        for (const ext of ["mp3","m4a","aac"]) expect(await bucket.head(prefix+ext)).toBeNull();
      } else {
        expect(await f.recover()).toMatchObject({data:{delivery:"applied"}});
        expect(await feed()).toContain(replacement);
        expect(await bucket.head(replacement)).toBeTruthy();
        expect(await bucket.head(old)).toBeNull();
      }
    } finally { instance.env = bindings; }
  }));

test("custom artwork is independent of audio and a same-digest rename does not copy",()=>fixture(async f=>{
  await f.create();
  await f.audio();
  await f.edit(text()+'\nauthor="A & B"');
  await f.artwork();
  const key = id+"/"+ep+"/covers/"+"c".repeat(64)+".png";
  expect(await feed()).toContain(key);
  expect(await feed()).toContain("<dc:creator>A &amp; B</dc:creator>");
  await copier.reset();
  await f.artwork(ep,"renamed.png");
  expect(await copier.history()).toEqual([]);
  await env.DELIVERY_BUCKET.delete(key);
  await f.recover(ep);
  expect(await copier.history()).toContain("/"+key);
  // The test copier records calls. Seed its outputs to verify retirement.
  await env.DELIVERY_BUCKET.put(key,"image");
  await env.DELIVERY_BUCKET.put(id+"/"+ep+"/audio.mp3","audio");
  await f.edit(text());
  expect(await env.DELIVERY_BUCKET.head(key)).toBeNull();
  expect(await feed()).not.toContain("xmlns:dc");
  expect(await env.DELIVERY_BUCKET.head(id+"/"+ep+"/audio.mp3")).toBeTruthy();
}));

test("one missing scheduled image blocks just that release",()=>fixture(async f=>{
  const due=Date.UTC(2090,0,1), bad="e-11111111", inherited="e-22222222";
  for(const eid of [ep,bad,inherited]) {
    await f.create(eid,new Date(due).toISOString());
    await f.audio(eid);
  }
  await f.artwork();
  const missing=await f.artwork(bad);
  await env.MANAGEMENT_BUCKET.delete(missing);
  const instance = f.instance as unknown as { env: Env };
  const bindings = instance.env;
  const send = vi.fn(async () => "accepted" as const);
  instance.env = Object.assign(Object.create(bindings), {
    EMAIL_FROM: "sender@example.org", EMAIL_TO: "admin@example.org", NOTIFIER: { send },
  });
  const clock=vi.spyOn(Date,"now").mockReturnValue(due);
  try {
    await f.instance.alarm();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      showId: id, target: bad, code: "episode_cover_missing", revision: f.revision(),
    }));
    expect(await feed()).toContain(ep+"/covers/");
    expect(await feed()).toContain(inherited);
    expect(await feed()).not.toContain(bad);
    expect(await env.DELIVERY_BUCKET.head(id+"/"+bad+"/audio.mp3")).toBeNull();
    expect(f.sql.exec("SELECT status FROM episodes WHERE episode_id=?",bad).one().status).toBe("error");
    expect(f.sql.exec("SELECT record_json FROM publication_outcomes WHERE target=?",bad).one().record_json).toContain("episode_cover_missing");
    await f.edit(text(bad,new Date(due).toISOString()),bad);
    expect(await feed()).toContain(bad);
  } finally { clock.mockRestore(); instance.env = bindings; }
}));

for (const operation of ["unpublish", "delete", "withdraw replacement", "withdraw with invalid Show", "retry purge"] as const)
  test(operation + " clears uncommitted public copies after a hard interruption", () =>
    fixture(async (f) => {
      await f.create();
      await f.audio();
      const source = await f.artwork();
      const prefix = id + "/" + ep + "/";
      const audio = prefix + "audio.mp3";
      const cover = prefix + "covers/" + "c".repeat(64) + ".png";
      const bucket = env.DELIVERY_BUCKET;
      await bucket.put(audio, "audio");
      await bucket.put(cover, "image");
      // Simulate termination after copying but before committing references or recording failure.
      f.sql.exec("DELETE FROM delivery_refs WHERE target=?", "cover/" + ep);
      if (operation !== "withdraw replacement") {
        f.sql.exec("DELETE FROM delivery_refs WHERE target=?", ep);
        f.sql.exec("UPDATE episodes SET status='publishing',published_revision=NULL");
      } else {
        f.sql.exec("UPDATE episodes SET published_revision=current_revision-1");
      }
      f.sql.exec("UPDATE publication_outcomes SET state='pending',record_json=json_set(record_json,'$.state','pending') WHERE target=?", ep);
      if (operation === "withdraw with invalid Show") {
        expect((await f.editShow(showText.replace("Test", ""))).delivery).toBe("blocked");
      }
      const instance = f.instance as unknown as { env: Env };
      const bindings = instance.env;
      const purged: string[] = [];
      instance.env = Object.assign(Object.create(bindings), {
        DELIVERY_SERVICE: { async purge(paths: string[]) {
          purged.push(...paths);
          if (operation === "retry purge" && purged.length === 1) throw Error("purge unavailable");
        } },
      });
      try {
        const result = operation === "delete"
          ? await f.submit({ action: "episode.delete", payload: { episode_id: ep, confirmed: true } })
          : await f.edit(text().replace("publish=true", "publish=false") + '\nartwork="custom.png"');
        if (operation === "retry purge") {
          expect(result.delivery).toBe("failed");
          expect(await bucket.head(cover)).toBeNull();
          expect(await f.recover(ep)).toMatchObject({ data: { delivery: "applied" } });
          expect(purged.filter(path => path === "/" + prefix)).toHaveLength(2);
        } else {
          expect(result.delivery).toBe("applied");
        }
        for (const key of [audio, cover]) {
          expect(await bucket.head(key)).toBeNull();
          expect(purged).toContain("/" + prefix);
        }
        expect(await feed()).not.toContain(ep);
        expect(await env.MANAGEMENT_BUCKET.head(source)).toBeTruthy();
      } finally {
        instance.env = bindings;
      }
    }));

test("withdrawal after a failed cover replacement removes both the live and uncommitted images", () =>
  fixture(async f => {
    await f.create();
    await f.audio();
    await f.artwork();
    const prefix = id + "/" + ep + "/covers/";
    const old = prefix + "c".repeat(64) + ".png";
    const replacement = prefix + "d".repeat(64) + ".png";
    const instance = f.instance as unknown as { env: Env };
    const bindings = instance.env;
    const bucket = bindings.DELIVERY_BUCKET;
    const write = bucket.put.bind(bucket);
    await write(old, "live");
    expect(await feed()).toContain(old);
    const coverRef = () => f.sql.exec("SELECT object_key FROM delivery_refs WHERE target=?", "cover/" + ep).one().object_key;
    const previous = coverRef();
    instance.env = Object.assign(Object.create(bindings), {
      COPIER: { async copy(items: { path: string }[]) {
        for (const item of items) await write(item.path, "replacement");
      } },
    });
    const put = vi.spyOn(bucket, "put").mockRejectedValueOnce(Error("feed write failed"));
    try {
      await f.artwork(ep, "custom.png", "d".repeat(64));
      expect(put.mock.calls[0]?.[0]).toBe(id + "/feed.xml");
      expect(coverRef()).toBe(previous);
      expect(await bucket.head(old)).toBeTruthy();
      expect(await bucket.head(replacement)).toBeTruthy();
    } finally {
      put.mockRestore();
      instance.env = bindings;
    }
    await f.edit(text().replace("publish=true", "publish=false") + '\nartwork="custom.png"');
    expect(await feed()).not.toContain(ep);
    expect((await bucket.list({ prefix })).objects).toEqual([]);
  }));
