import { env } from "cloudflare:workers";
import { expect, test, vi } from "vitest";
import { fixture, id, ep, base, feed, copier } from "./publication-fixture";
test("migration preflights before committing the new origin, preserves audio and receipt", () =>
  fixture(async (f) => {
    await f.create();
    await f.audio();
    await f.artwork();
    await copier.reset();
    const target_base = "https://podcasts.example.test";
    const operation = { ...base(f.revision()), action: "delivery.set", payload: { target_base, confirmed: true } };
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://api.cloudflare.com/")) return Response.json({ success: true, errors: [] });
      if (init?.method === "HEAD") return new Response(null, { headers: { "content-length": "5" } });
      return new Response("a", { status: 206, headers: { "content-range": "bytes 0-0/5", "cf-cache-status": "MISS" } });
    });
    try {
      const delivery = env.DELIVERY_SERVICE as unknown as { history(): Promise<string[][]> };
      const prefix = ["/" + id + "/"];
      const offset = (await delivery.history()).length;
      expect(await f.instance.operation(id, operation)).toMatchObject({ ok: true, data: { delivery: "applied" } });
      expect(await f.instance.publicRoute(id)).toEqual({ state: "redirect", base: target_base });
      expect(await feed()).toContain(target_base + "/" + id + "/" + ep + "/audio.mp3");
      expect(await feed()).toContain("<itunes:new-feed-url>");
      expect(await feed()).toContain(target_base+"/"+id+"/"+ep+"/covers/");
      expect(await copier.history()).toEqual([]);
      expect(await f.instance.operation(id, operation)).toMatchObject({ data: { acceptance: "already_accepted" } });
      expect((await delivery.history()).slice(offset)).toContainEqual(prefix);
      const start = { ...base(f.revision()), show_id: id, action: "start", destination: "https://example.org/new.xml" };
      await f.instance.transfer(id, start);
      await f.instance.transfer(id, { ...start, step: "complete" });
      const finish = { ...base(f.revision()), show_id: id, action: "finish", confirmed: true };
      // An older deployment may have recorded withdrawal after purging only the custom zone.
      for (let attempt = 0; attempt < 2; attempt++) {
        const previous = (await delivery.history()).length;
        expect(await f.instance.transfer(id, finish)).toMatchObject({ data: { withdrawal: "applied" } });
        expect((await delivery.history()).slice(previous)).toEqual([prefix]);
      }
      expect(transport.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      transport.mockRestore();
    }
  }));
