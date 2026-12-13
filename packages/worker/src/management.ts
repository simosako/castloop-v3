import { canonicalJson, episodeCursorSchema, episodePageRequestSchema, episodeSchema, episodeStatusSchema,
  parseToml, previewRequestSchema, selectEpisodes, showSchema, checkEpisodeReadiness, checkShowReadiness,
  type EpisodeSummary } from "@castloop/domain";
import { readMetadataSource } from "./objects";
import { hasDeliveredAudio } from "./publication";
import { assessShowDelivery, assessEpisodeDelivery } from "./candidate";
import { assessShowChange, prepareEpisodeMetadata, checkGuard, releaseDecision, ValidationFailure, type EpisodeRecord } from "./show";
import { readShowControl, RevisionConflict, SnapshotNotFound } from "./storage";

async function hash(value: unknown) {
  const data = new TextEncoder().encode(canonicalJson(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), x => x.toString(16).padStart(2, "0")).join("");
}

function records(sql: SqlStorage) {
  return sql.exec<{ record_json: string }>("SELECT record_json FROM episodes ORDER BY episode_id").toArray()
    .map(row => JSON.parse(row.record_json) as EpisodeRecord).filter(row => !row.deleted);
}

function episodeRecord(sql: SqlStorage, id: string) {
  const row = sql.exec<{ record_json: string }>("SELECT record_json FROM episodes WHERE episode_id = ?", id).toArray()[0];
  if (!row) return;
  const record = JSON.parse(row.record_json) as EpisodeRecord;
  return record.deleted ? undefined : record;
}

function summary(record: EpisodeRecord): EpisodeSummary {
  return { episode_id: record.episode_id, episode_number: record.episode_number, status: record.status,
    title: record.title, published_at_ms: record.time?.instant_ms ?? null, sha256: record.metadata.sha256! };
}

function outcome(sql: SqlStorage, target: string) {
  return sql.exec<{state: string}>("SELECT state FROM publication_outcomes WHERE target=?", target).toArray()[0]?.state ?? null;
}

function decodeCursor(value: string) {
  try {
    if (!/^[A-Za-z0-9_-]{1,4096}$/.test(value)) throw new Error();
    return episodeCursorSchema.parse(JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))));
  } catch { throw new ValidationFailure("Invalid cursor"); }
}

