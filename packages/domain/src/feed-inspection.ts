import { XMLParser, XMLValidator } from "fast-xml-parser";
import { importDescription } from "./html";
import { rssPublicationTime } from "./time";

type Element = Record<string, unknown>;
function element(value: unknown): Element {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Element : {};
}
function raw(value: unknown): string {
  const text = typeof value === "string" ? value : element(value)["#text"];
  return typeof text === "string" ? text : "";
}
function text(value: unknown) { return raw(value).trim() || undefined; }
function many(value: unknown): Element[] {
  return (value === undefined ? [] : Array.isArray(value) ? value : [value]).map(element);
}

function readChannel(xml: string) {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw Error("Invalid RSS XML");
  const document = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false,
    processEntities: true, htmlEntities: true }).parse(xml);
  const channel = element(document.rss?.channel);
  return { channel, items: many(channel.item) };
}

export function inspectFeedEpisode(xml: string, guid: string, audioUrl?: string): boolean {
  return readChannel(xml).items.some(item => raw(item.guid) === guid &&
    (audioUrl === undefined || element(item.enclosure)["@_url"] === audioUrl));
}

function flag(value: unknown, field: string, warnings: string[]) {
  if (value === undefined) return;
  switch (text(value)?.toLowerCase()) {
    case "true": case "yes": case "explicit": return true;
    case "false": case "no": case "clean": return false;
    default: warnings.push("Unrecognized " + field);
  }
}
function number(value: unknown, field: string, warnings: string[]) {
  if (value === undefined) return;
  const n = text(value) ?? "";
  if (/^\d+$/.test(n) && Number.isSafeInteger(+n) && +n > 0) return +n;
  warnings.push("Invalid " + field);
}

function common(node: Element, fields: string[], warnings: string[]) {
  const known = new Set([...fields, "#text", "title", "itunes:title", "description", "content:encoded", "itunes:summary", "link", "itunes:explicit"]);
  for (const key of Object.keys(node)) {
    if (!known.has(key) && !key.startsWith("@_")) warnings.push("Skipped RSS field " + key);
  }
  const descriptions = [...new Set([node.description, node["content:encoded"], node["itunes:summary"]].map(text).filter(Boolean))];
  if (descriptions.length > 1) warnings.push("Used the first description, omitted alternate descriptions");
  return { title: text(node.title) ?? text(node["itunes:title"]), website: text(node.link),
    description: importDescription(descriptions[0] ?? "", warnings),
    explicit: flag(node["itunes:explicit"], "itunes:explicit", warnings) };
}

export function readImportFeed(xml: string, timezone: string) {
  const { channel, items } = readChannel(xml);
  if (!items.length) throw Error("RSS contains no items");
  const warnings: string[] = [];
  const categories = many(channel["itunes:category"]).flatMap(category => {
    const name = text(category["@_text"]) ?? "";
    const children = many(category["itunes:category"]);
    return children.length ? children.map(child => ({ name, subcategory: text(child["@_text"]) })) : [{ name, subcategory: undefined }];
  });
  const owner = element(channel["itunes:owner"]);
  const show = {
    ...common(channel, ["item","itunes:category","itunes:owner","itunes:author","itunes:image","image","language","copyright",
      "itunes:complete","itunes:type","itunes:verification","atom:link","lastBuildDate","pubDate","generator"], warnings),
    timezone, publish: false, categories, language: text(channel.language), author: text(channel["itunes:author"]),
    copyright: text(channel.copyright), type: text(channel["itunes:type"]),
    complete: flag(channel["itunes:complete"], "itunes:complete", warnings),
    apple_verification: text(channel["itunes:verification"]),
    admin: { name: text(owner["itunes:name"]), email: text(owner["itunes:email"]) },
  };
  const cover = text(element(channel["itunes:image"])["@_href"]) ?? text(element(channel.image).url);
  const episodes = items.map(item => {
    const warnings: string[] = [], errors: string[] = [];
    const guid = raw(item.guid);
    const attr = text(element(item.guid)["@_isPermaLink"])?.toLowerCase();
    if (Array.isArray(item.guid) || (attr && !["true","false"].includes(attr))) errors.push("Ambiguous GUID or permalink flag");
    if (!guid.trim()) warnings.push("Generated missing GUID. Podcast apps may treat this episode as new.");
    let published_at;
    try { published_at = rssPublicationTime(text(item.pubDate) ?? "", timezone); }
    catch { warnings.push("Missing or invalid pubDate. Supply the original publication time in episode.toml."); }
    const metadata = {
      ...common(item, ["guid","pubDate","enclosure","itunes:duration","itunes:episode","itunes:season","itunes:episodeType"], warnings),
      timezone, published_at, publish: true, episode_type: text(item["itunes:episodeType"]),
      season_number: number(item["itunes:season"], "itunes:season", warnings),
      episode_number: number(item["itunes:episode"], "itunes:episode", warnings),
    };
    return { metadata, warnings, errors, guid: guid.trim() ? guid : undefined, is_permalink: !!guid.trim() && attr !== "false",
      audio: text(element(item.enclosure)["@_url"]) };
  });
  const seen = new Map<string, number>();
  episodes.forEach(({ guid, errors }, i) => {
    if (!guid) return;
    const first = seen.get(guid);
    if (first === undefined) seen.set(guid, i);
    else {
      errors.push("Duplicate GUID with item " + (first + 1));
      episodes[first].errors.push("Duplicate GUID with item " + (i + 1));
    }
  });
  return { show, cover, warnings, episodes };
}
