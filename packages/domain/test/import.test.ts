import { expect, test } from "bun:test";
import { importDescription, readImportFeed, inspectFeedEpisode } from "../src";

test("preserves RSS identifiers, attributes, item order, categories and both duplicate positions", () => {
  const xml = `<rss><channel><title>Show</title><itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>
    <item><guid>00042</guid><itunes:episode>012</itunes:episode><itunes:season>2</itunes:season></item>
    <item><guid isPermaLink="false">00042</guid></item>
    <item><guid>  a&amp;b  </guid><itunes:explicit>clean</itunes:explicit></item>
    <item/><item><guid>12&#51;</guid><foo>ignored</foo></item></channel></rss>`;
  const { show, episodes } = readImportFeed(xml, "UTC");
  expect(show.categories).toEqual([{ name: "Arts", subcategory: "Books" }]);
  expect(episodes).toHaveLength(5);
  expect(episodes[0]).toMatchObject({ guid: "00042", is_permalink: true, metadata: { episode_number: 12, season_number: 2 } });
  expect(episodes[1].is_permalink).toBe(false);
  expect(episodes.slice(0,2).every(e => e.errors.length)).toBeTrue();
  expect(inspectFeedEpisode(xml, "  a&b  ")).toBeTrue();
  expect(episodes[2].metadata.explicit).toBeFalse();
  expect(episodes[3].guid).toBeUndefined();
  expect(episodes[4].guid).toBe("123");
  expect(episodes[4].warnings.join()).toContain("foo");
});

test("rejects malformed XML, ambiguous channels and doctypes", () => {
  for (const xml of ["<rss>", "<!DOCTYPE rss><rss/>", "<rss><channel/><channel/></rss>", "<rss><channel/></rss>"])
    expect(() => readImportFeed(xml, "UTC")).toThrow();
});

test("converts descriptions to the renderer subset with warnings", () => {
  const warnings: string[] = [];
  expect(importDescription('<span>abc</span><script>alert(1)</script><a href="https://example.org" target="_blank">ok</a><a href="javascript:x">text</a>', warnings))
    .toBe('abc<a href="https://example.org">ok</a>text');
  expect(warnings.join()).toContain("a.target");
});
