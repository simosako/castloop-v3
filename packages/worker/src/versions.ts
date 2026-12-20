import { canonicalToml, episodeSchema, publicationText, publicationValue, sha256Text, showSchema,
  type Episode, type Show } from "@castloop/domain";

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

export function insertEpisodeVersion(sql: SqlStorage, v: Stamp & { metadata: Episode; instantMs: number | null }) {
  const m = v.metadata;
  sql.exec(`INSERT INTO episode_versions (
    episode_id, revision, sha256, accepted_at_ms, publish, title, description, published_at, timezone,
    instant_ms, website, explicit, episode_number, season_number, episode_type, audio_object_key
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    m.id, v.revision, v.sha256, v.acceptedAt, bit(m.publish), m.title ?? null, m.description ?? null,
    publicationText(m.published_at), m.timezone ?? null, v.instantMs, m.website ?? null, bit(m.explicit),
    m.episode_number ?? null, m.season_number ?? null, m.episode_type ?? null, v.asset);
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
  (Version<Episode> & { instantMs: number | null; guid: string }) | null {
  const pointer = selection === "current" ? "current_revision" : "published_revision";
  const row = sql.exec(`SELECT c.show_id, e.guid, v.* FROM episodes e
    JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.${pointer}
    JOIN show_control c ON c.singleton=1 WHERE e.episode_id=?`, episodeId).toArray()[0];
  if (!row) return null;
  const data = fields(row, ["title", "description", "timezone", "website", "episode_number", "season_number", "episode_type"],
    ["publish", "explicit"]);
  if (typeof row.published_at === "string") data.published_at = publicationValue(row.published_at);
  const metadata = episodeSchema.parse({ schema_version: 1, id: episodeId, show_id: row.show_id, ...data });
  return { metadata, revision: Number(row.revision), sha256: String(row.sha256), asset: row.audio_object_key as string | null,
    instantMs: row.instant_ms as number | null, guid: String(row.guid) };
}
