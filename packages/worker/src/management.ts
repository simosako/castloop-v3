import { canonicalJson, episodeCursorSchema, episodePageRequestSchema, episodeSchema, episodeStatusSchema,
  parseToml, previewRequestSchema, resolveListBound, showSchema, checkEpisodeReadiness, checkShowReadiness,
  type EpisodeQuery, type EpisodeSummary } from "@castloop/domain";
import { readMetadataSource } from "./objects";
import { hasDeliveredAudio } from "./publication";
import { assessShowDelivery, assessEpisodeDelivery } from "./candidate";
import { checkEpisodeCreations, checkSerialTransition, assessShowChange, prepareEpisodeMetadata, checkGuard, releaseDecision, ValidationFailure, type EpisodeRecord } from "./show";
import { readShowControl, RevisionConflict, SnapshotNotFound } from "./storage";

async function hash(value: unknown) {
  const data = new TextEncoder().encode(canonicalJson(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), x => x.toString(16).padStart(2, "0")).join("");
}

const visible = "json_extract(record_json, '$.deleted') = 0";

function selectEpisodes(sql: SqlStorage, filters: EpisodeQuery, timezone: string, limit: number, offset = 0) {
  const where: string[] = [visible];
  const params: (string | number)[] = [];
  function filter(condition: string, value: string | number) {
    where.push(condition);
    params.push(value);
  }
  if (filters.episode_id) filter("episode_id = ?", filters.episode_id);
  if (filters.episode_number) filter("json_extract(record_json, '$.episode_number') = ?", filters.episode_number);
  if (filters.status) filter("json_extract(record_json, '$.status') = ?", filters.status);
  if (filters.search) filter("instr(lower(json_extract(record_json, '$.title')), lower(?)) > 0", filters.search);
  const time = "json_extract(record_json, '$.time.instant_ms')";
  if (filters.after) filter(`${time} >= ?`, resolveListBound(filters.after, timezone, "after"));
  if (filters.before) filter(`${time} < ?`, resolveListBound(filters.before, timezone, "before"));
  const direction = filters.sort === "oldest" ? "ASC" : "DESC";
  return sql.exec<EpisodeSummary>(`
    SELECT episode_id, json_extract(record_json, '$.episode_number') AS episode_number,
      json_extract(record_json, '$.status') AS status, json_extract(record_json, '$.title') AS title,
      ${time} AS published_at_ms, json_extract(record_json, '$.metadata.sha256') AS sha256
    FROM episodes WHERE ${where.join(" AND ")}
    ORDER BY published_at_ms ${direction} NULLS LAST, episode_id ASC
    LIMIT ? OFFSET ?`, ...params, limit, offset).toArray();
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
    const counts = Object.fromEntries(episodeStatusSchema.options.map(key => [key, 0]));
    for (const row of storage.sql.exec<{ status: string; total: number }>(`
      SELECT json_extract(record_json, '$.status') AS status, count(*) AS total
      FROM episodes WHERE ${visible} GROUP BY status`)) counts[row.status] = row.total;
    const next = selectEpisodes(storage.sql, { status: "scheduled", sort: "oldest" }, show.timezone ?? "UTC", 1);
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
    const offset = prior?.offset ?? 0;
    const selected = selectEpisodes(storage.sql, filters, show.timezone ?? "UTC", limit + 1, offset);
    if (!prior && selected.length <= limit) return { ...base, observed_at_ms, episodes: selected, next_cursor: null };
    // Capture both reads before awaiting hashes. Alarms can change status without a revision bump.
    const { statuses } = storage.sql.exec<{ statuses: string }>(`
      SELECT json_group_array(status) AS statuses FROM (
        SELECT json_extract(record_json, '$.status') AS status FROM episodes WHERE ${visible} ORDER BY episode_id
      )`).one();
    const query_hash = await hash(filters);
    const delivery_hash = await hash([base, JSON.parse(statuses)]);
    if (prior && (prior.show_id !== showId || prior.query_hash !== query_hash)) throw new ValidationFailure("Cursor does not match query");
    if (prior && (prior.revision !== control.revision || prior.delivery_hash !== delivery_hash))
      throw new RevisionConflict("Selection changed. List again.");
    if (prior && (!offset || !selected.length)) throw new ValidationFailure("Invalid cursor position");
    const observed = prior?.observed_at_ms ?? observed_at_ms;
    const end = offset + limit;
    const next_cursor = selected.length <= limit ? null : btoa(JSON.stringify({ version: 1, show_id: showId, query_hash,
      delivery_hash, observed_at_ms: observed, revision: control.revision, offset: end })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return { ...base, observed_at_ms: observed, episodes: selected.slice(0, limit), next_cursor };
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
    checkEpisodeCreations(storage.sql, payload.episodes);
    const episodeChanges = [];
    for (const item of payload.episodes) {
      const row = item.mode === "update" ? episodeRecord(storage.sql, item.episode_id) : undefined;
      if (item.mode === "update" && !row) throw new RevisionConflict("Episode identity changed");
      if (item.mode === "update") checkGuard(item.original_sha256, row?.metadata, item.episode_id);
      const next = episodeSchema.parse(parseToml(item.toml));
      if (next.id !== item.episode_id || next.show_id !== showId) throw new ValidationFailure("Episode ID mismatch");
      episodeChanges.push({ episode_id: next.id, title: next.title ?? null, publish: !!next.publish, episode_number: next.episode_number ?? null });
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
    checkSerialTransition(storage.sql, show, proposedShow, episodeChanges);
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