export async function managementRead(storage: DurableObjectStorage, bucket: R2Bucket, showId: string, resource: string, query: string, preview?: unknown) {
  const control = readShowControl(storage, showId);
  if (!control?.metadata || control.deleted) throw new SnapshotNotFound("Show not found");
  const ref = control.metadata;
  const showToml = await readMetadataSource(bucket, ref, { kind: "show_toml", showId, operationId: ref.key.split("/")[2]! });
  if (readShowControl(storage, showId)?.revision !== control.revision) throw new RevisionConflict("Show changed during read");
  const show = showSchema.parse(parseToml(showToml));
  const availableCover = control.cover?.logical_name === show.artwork ? control.cover?.facts : undefined;
  const base = { protocol_version: 1, show_id: showId, revision: control.revision, publish: !!show.publish,
    restore_hold: control.restore_hold, withdrawal: show.publish ? null : outcome(storage.sql, "show-withdrawal") };
  const root = control.current_delivery.base + "/" + showId;
  const feed_url = root + "/feed.xml";
  const observed_at_ms = Date.now();
  const issues = (items: { path: string; message: string }[]) => items.map(item => ({ ...item, severity: "error", code: "publication_invalid" }));
  if (resource === "info") {
    const rows = records(storage.sql);
    const counts = Object.fromEntries(episodeStatusSchema.options.map(key => [key, 0]));
    for (const row of rows) counts[row.status]++;
    const next = selectEpisodes(rows.map(summary), { status: "scheduled", sort: "oldest", limit: 1 }, show.timezone ?? "UTC");
    return { ...base, toml: showToml, sha256: ref.sha256, feed_url, counts, next_reservation: next[0] ?? null,
      issues: issues(checkShowReadiness(show, availableCover)) };
  }
  if (resource === "episodes") {
    const params = new URLSearchParams(query);
    const raw: Record<string, unknown> = Object.create(null);
    for (const [key, value] of params) {
      if (key in raw) throw new ValidationFailure("Duplicate parameter");
      raw[key] = ["episode_number", "limit"].includes(key) && /^[1-9]\d*$/.test(value) ? Number(value) : value;
    }
    const parsed = episodePageRequestSchema.safeParse(raw);
    if (!parsed.success) throw new ValidationFailure("Invalid Episode query");
    const { cursor, limit = 100, ...filters } = parsed.data;
    const prior = cursor ? decodeCursor(cursor) : null;
    const rows = records(storage.sql);
    const query_hash = await hash(filters);
    const delivery_hash = await hash([base, rows.map(row => row.status)]);
    if (prior && (prior.show_id !== showId || prior.query_hash !== query_hash)) throw new ValidationFailure("Cursor does not match query");
    if (prior && (prior.revision !== control.revision || prior.delivery_hash !== delivery_hash))
      throw new RevisionConflict("Selection changed. List again.");
    const selected = selectEpisodes(rows.map(summary), filters, show.timezone ?? "UTC");
    const offset = prior?.offset ?? 0;
    if (prior && (!offset || offset >= selected.length)) throw new ValidationFailure("Invalid cursor position");
    const observed = prior?.observed_at_ms ?? observed_at_ms;
    const end = offset + limit;
    const next_cursor = end >= selected.length ? null : btoa(JSON.stringify({ version: 1, show_id: showId, query_hash,
      delivery_hash, observed_at_ms: observed, revision: control.revision, offset: end })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return { ...base, observed_at_ms: observed, episodes: selected.slice(offset, end), next_cursor };
  }
  const readEpisode = (row: EpisodeRecord) => readMetadataSource(bucket, row.metadata, {
    kind: "episode_toml", showId, episodeId: row.episode_id, operationId: row.metadata.key.split("/")[3]!,
  });
  if (resource === "preview") {
    const input = previewRequestSchema.safeParse(preview);
    if (!input.success) throw new ValidationFailure("Invalid preview");
    const { payload } = input.data;
    const changes = [];
    const fields = (a: string, b: string) => {
      const old = parseToml(a), next = parseToml(b);
      return [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(key => JSON.stringify(old[key]) !== JSON.stringify(next[key]));
    };
    let proposedShow = show;
    if (payload.show) {
      if (payload.show.mode !== "update") throw new RevisionConflict("Show already exists");
      checkGuard(payload.show.original_sha256, ref, "show.toml");
      proposedShow = showSchema.parse(parseToml(payload.show.toml));
      if (proposedShow.id !== showId) throw new ValidationFailure("Show ID mismatch");
    }
    const { stop } = assessShowChange(show, proposedShow, control.cover, payload.episodes.length > 0);
    const active = proposedShow.publish && !(await assessShowDelivery(bucket, control, proposedShow)).issues.length;
    if (payload.show && showToml !== payload.show.toml) {
      changes.push({ episode_id: null, fields: fields(showToml, payload.show.toml),
        consent: stop ? "yes" : "none", feed: stop ? "remove" : active ? "write" : "none",
        audio: stop ? "remove" : active && !show.publish ? "write" : "none" });
    }
    for (const item of payload.episodes) {
      const row = episodeRecord(storage.sql, item.episode_id);
      if (item.mode === "update" && !row || item.mode === "create" && row) throw new RevisionConflict("Episode identity changed");
      if (item.mode === "update") checkGuard(item.original_sha256, row?.metadata, item.episode_id);
      const next = episodeSchema.parse(parseToml(item.toml));
      if (next.id !== item.episode_id || next.show_id !== showId) throw new ValidationFailure("Episode ID mismatch");
      const prepared = prepareEpisodeMetadata(next, row ?? null, proposedShow);
      const at = prepared.time?.instant_ms ?? null;
      const failed = outcome(storage.sql, item.episode_id) === "failed";
      const force = item.mode === "update" && row && releaseDecision(row, at, !!next.publish, item,
        failed, observed_at_ms);
      const old = row ? await readEpisode(row) : "";
      if (item.toml === old) continue;
      const eligible = active && (await assessEpisodeDelivery(bucket, proposedShow, next, prepared, observed_at_ms, failed)).state === "eligible";
      const delivered = storage.sql.exec<{ record_json: string }>("SELECT record_json FROM delivery_refs WHERE target=?", item.episode_id).toArray()[0];
      const live = !!delivered || row?.status === "published" || row?.status === "publishing";
      const copy = eligible && !hasDeliveredAudio(delivered && JSON.parse(delivered.record_json), prepared.audio?.ref);
      changes.push({ episode_id: item.episode_id, fields: fields(old, item.toml), consent: force ? "force" : "none",
        feed: active && (live || eligible) ? "write" : "none",
        audio: !active ? "none" : live && !eligible ? "remove" : copy ? "write" : "none" });
    }
    if (readShowControl(storage, showId)?.revision !== control.revision) throw new RevisionConflict("Show changed during preview");
    return { protocol_version: 1, observed_at_ms, changes };
  }
  const row = episodeRecord(storage.sql, resource.slice("episodes/".length));
  if (!row) throw new SnapshotNotFound("Episode not found");
  const toml = await readEpisode(row);
  if (readShowControl(storage, showId)?.revision !== control.revision) throw new RevisionConflict("Episode changed during read");
  const audio = row.audio ? { ...row.audio.facts, size: row.audio.ref.size } : null;
  return { ...base, ...summary(row), toml, guid: row.guid, audio, feed_url, audio_url: audio ? root + "/" + row.episode_id + "/audio.mp3" : null,
    issues: issues(checkEpisodeReadiness(episodeSchema.parse(parseToml(toml)), show, audio ? { ...audio, durationMs: audio.duration_ms } : undefined)) };
}
