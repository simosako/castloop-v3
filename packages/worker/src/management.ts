import { largePublication } from "./candidate";
import { audioFilename } from "@castloop/domain";
import { checkBudget, RenderLimit } from "./candidate";
import { MANAGEMENT_PROTOCOL, canonicalJson, canonicalToml, episodeCursorSchema, episodePageRequestSchema, episodeStatusSchema,
  previewV4Schema, resolveListBound, checkEpisodeReadiness, checkShowReadiness,
  type EpisodeQuery, type EpisodeSummary } from "@castloop/domain";
import { prepareMutation } from "./acceptance";
import { selectedAsset } from "./assets";
import { selectedEpisode, selectedShow } from "./versions";
import { checkSerialTransition, releaseDecision, retainsFailure, targetOutcome, ValidationFailure } from "./show";
import { RevisionConflict, SnapshotNotFound } from "./storage";

export function showState(sql: SqlStorage, showId: string) {
  return sql.exec<{revision:number; deleted:number; delivery_base:string; previous_base:string|null;
    pending_base:string|null; held:number; sha256:string}>(`SELECT c.revision,c.deleted,c.delivery_base,c.previous_base,c.pending_base,
    EXISTS(SELECT 1 FROM rebuild) AS held,v.sha256 FROM show_control c
    JOIN show_versions v ON v.revision=c.current_revision WHERE c.show_id=?`, showId).toArray()[0];
}

async function hash(value: unknown) {
  const data = new TextEncoder().encode(canonicalJson(value));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), x => x.toString(16).padStart(2, "0")).join("");
}

const visible = "e.deleted=0";

