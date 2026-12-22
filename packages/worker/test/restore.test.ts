import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { Recovery } from "../src/restore";
import { fixture, id, ep, feed, showText, copier } from "./publication-fixture";
import { selectedEpisode } from "../src/versions";
import { rebuildV3Schema } from "@castloop/domain";

const key = id + "/_maintenance/restore.json";
const start = { action: "start" as const, protocol_version: 3 as const, bookmark: "past", confirmed: true as const };
const begin = async (recovery: Recovery) => {
  const { hold_id } = await recovery.control({ action: "current" }, () => {});
  const preview = await recovery.step({ protocol_version: 3, action: "preview", hold_id: hold_id! }, "current");
  const { attempt_id, revision, evaluation_time_ms } = preview;
  const bound = { protocol_version: 3, hold_id, attempt_id, revision, evaluation_time_ms };
  return (action: string, offset?: number) =>
    recovery.step(
      rebuildV3Schema.parse({
        ...bound,
        action,
        ...(offset === undefined ? {} : { offset }),
        ...(action === "reset" ? { confirm_publication: true, confirm_downtime: true } : {}),
      }),
      "current",
    );
};

test("rebuild checks sources and order, restart discards interrupted copy, stale reset and incomplete finalize", () =>
  fixture(async (f) => {
    await f.create();
    await f.audio();
    const old = await feed();
    const session = new Recovery(f.storage, env, id);
    const first = await begin(session);
    expect(await f.instance.check(id)).toMatchObject({
      ok: true,
      data: { issues: expect.arrayContaining([expect.objectContaining({ code: "restore_hold" })]) },
    });
    await expect(first("reset")).rejects.toThrow("verification");
    await expect(first("verify", 1)).rejects.toThrow("offset");
    expect(await feed()).toBe(old);
    await first("verify", 0);
    await first("reset");
    expect(await feed()).toBeUndefined();
    await expect(first("reset")).rejects.toThrow();
    await expect(first("finalize")).rejects.toThrow();
    await expect(first("copy", 1)).rejects.toThrow();
    await copier.setFailure(ep);
    await expect(first("copy", 0)).rejects.toThrow("Copy failed");
    await copier.reset();
    const next = new Recovery(f.storage, env, id);
    const retry = await begin(next);
    expect(next.status().allowed_actions).not.toContain("cancel");
    await expect(first("verify", 0)).rejects.toThrow();
    await retry("verify", 0);
    await retry("reset");
    await retry("copy", 0);
    await expect(retry("copy", 0)).rejects.toThrow();
    await retry("finalize");
    expect(await copier.history()).toHaveLength(2);
    expect(await feed()).toContain(ep);
    expect(await env.MANAGEMENT_BUCKET.head(key)).toBeNull();
    expect(f.sql.exec("SELECT * FROM rebuild").toArray()).toEqual([]);
  }));
test("missing source or unconfigured origin leaves delivery intact", () =>
  fixture(async (f) => {
    await f.create();
    await f.audio();
    const old = await feed();
    const session = new Recovery(f.storage, env, id);
    const step = await begin(session);
    await env.MANAGEMENT_BUCKET.delete(selectedEpisode(f.sql, ep, "current")!.asset!);
    await expect(step("verify", 0)).rejects.toThrow("Source");
    await expect(step("reset")).rejects.toThrow();
    f.sql.exec("UPDATE show_control SET pending_base='https://unknown.example'");
    await expect(begin(session)).rejects.toThrow("Configure");
    expect(await feed()).toEqual(old);
  }));
test("stopped Show requires explicit empty verification and remains offline", () =>
  fixture(async (f) => {
    await f.editShow(showText.replace("true", "false"));
    const step = await begin(new Recovery(f.storage, env, id));
    await expect(step("reset")).rejects.toThrow();
    await step("verify", 0);
    await step("reset");
    await step("finalize");
    expect(await feed()).toBeUndefined();
    expect(await f.storage.getAlarm()).toBeNull();
  }));
for (const rewind of [true, false])
  test("simulated next session rewind=" + rewind, () =>
    fixture(async (f) => {
      const session = new Recovery(f.storage, env, id);
      const restart = vi.fn();
      const storage = f.storage;
      const schedule = vi.spyOn(storage, "onNextSessionRestoreBookmark").mockImplementation(async () => {
        const m = await (await env.MANAGEMENT_BUCKET.get(key))!.json<{ id: string }>();
        expect(f.sql.exec("SELECT hold_id FROM rebuild").one().hold_id).toEqual(m.id);
        return "undo";
      });
      try {
        const pending = await session.control(start, restart);
        expect(pending.outcome).toEqual("restart_pending");
        expect(restart).toHaveBeenCalled();
        if (rewind) f.sql.exec("UPDATE rebuild SET hold_id='old',phase='copying',attempt_id='discard'");
        const next = new Recovery(storage, env, id);
        await next.load();
        expect(next.status().outcome).toEqual(rewind ? "applied" : "unapplied");
        expect(f.sql.exec("SELECT attempt_id FROM rebuild").one().attempt_id).toBeNull();
        if (rewind) {
          await next.control({ protocol_version: 3, action: "undo", confirmed: true, hold_id: pending.hold_id! }, restart);
          expect(schedule).toHaveBeenLastCalledWith("undo");
          const again = new Recovery(storage, env, id);
          await again.load();
          await again.control({ protocol_version: 3, action: "cancel", confirmed: true, hold_id: again.status().hold_id! }, restart);
          expect(again.status().hold_id).toEqual(pending.hold_id);
        } else {
          await next.control({ protocol_version: 3, action: "cancel", confirmed: true, hold_id: pending.hold_id! }, restart);
          expect(next.held).toBe(false);
        }
      } finally {
        schedule.mockRestore();
      }
    }),
  );
test("external marker blocks writes and alarms after rewind even when undo was lost", () =>
  fixture(async (f) => {
    const hold_id = crypto.randomUUID();
    await env.MANAGEMENT_BUCKET.put(key, JSON.stringify({ id: hold_id, show: id, mode: "pitr", started: 1, bookmark: "past" }));
    const next = new Recovery(f.storage, env, id);
    await next.load();
    expect(next.status()).toMatchObject({ outcome: "applied", undo_available: false });
    await expect(next.control({ protocol_version: 3, action: "undo", hold_id, confirmed: true }, () => {})).rejects.toThrow("undo");
    await expect(f.create()).rejects.toThrow("Rebuild");
    await f.instance.alarm();
    expect(next.held).toBe(true);
  }));
test("finalization interruption requires a new reset and keeps the marker", () =>
  fixture(async (f) => {
    const session = new Recovery(f.storage, env, id);
    const step = await begin(session);
    await step("verify", 0);
    await step("reset");
    await step("copy", 0);
    const del = vi.spyOn(env.MANAGEMENT_BUCKET, "delete").mockRejectedValueOnce(Error("marker unavailable"));
    try {
      await expect(step("finalize")).rejects.toThrow("marker");
    } finally {
      del.mockRestore();
    }
    expect(await env.MANAGEMENT_BUCKET.head(key)).toBeTruthy();
    await expect(step("finalize")).rejects.toThrow();
    const retry = await begin(session);
    await retry("verify", 0);
    await retry("reset");
    await retry("copy", 0);
    await retry("finalize");
    expect(await env.MANAGEMENT_BUCKET.head(key)).toBeNull();
  }));
