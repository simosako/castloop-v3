import { expect, test } from "vitest";
import { XMLParser } from "fast-xml-parser";
import { inspectFeedEpisode, inspectTargetFeedEpisode, renderDescription, renderFeed, type FeedInput } from "../src";

const input: FeedInput = {
  show: { schema_version: 1, id: "s-01234567", title: "A & B", description: "Hello <strong>world</strong>", website: "https://example.com", language: "ja", explicit: false, categories: [{ name: "Technology" }] },
  baseUrl: "https://pod.example.com", artworkUrl: "https://pod.example.com/s-01234567/covers/1.jpg", builtAt: 0,
  episodes: [{ metadata: { schema_version: 1, id: "e-01234567", show_id: "s-01234567", title: "First <episode>", description: "Text ]]&gt; end" }, guid: "urn:uuid:stable", publishedAt: 1000, audioBytes: 500, durationMs: 13500 }],
};

test("renders full RSS with escaped text, stable GUID, media facts and CDATA", () => {
  const output = renderFeed(input);
  const parsed = new XMLParser({ ignoreAttributes: false, processEntities: false }).parse(output);
  expect(parsed.rss.channel.title).toBe("A &amp; B");
  expect(parsed.rss.channel.item.guid["#text"]).toBe("urn:uuid:stable");
  expect(parsed.rss.channel.item.enclosure["@_length"]).toBe("500");
  expect(output).toContain("]]&gt; end");
  expect(output).toContain("First &lt;episode&gt;");
});

test("keeps administrator contact private while publishing the show author", () => {
  const output = renderFeed({ ...input, show: { ...input.show, author: "Public Presenter",
    admin: { name: "Private Administrator", email: "private-admin@example.com" } } });
  const channel = new XMLParser({ ignoreAttributes: false }).parse(output).rss.channel;
  expect(channel["itunes:author"]).toBe("Public Presenter");
  expect(output).not.toContain("Private Administrator");
  expect(output).not.toContain("private-admin@example.com");
  expect(channel["itunes:owner"]).toBeUndefined();
});

test("feed inspection matches GUID and enclosure within the same item", () => {
  const audio = "https://pod.example.com/s-01234567/e-01234567/audio.mp3";
  const feed = renderFeed(input);
  expect(inspectFeedEpisode(feed, "urn:uuid:stable", audio)).toBe(true);
  expect(inspectFeedEpisode(feed, "urn:uuid:stable", `${audio}-other`)).toBe(false);
  expect(inspectFeedEpisode(feed, "urn:uuid:missing")).toBe(false);
  expect(inspectFeedEpisode(`<rss><channel><item><description><![CDATA[urn:uuid:stable ${audio}]]></description></item></channel></rss>`, "urn:uuid:stable", audio)).toBe(false);
  expect(() => inspectFeedEpisode("<!DOCTYPE rss><rss/>", "id")).toThrow("Invalid RSS");
  expect(() => inspectFeedEpisode("<rss>", "id")).toThrow("Invalid RSS");
});

test("rejects dangerous or unsupported descriptions and keeps allowed markup", () => {
  expect(renderDescription('<p>Hi <a href="https://example.com">there</a><!-- hidden --></p>')).toBe('<p>Hi <a href="https://example.com">there</a></p>');
  for (const html of ['<script>alert(1)</script>', '<a href="javascript:alert(1)">x</a>', '<p onclick="x">x</p>', '<svg><path></path></svg>', '<html><p>x</p></html>', '<!doctype html>']) {
    expect(() => renderDescription(html)).toThrow();
  }
});

test("refuses incomplete metadata and mismatched episodes", () => {
  expect(() => renderFeed({ ...input, show: { ...input.show, title: " " } })).toThrow();
  expect(() => renderFeed({ ...input, episodes: [{ ...input.episodes[0]!, metadata: { ...input.episodes[0]!.metadata, show_id: "s-76543210" } }] })).toThrow();
});

test("rejects invalid XML characters without rejecting valid supplementary characters", () => {
  expect(() => renderFeed({ ...input, show: { ...input.show, title: "Invalid\u0001" } })).toThrow("Invalid XML character");
  expect(() => renderFeed({ ...input, show: { ...input.show, title: "Invalid\ud800" } })).toThrow("Invalid XML character");
  expect(renderFeed({ ...input, show: { ...input.show, title: "Podcast 🎙️" } })).toContain("Podcast 🎙️");
});