function selectEpisodes(sql: SqlStorage, filters: EpisodeQuery, timezone: string, limit: number, offset = 0) {
  const where: string[] = [visible];
  const params: (string | number)[] = [];
  function filter(condition: string, value: string | number) {
    where.push(condition);
    params.push(value);
  }
  if (filters.episode_id) filter("e.episode_id = ?", filters.episode_id);
  if (filters.episode_number) filter("episode_number = ?", filters.episode_number);
  if (filters.status) filter("status = ?", filters.status);
  if (filters.search) filter("instr(lower(title), lower(?)) > 0", filters.search);
  const time = "instant_ms";
  if (filters.after) filter(`${time} >= ?`, resolveListBound(filters.after, timezone, "after"));
  if (filters.before) filter(`${time} < ?`, resolveListBound(filters.before, timezone, "before"));
  const direction = filters.sort === "oldest" ? "ASC" : "DESC";
  return sql.exec<EpisodeSummary>(`
    SELECT e.episode_id, episode_number, status, title, instant_ms AS published_at_ms, sha256
    FROM episodes e JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision WHERE ${where.join(" AND ")}
    ORDER BY published_at_ms ${direction} NULLS LAST, e.episode_id ASC
    LIMIT ? OFFSET ?`, ...params, limit, offset).toArray();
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

export async function managementRead(storage: DurableObjectStorage, showId: string, resource: string, query: string, preview?: unknown) {
  const sql = storage.sql;
  const control = showState(sql, showId);
  if (!control || control.deleted) throw new SnapshotNotFound("Show not found");
  const ref = selectedShow(sql, "current")!;
  const show = ref.metadata;
  const cover = selectedAsset(sql,showId,ref.asset);
  const availableCover = cover?.kind === "cover" && cover.logical_name === show.artwork ? cover.facts : undefined;
  const base = { protocol_version: MANAGEMENT_PROTOCOL, show_id: showId, revision: control.revision, publish: !!show.publish,
    restore_hold: !!control.held, withdrawal: show.publish ? null : outcome(sql, "show-withdrawal") };
  const root = control.delivery_base + "/" + showId;
  const feed_url = root + "/feed.xml";
  const observed_at_ms = Date.now();
  const issues = (items: {code:string; path: string; message: string }[]) => items.map(item => ({ ...item, severity: "error" }));
  if (resource === "info") {
    const counts = Object.fromEntries(episodeStatusSchema.options.map(key => [key, 0]));
    for (const row of storage.sql.exec<{ status: string; total: number }>(`
      SELECT status AS status, count(*) AS total
      FROM episodes e WHERE ${visible} GROUP BY status`)) counts[row.status] = row.total;
    const next = selectEpisodes(storage.sql, { status: "scheduled", sort: "oldest" }, show.timezone ?? "UTC", 1);
    return { ...base, toml: canonicalToml(show), sha256: ref.sha256, feed_url, counts, next_reservation: next[0] ?? null,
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
        SELECT status AS status FROM episodes e WHERE ${visible} ORDER BY episode_id
      )`).one();
    const query_hash = await hash(filters);
    const delivery_hash = await hash([base, JSON.parse(statuses)]);
    if (prior && (prior.show_id !== showId || prior.query_hash !== query_hash)) throw new ValidationFailure("Cursor does not match query");
    if (prior && (prior.revision !== control.revision || prior.delivery_hash !== delivery_hash))
      throw new RevisionConflict("Selection changed. List again.");
    if (prior && (!offset || !selected.length || selectEpisodes(sql,filters,show.timezone ?? "UTC",1,offset-1)[0]?.episode_id !== prior.last_id)) throw new ValidationFailure("Invalid cursor position");
    const observed = prior?.observed_at_ms ?? observed_at_ms;
    const end = offset + limit;
    const next_cursor = selected.length <= limit ? null : btoa(JSON.stringify({ version: 1, show_id: showId, query_hash,
      delivery_hash, observed_at_ms: observed, revision: control.revision, offset: end, last_id: selected[limit-1]!.episode_id })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return { ...base, observed_at_ms: observed, episodes: selected.slice(0, limit), next_cursor };
  }
  if (resource === "preview") {
    const { payload } = previewV4Schema.parse(preview);
    const plan = await prepareMutation(sql, showId, { protocol_version: MANAGEMENT_PROTOCOL, operation_id: crypto.randomUUID(),
      expected_revision: control.revision, action: "metadata.batch", payload });
    if (showState(sql,showId)?.revision !== control.revision) throw new RevisionConflict("Show changed during preview");
    checkSerialTransition(sql, show, plan.show, plan.items.map(({metadata:m}) => ({
      episode_id:m.id, title:m.title ?? null, publish:!!m.publish, episode_number:m.episode_number ?? null
    })));
    const changes = [];
    const fields = (a: object, b: object) => {
      const old = Object.entries(a), next = Object.entries(b);
      return [...new Set([...old,...next].map(([key])=>key))].filter(key =>
        JSON.stringify(Reflect.get(a,key)) !== JSON.stringify(Reflect.get(b,key)));
    };
    const active = !!plan.show.publish && !plan.issues.some(i => i.path.startsWith("show."));
    if(active) try {checkBudget(sql,plan.show,plan.items.map(i=>i.metadata));}
    catch(error) {
      if(!(error instanceof RenderLimit)) throw error;
      plan.issues.push({path:"feed",code:"size_limit",message:error.message,severity:"error"});
    }
    if (plan.version && plan.version.sha256 !== ref.sha256) changes.push({
      episode_id:null, fields:fields(show,plan.show), consent:plan.stop ? "yes" : "none",
      feed:plan.stop ? "remove" : active ? "write" : "none",
      audio:plan.stop ? "remove" : active && !show.publish ? "write" : "none" });
    for (const [i,item] of plan.items.entries()) {
      const { previous, metadata:m, instantMs } = item;
      if (previous?.sha256 === item.sha256) continue;
      const edit = payload.episodes[i]!;
      const status = selectEpisodes(sql,{episode_id:m.id},"UTC",1)[0]?.status;
      const previousOutcome = targetOutcome(sql, m.id);
      const force = edit.mode==="update" && previous && status && releaseDecision({ status,
        publish:!!previous.metadata.publish, time:previous.instantMs===null ? null : {instant_ms:previous.instantMs}
      },instantMs,!!m.publish,edit,previousOutcome?.state==="failed",observed_at_ms);
      const delivered = sql.exec("SELECT object_key FROM delivery_refs WHERE target=?",m.id).toArray()[0];
      const image = sql.exec("SELECT object_key FROM delivery_refs WHERE target=?","cover/"+m.id).toArray()[0];
      const live = !!delivered || status==="published" || status==="publishing";
      const eligible = active && m.publish && item.ready && instantMs!==null && instantMs<=observed_at_ms && !retainsFailure(m.id, previousOutcome);
      const remove = live && !eligible && (active || !m.publish);
      changes.push({episode_id:m.id,fields:fields(previous?.metadata ?? {},m),consent:force ? "force":"none",
        artwork:image && (remove || !item.cover) ? "remove" : eligible && item.cover && image?.object_key!==item.cover ? "write":"none",
        feed:remove || eligible ? "write":"none",audio:remove ? "remove":eligible && delivered?.object_key!==item.asset ? "write":"none"});
    }
    const rebuild = active && !show.publish && !plan.items.length && !plan.issues.length
      ? largePublication(sql,plan.show,observed_at_ms) : undefined;
    return { protocol_version:MANAGEMENT_PROTOCOL, observed_at_ms, rebuild, changes, validation_issues:plan.issues };
  }
  const id = resource.slice("episodes/".length);
  const row = selectEpisodes(sql,{episode_id:id},"UTC",1)[0];
  if (!row) throw new SnapshotNotFound("Episode not found");
  const record = selectedEpisode(sql,id,"current")!;
  const source = selectedAsset(sql,showId,record.asset);
  const audio = source?.kind==="audio" ? { ...source.facts,size:source.ref.size } : null;
  const art = selectedAsset(sql,showId,record.cover);
  const effective = (key:"author"|"artwork") => ({
    value:record.metadata[key] ?? show[key] ?? null, source:record.metadata[key] === undefined ? "show" : "episode"
  });
  return { author:effective("author"), artwork:effective("artwork"), ...base,...row,toml:canonicalToml(record.metadata),guid:record.guid,audio,feed_url,
    audio_url: audio ? root+"/"+id+"/"+audioFilename(audio.mime) : null,
    issues:issues(checkEpisodeReadiness(record.metadata,show,audio ? {...audio,durationMs:audio.duration_ms}:undefined,
      {cover:art?.kind==="cover"?art.facts:undefined,acceptedTimeMatches:record.instantMs!==null})) };
}
