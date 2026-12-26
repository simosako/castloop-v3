import { selectedAsset } from "./assets";
import { MANAGEMENT_PROTOCOL, MAX_REQUEST_BYTES, episodeIdPattern, showIdPattern, snapshotV4Schema, canonicalToml, episodeSchema, publicationText, publicationValue, sha256Text, showSchema,
  type Episode, type Show } from "@castloop/domain";

import { IdentityConflict, SnapshotChanged, SnapshotNotFound } from "./storage";

type Selection = "current" | "published";
type Version<T> = { metadata: T; revision: number; sha256: string; asset: string | null };
type Stamp = { revision: number; acceptedAt: number; asset: string | null; sha256: string };
type Row = Record<string, SqlStorageValue>;

export async function prepareVersion<T extends Show | Episode>(metadata: T, asset: string | null) {
  return { metadata, asset, sha256: await sha256Text(canonicalToml(metadata)) };
}

function bit(value?: boolean) { return value === undefined ? null : Number(value); }

/** Caller inserts the version and changes pointers inside one transaction. */
export function insertShowVersion(sql: SqlStorage, v: Stamp & { metadata: Show }) {
  const m = v.metadata;
  sql.exec(`INSERT INTO show_versions (
    revision, sha256, accepted_at_ms, publish, title, description, website, language, author, artwork,
    explicit, timezone, type, copyright, complete, apple_verification, admin_name, admin_email,
    has_admin, has_categories, cover_object_key
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    v.revision, v.sha256, v.acceptedAt, bit(m.publish), m.title ?? null, m.description ?? null,
    m.website ?? null, m.language ?? null, m.author ?? null, m.artwork ?? null, bit(m.explicit),
    m.timezone ?? null, m.type ?? null, m.copyright ?? null, bit(m.complete), m.apple_verification ?? null,
    m.admin?.name ?? null, m.admin?.email ?? null, Number(!!m.admin), Number(!!m.categories), v.asset);
  m.categories?.forEach((item, index) => sql.exec(
    "INSERT INTO show_categories(revision,position,name,subcategory) VALUES (?,?,?,?)",
    v.revision, index, item.name, item.subcategory ?? null));
}

export function insertEpisodeVersion(sql: SqlStorage, v: Stamp & { metadata: Episode; instantMs: number | null; cover?: string | null }) {
  const m = v.metadata;
  sql.exec(`INSERT INTO episode_versions (
    episode_id, revision, sha256, accepted_at_ms, publish, title, description, published_at, timezone,
    instant_ms, website, explicit, episode_number, season_number, episode_type, audio_object_key, author, artwork, cover_object_key
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    m.id, v.revision, v.sha256, v.acceptedAt, bit(m.publish), m.title ?? null, m.description ?? null,
    publicationText(m.published_at), m.timezone ?? null, v.instantMs, m.website ?? null, bit(m.explicit),
    m.episode_number ?? null, m.season_number ?? null, m.episode_type ?? null, v.asset, m.author ?? null, m.artwork ?? null, v.cover ?? null);
}

// SQL NULL means omitted. Preserve explicit false, zero-length text and empty containers.
function fields(row: Row, names: readonly string[], flags: readonly string[] = []) {
  const values: Record<string, unknown> = {};
  for (const name of names) if (row[name] !== null) values[name] = row[name];
  for (const flag of flags) if (row[flag] !== null) values[flag] = row[flag] === 1;
  return values;
}

export function selectedShow(sql: SqlStorage, selection: Selection): Version<Show> | null {
  const pointer = selection === "current" ? "current_revision" : "published_revision";
  const row = sql.exec(`SELECT c.show_id, v.* FROM show_control c
    JOIN show_versions v ON v.revision=c.${pointer} WHERE c.singleton=1`).toArray()[0];
  if (!row) return null;
  const data = fields(row, ["title", "description", "website", "language", "author", "artwork", "timezone",
    "type", "copyright", "apple_verification"], ["publish", "explicit", "complete"]);
  if (row.has_admin) data.admin = fields({ name: row.admin_name, email: row.admin_email }, ["name", "email"]);
  if (row.has_categories) data.categories = sql.exec(
    "SELECT name,subcategory FROM show_categories WHERE revision=? ORDER BY position", row.revision
  ).toArray().map(item => fields(item, ["name", "subcategory"]));
  const metadata = showSchema.parse({ schema_version: 1, id: row.show_id, ...data });
  return { metadata, revision: Number(row.revision), sha256: String(row.sha256), asset: row.cover_object_key as string | null };
}

export function selectedEpisode(sql: SqlStorage, episodeId: string, selection: Selection):
  (Version<Episode> & { cover: string | null; instantMs: number | null; guid: string; isPermaLink: boolean }) | null {
  const pointer = selection === "current" ? "current_revision" : "published_revision";
  const row = sql.exec(`SELECT c.show_id, e.guid, e.guid_permalink, v.* FROM episodes e
    JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.${pointer}
    JOIN show_control c ON c.singleton=1 WHERE e.episode_id=?`, episodeId).toArray()[0];
  if (!row) return null;
  return episodeFromRow(row);
}

export function episodeFromRow(row: Row) {
  const episodeId = row.episode_id;
  const data = fields(row, ["title", "description", "author", "artwork", "timezone", "website", "episode_number", "season_number", "episode_type"],
    ["publish", "explicit"]);
  if (typeof row.published_at === "string") data.published_at = publicationValue(row.published_at);
  const metadata = episodeSchema.parse({ schema_version: 1, id: episodeId, show_id: row.show_id, ...data });
  return { metadata, revision: Number(row.revision), sha256: String(row.sha256), cover: row.cover_object_key as string | null, asset: row.audio_object_key as string | null,
    instantMs: row.instant_ms as number | null, guid: String(row.guid), isPermaLink: !!row.guid_permalink };
}

type Snapshot = ReturnType<typeof snapshotV4Schema.parse>;
type Entry = Snapshot["entries"][number];

export const episodePageSql = `SELECT c.show_id,e.deleted,e.guid,e.guid_permalink,v.* FROM episodes e
  JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision
  JOIN show_control c ON c.singleton=1 WHERE e.episode_id>? ORDER BY e.episode_id LIMIT 101`;

/** A null position means the Show alone filled the previous page. */
function position(cursor: string, showId: string, revision: number) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw new IdentityConflict("Invalid snapshot cursor");
  let value;
  try { value = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/"))); }
  catch { throw new IdentityConflict("Invalid snapshot cursor"); }
  if (!Array.isArray(value) || value.length !== 4 || value[0] !== 2 || value[1] !== showId ||
    !Number.isSafeInteger(value[2]) || !(value[3] === null || (typeof value[3] === "string" && episodeIdPattern.test(value[3]))))
    throw new IdentityConflict("Invalid snapshot cursor");
  if (revision !== value[2]) throw new SnapshotChanged("Show changed during pull; run pull again");
  return value[3] as string | null;
}

/** Stream the selected rows so a page of large descriptions never loads the entire history. */
export function versionSnapshot(storage: DurableObjectStorage, showId: string, cursor?: string): Snapshot {
  if (!showIdPattern.test(showId)) throw new IdentityConflict("Invalid Show ID");
  return storage.transactionSync(() => {
    const sql = storage.sql;
    const control = sql.exec<{ show_id: string; revision: number; deleted: number }>(
      "SELECT show_id,revision,deleted FROM show_control").toArray()[0];
    if (!control || control.show_id !== showId) throw new SnapshotNotFound("Show not found");
    const revision = control.revision;
    const after = cursor === undefined ? null : position(cursor, showId, revision);
    if (after && !sql.exec("SELECT 1 FROM episodes WHERE episode_id=?", after).toArray().length)
      throw new IdentityConflict("Unknown snapshot position");
    const page: Snapshot = { protocol_version: MANAGEMENT_PROTOCOL, show_id: showId, revision, entries: [], next_cursor: null };
    const encoder = new TextEncoder();
    const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
    const empty = size(page) - size(null);
    let used = 0;
    const media = (key: string | null) => {
      const asset = selectedAsset(sql, showId, key);
      if (!asset) return null;
      const { ref } = asset;
      return asset.kind === "cover" ? { kind: asset.kind, ref, facts: asset.facts, logical_name: asset.logical_name }
        : { kind: asset.kind, ref, facts: asset.facts };
    };
    const append = (entry: Entry, more: boolean) => {
      const next = more ? btoa(JSON.stringify([2, showId, revision, entry.episode_id]))
        .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") : null;
      const extra = size(entry) + (page.entries.length ? 1 : 0);
      if (empty + used + extra + size(next) > MAX_REQUEST_BYTES) {
        if (!page.entries.length) throw new IdentityConflict(`Snapshot entry too large: ${entry.episode_id ?? showId}`);
        return false;
      }
      used += extra;
      page.entries.push(entry);
      page.next_cursor = next;
      return true;
    };
    const rows = sql.exec(episodePageSql, after ?? "")[Symbol.iterator]();
    let row = rows.next();
    if (cursor === undefined) {
      const show = selectedShow(sql, "current")!;
      append(control.deleted ? { deleted: true, episode_id: null } :
        { deleted: false, episode_id: null, sha256: show.sha256, toml: canonicalToml(show.metadata), media: media(show.asset) }, !row.done);
    }
    while (!row.done && page.entries.length < 100) {
      const current = row.value;
      row = rows.next();
      const id = String(current.episode_id);
      if (current.deleted) {
        if (!append({ episode_id: id, deleted: true }, !row.done)) break;
      } else {
        const episode = episodeFromRow(current);
        const artwork = media(episode.cover);
        if (artwork && artwork.kind !== "cover") throw new IdentityConflict("Invalid Episode cover");
        if (!append({ artwork, episode_id: id, deleted: false, sha256: episode.sha256, toml: canonicalToml(episode.metadata),
          guid: episode.guid, is_permalink: episode.isPermaLink, media: media(episode.asset) }, !row.done)) break;
      }
    }
    return page;
  });
}
