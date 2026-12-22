import { expect, test } from "vitest";
import { fixture, ep, feed, text, showText, copier } from "./publication-fixture";
import { selectedEpisode } from "../src/versions";
test("draft, invalid Show, withdrawal via published versions and stable GUID", () =>
  fixture(async (f) => {
    expect((await f.create()).delivery).toBe("blocked");
    await f.audio();
    const guid = selectedEpisode(f.sql, ep, "current")!.guid;
    expect(await feed()).toContain(guid);
    await f.create("e-00000000");
    await f.audio("e-00000000");
    await copier.reset();
    await f.edit(text().replace("Episode", "Changed"));
    expect(await copier.history()).toEqual([]);
    await f.audio();
    expect(await copier.history()).toHaveLength(1);
    expect(await feed()).toContain(guid);
    const before = await feed();
    expect((await f.editShow(showText.replace("Test", ""))).delivery).toBe("blocked");
    expect(await feed()).toEqual(before);
    await expect(f.edit(text())).rejects.toThrow("Repair");
    await f.edit(text().replace("true", "false"));
    expect(await feed()).not.toContain(guid);
    expect(await feed()).toContain("<title>Test</title>");
    expect(await feed()).toContain("e-00000000");
    expect(selectedEpisode(f.sql, ep, "published")).toBeNull();
  }));
