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

test("imported GUIDs retain exact text and permalink meaning across edits and republication", () =>
  fixture(async f => {
    const item = { mode: "create", episode_id: ep, toml: text(), guid: "00042&archive" };
    await expect(f.batch([item])).rejects.toThrow("UUIDv4");
    const imported = { ...item, imported: { is_permalink: true } };
    const duplicate = { ...imported, episode_id: "e-00000000", toml: text("e-00000000") };
    const register = (episodes: object[]) => f.submit({action:"metadata.batch",import_only:true,payload:{episodes}});
    await expect(f.batch([imported])).rejects.toThrow("import_only");
    await expect(register([imported])).rejects.toThrow("unpublished");
    await f.editShow(showText.replace("publish=true","publish=false"));
    await expect(register([imported, duplicate])).rejects.toThrow("GUID");
    await register([imported]);
    await expect(register([duplicate])).rejects.toThrow("GUID");
    await f.audio();
    await f.editShow(showText);
    await f.edit(text().replace("Episode", "Edited"));
    await f.recover();
    for (const version of ["current", "published"] as const)
      expect(selectedEpisode(f.sql, ep, version)).toMatchObject({ guid: item.guid, isPermaLink: true });
    expect(await feed()).toContain('<guid isPermaLink="true">00042&amp;archive</guid>');
  }));
