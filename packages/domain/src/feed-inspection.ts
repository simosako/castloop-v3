import { XMLParser, XMLValidator } from "fast-xml-parser";
import { importDescription } from "./html";
import { resolvePublicationTime, rssPublicationTime } from "./time";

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

export type TargetFeedInspection =
  | { status: "matched"; item_count: number }
  | { status: "episode_not_in_feed"; item_count: number }
  | { status: "enclosure_mismatch"; item_count: number; has_enclosure: boolean; duplicate_guid: boolean };

export function inspectTargetFeedEpisode(xml: string, guid: string, expectedAudioUrl: string): TargetFeedInspection {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) throw Error("Invalid RSS XML");
  const document = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
    processEntities: true,
    htmlEntities: true,
  }).parse(xml);
  if (
    !document ||
    typeof document !== "object" ||
    !document.rss ||
    typeof document.rss !== "object" ||
    Array.isArray(document.rss) ||
    document.rss.channel === undefined ||
    Array.isArray(document.rss.channel)
  ) {
    throw Error("Invalid RSS XML");
  }
  const channel = element(document.rss.channel);
  const items = many(channel.item);
  const matchingGuid = items.filter(item => raw(item.guid) === guid);
  if (matchingGuid.length === 0) {
    return { status: "episode_not_in_feed", item_count: items.length };
  }
  if (matchingGuid.length === 1 && element(matchingGuid[0]!.enclosure)["@_url"] === expectedAudioUrl) {
    return { status: "matched", item_count: items.length };
  }
  const has_enclosure = matchingGuid.some(item => {
    const url = element(item.enclosure)["@_url"];
    return typeof url === "string" && url.length > 0;
  });
  return {
    status: "enclosure_mismatch",
    item_count: items.length,
    has_enclosure,
    duplicate_guid: matchingGuid.length > 1,
  };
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

export type FeedNotice = { path:"author"|"description"; code:string; severity:"warning"|"info"; message:string };
function credit(node:Element, channel:boolean, notices:FeedNotice[]) {
  const fields = channel ? ["itunes:author","dc:creator","author"] : ["dc:creator","itunes:author","author"];
  const removed = new Set<string>(), conflicts = new Set<string>();
  let name:string|undefined, selected:string|undefined;
  for (const field of fields) {
    const values = node[field];
    for (const entry of Array.isArray(values) ? values : [values]) {
      let value = text(entry);
      if (!value) continue;
      if (value.includes("@")) {
        removed.add(field);
        value = (/^([^<>@]+?)\s*<[^<>@\s,;]+@[^<>@\s,;]+>$/.exec(value)?.[1] ??
          /^[^()<>@\s,;]+@[^()<>@\s,;]+\s*\(([^()<>@]+)\)$/.exec(value)?.[1])?.trim();
        if (!value) continue;
      }
      if (!name) { name=value; selected=field; }
      else if (value !== name) conflicts.add(field);
    }
  }
  if (removed.size) notices.push({path:"author",code:"author_email_removed",severity:name?"info":"warning",
    message:"Excluded contact information from "+[...removed].join(", ")+". "+(name?"Used "+selected+".":"No usable credit.")});
  if (conflicts.size) notices.push({path:"author",code:"author_conflict",severity:"warning",
    message:"Used "+selected+" and discarded conflicting names from "+[...conflicts].join(", ")+ "."});
  return name;
}

function common(node: Element, fields: string[], warnings: string[], notices:FeedNotice[]) {
  const known = new Set([...fields, "itunes:image", "author", "dc:creator", "itunes:author", "#text", "title", "itunes:title", "description", "content:encoded", "itunes:summary", "link", "itunes:explicit"]);
  for (const key of Object.keys(node)) {
    if (!known.has(key) && !key.startsWith("@_")) warnings.push("Skipped RSS field " + key);
  }
  const descriptions = [...new Set([node.description, node["content:encoded"], node["itunes:summary"]].map(text).filter(Boolean))];
  if (descriptions.length > 1) warnings.push("Used the first description, omitted alternate descriptions");
  return { title: text(node.title) ?? text(node["itunes:title"]), website: text(node.link),
    description: importDescription(descriptions[0] ?? "", warnings,(message,routine)=>notices.push({path:"description",message,code:"html_converted",severity:routine?"info":"warning"})),
    explicit: flag(node["itunes:explicit"], "itunes:explicit", warnings) };
}

