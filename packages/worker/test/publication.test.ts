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