test("orders items newest first and keeps each GUID with its enclosure", () => {
  const first = input.episodes[0]!;
  const newer = { ...first, metadata: { ...first.metadata, id: "e-12345678" }, guid: "urn:uuid:newer", publishedAt: 2000 };
  const output = renderFeed({ ...input, episodes: [first, newer] });
  const items = new XMLParser({ ignoreAttributes: false }).parse(output).rss.channel.item;
  expect(items).toMatchObject([
    { guid: { "#text": newer.guid }, enclosure: { "@_url": expect.stringContaining("/e-12345678/audio.mp3") } },
    { guid: { "#text": first.guid }, enclosure: { "@_url": expect.stringContaining("/e-01234567/audio.mp3") } },
  ]);
});

test("native enclosures preserve imported GUID text and permalink attributes", () => {
  for (const [audioMime, ext] of [["audio/mpeg", "mp3"], ["audio/mp4", "m4a"], ["audio/aac", "aac"]] as const) {
    const output = renderFeed({ ...input, episodes: [{ ...input.episodes[0]!, guid: "00042", isPermaLink: true, audioMime }] });
    expect(output).toContain('<guid isPermaLink="true">00042</guid>');
    expect(output).toContain(`/audio.${ext}" length="500" type="${audioMime}"`);
    expect(inspectFeedEpisode(output, "00042")).toBe(true);
  }
  expect(renderFeed(input)).toContain('<guid isPermaLink="false">urn:uuid:stable</guid>');
});

test("inspectTargetFeedEpisode distinguishes match, missing GUID, enclosure mismatch and invalid RSS", () => {
  const first = input.episodes[0]!;
  const second = { ...first, metadata: { ...first.metadata, id: "e-12345678" }, guid: "  imported&guid  ", audioMime: "audio/mp4" as const, publishedAt: 2000 };
  const feed = renderFeed({ ...input, episodes: [first, second] });
  const expectedSecond = "https://pod.example.com/s-01234567/e-12345678/audio.m4a";
  const expectedFirst = "https://pod.example.com/s-01234567/e-01234567/audio.mp3";

  expect(inspectTargetFeedEpisode(feed, "  imported&guid  ", expectedSecond)).toEqual({ status: "matched", item_count: 2 });
  expect(inspectTargetFeedEpisode(feed, "urn:uuid:stable", expectedFirst)).toEqual({ status: "matched", item_count: 2 });
  expect(inspectTargetFeedEpisode(feed, "urn:uuid:missing", expectedFirst)).toEqual({ status: "episode_not_in_feed", item_count: 2 });
  expect(inspectTargetFeedEpisode(feed, "  imported&guid  ", expectedFirst)).toEqual({
    status: "enclosure_mismatch",
    item_count: 2,
    has_enclosure: true,
    duplicate_guid: false,
  });
  expect(
    inspectTargetFeedEpisode(`<rss><channel><item><guid>g1</guid></item></channel></rss>`, "g1", expectedFirst),
  ).toEqual({
    status: "enclosure_mismatch",
    item_count: 1,
    has_enclosure: false,
    duplicate_guid: false,
  });
  expect(
    inspectTargetFeedEpisode(
      `<rss><channel><item><guid>g1</guid><enclosure url="${expectedFirst}"/></item><item><guid>g1</guid><enclosure url="${expectedSecond}"/></item></channel></rss>`,
      "g1",
      expectedFirst,
    ),
  ).toEqual({
    status: "enclosure_mismatch",
    item_count: 2,
    has_enclosure: true,
    duplicate_guid: true,
  });
  expect(inspectTargetFeedEpisode("<rss><channel/></rss>", "g1", expectedFirst)).toEqual({
    status: "episode_not_in_feed",
    item_count: 0,
  });
  for (const invalid of ["<!DOCTYPE rss><rss><channel/></rss>", "<rss>", "<html><body>nope</body></html>", "<rss/>"]) {
    expect(() => inspectTargetFeedEpisode(invalid, "g1", expectedFirst)).toThrow("Invalid RSS");
  }
});