export function readImportFeed(xml: string, timezone: string) {
  const { channel, items } = readChannel(xml);
  if (!items.length) throw Error("RSS contains no items");
  const warnings: string[] = [];
  const notices:FeedNotice[] = [];
  const categories = many(channel["itunes:category"]).flatMap(category => {
    const name = text(category["@_text"]) ?? "";
    const children = many(category["itunes:category"]);
    return children.length ? children.map(child => ({ name, subcategory: text(child["@_text"]) })) : [{ name, subcategory: undefined }];
  });
  const owner = element(channel["itunes:owner"]);
  const show = {
    ...common(channel, ["item","itunes:category","itunes:owner","itunes:author","itunes:image","image","language","copyright",
      "itunes:complete","itunes:type","itunes:verification","atom:link","lastBuildDate","pubDate","generator"], warnings,notices),
    timezone, publish: false, categories, language: text(channel.language), author: credit(channel,true,notices),
    copyright: text(channel.copyright), type: text(channel["itunes:type"]),
    complete: flag(channel["itunes:complete"], "itunes:complete", warnings),
    apple_verification: text(channel["itunes:verification"]),
    admin: { name: text(owner["itunes:name"]), email: text(owner["itunes:email"]) },
  };
  const cover = text(element(channel["itunes:image"])["@_href"]) ?? text(element(channel.image).url);
  const episodes = items.map(item => {
    const warnings: string[] = [], errors: string[] = [];
    const notices:FeedNotice[] = [];
    const guid = raw(item.guid);
    const attr = text(element(item.guid)["@_isPermaLink"])?.toLowerCase();
    if (Array.isArray(item.guid) || (attr && !["true","false"].includes(attr))) errors.push("Ambiguous GUID or permalink flag");
    if (!guid.trim()) warnings.push("Generated missing GUID. Podcast apps may treat this episode as new.");
    let published_at;
    try { published_at = rssPublicationTime(text(item.pubDate) ?? "", timezone); }
    catch { warnings.push("Missing or invalid pubDate. Supply the original publication time in episode.toml."); }
    const metadata = {
      ...common(item, ["guid","pubDate","enclosure","itunes:duration","itunes:episode","itunes:season","itunes:episodeType"], warnings,notices),
      author:credit(item,false,notices), timezone, published_at, publish: true, episode_type: text(item["itunes:episodeType"]),
      season_number: number(item["itunes:season"], "itunes:season", warnings),
      episode_number: number(item["itunes:episode"], "itunes:episode", warnings),
    };
    return { metadata, cover:text(element(item["itunes:image"])["@_href"]), notices, warnings, errors, guid: guid.trim() ? guid : undefined, is_permalink: !!guid.trim() && attr !== "false",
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
  return { show, cover, notices, warnings, episodes };
}

export interface VerificationFeedItem {
  position: number;
  title?: string;
  guid?: string;
  is_permalink: boolean;
  pub_date_raw?: string;
  pub_date_ms: number | null;
  enclosure: {
    url?: string;
    length: number | null;
    type?: string;
  };
}

export interface VerificationFeed {
  title?: string;
  items: VerificationFeedItem[];
}

export function readVerificationFeed(xml: string): VerificationFeed {
  const { channel, items } = readChannel(xml);
  const parsedItems: VerificationFeedItem[] = items.map((item, index) => {
    const guidRaw = raw(item.guid).trim();
    const guid = guidRaw || undefined;
    const attr = text(element(item.guid)["@_isPermaLink"])?.toLowerCase();
    const is_permalink = !!guid && attr !== "false";
    const pub_date_raw = text(item.pubDate);
    let pub_date_ms: number | null = null;
    if (pub_date_raw) {
      try {
        pub_date_ms = resolvePublicationTime(rssPublicationTime(pub_date_raw, "UTC"), "UTC");
      } catch {
        const fallback = Date.parse(pub_date_raw);
        if (Number.isFinite(fallback)) pub_date_ms = fallback;
      }
    }
    const enc = element(item.enclosure);
    const lengthRaw = text(enc["@_length"]);
    const length = lengthRaw && /^\d+$/.test(lengthRaw) && Number.isSafeInteger(Number(lengthRaw))
      ? Number(lengthRaw) : null;
    return {
      position: index + 1,
      title: text(item.title) ?? text(item["itunes:title"]),
      guid,
      is_permalink,
      pub_date_raw,
      pub_date_ms,
      enclosure: {
        url: text(enc["@_url"]),
        length,
        type: text(enc["@_type"]),
      },
    };
  });
  return {
    title: text(channel.title) ?? text(channel["itunes:title"]),
    items: parsedItems,
  };
}
