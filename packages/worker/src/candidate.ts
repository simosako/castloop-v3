import { publicAudioKey, canonicalJson, checkShowReadiness, renderFeed, selectEpisode, type Episode, type Show } from "@castloop/domain";
import { selectedAsset } from "./assets";
import { episodeFromRow, selectedEpisode, selectedShow } from "./versions";
import { IdentityConflict } from "./storage";
import type { CopyItem } from "./copy-contract";

export class RenderLimit extends Error {}
// Estimate peak working bytes, allowing for XML expansion, intermediate strings and output.
export const renderBudget = 64 * 1024 ** 2;
function cost(item: Episode | Show) {
  return 4096 + 24 * new TextEncoder().encode([item.title, item.description, item.website, item.author].join("")).length;
}
export function checkBudget(sql: SqlStorage, show: Show, edits: Episode[] = [], published = false, target?: string) {
  const overrides = new Map(edits.map((m) => [m.id, m]));
  let bytes = cost(show) + edits.reduce((n, m) => n + cost(m), 0);
  const pointer = published
    ? target
      ? "CASE WHEN e.episode_id=? THEN e.current_revision ELSE e.published_revision END"
      : "e.published_revision"
    : "e.current_revision";
  for (const row of sql.exec<{ id: string; size: number }>(
    `SELECT v.episode_id id,
    length(CAST(coalesce(v.title,'') AS BLOB))+length(CAST(coalesce(v.description,'') AS BLOB))+
    length(CAST(coalesce(v.author,'') AS BLOB))+length(CAST(coalesce(v.website,'') AS BLOB)) size FROM episodes e JOIN episode_versions v
    ON v.episode_id=e.episode_id AND v.revision=${pointer} WHERE e.deleted=0`,
    ...(published && target ? [target] : []),
  ))
    if (!overrides.has(row.id)) bytes += 4096 + 24 * row.size;
  if (bytes > renderBudget)
    throw new RenderLimit(`Estimated rendering bytes ${bytes} exceed ${renderBudget}. Shorten descriptions and recover.`);
  return bytes;
}

export function prepareCandidate(
  sql: SqlStorage,
  id: string,
  now: number,
  retry: boolean | string = false,
  rebuild = false,
  render = true,
  proposedShow?: Show,
  missing = new Set<string>(),
) {
  const control = sql
    .exec<{
      revision: number;
      deleted: number;
      delivery_base: string;
      pending_base: string | null;
      migration_operation_id: string | null;
    }>("SELECT revision,deleted,delivery_base,pending_base,migration_operation_id FROM show_control WHERE show_id=?", id)
    .toArray()[0];
  if (!control) throw new IdentityConflict("Show not found");
  const { revision } = control;
  const stored = selectedShow(sql, "current")!;
  const current = proposedShow ? { ...stored, metadata: proposedShow } : stored;
  if (control.deleted || !current.metadata.publish) return { state: "withdraw" as const, revision, id };
  const asset = selectedAsset(sql, id, current.asset);
  const invalid =
    checkShowReadiness(
      current.metadata,
      asset?.kind === "cover" && asset.logical_name === current.metadata.artwork ? asset.facts : undefined,
    ).length > 0;
  const target = typeof retry === "string" ? retry : undefined;
  const prior = selectedShow(sql, "published");
  const historical = invalid || !!(target && prior);
  const version = historical ? prior : current;
  const blocked = { state: "hold" as const, revision, id };
  if (!version || (invalid && rebuild)) return blocked;
  const show = version.metadata;
  const art = selectedAsset(sql, id, version.asset);
  if (art?.kind !== "cover" || !art.ref.sha256 || art.state !== "present") return blocked;
  const base = (!historical && control.pending_base) || control.delivery_base;
  const cover: CopyItem = {
    source: art.ref,
    path: id + "/covers/" + art.ref.sha256 + (art.facts.mime === "image/png" ? ".png" : ".jpg"),
    mime: art.facts.mime,
  };
  const media = [cover];
  const entries: Parameters<typeof renderFeed>[0]["episodes"][number][] = [];
  const decisions: {
    id: string;
    revision: number;
    state: "withdraw" | "scheduled" | "eligible" | "invalid" | "failed";
    media?: CopyItem;
    artwork?: CopyItem;
    coverFailure?: boolean;
    status: string;
    prior: number | null;
    outcome: string | null;
  }[] = [];
  if (
    invalid &&
    !sql
      .exec(
        `SELECT 1 FROM episodes e JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision
    LEFT JOIN publication_outcomes o ON o.target=e.episode_id
    WHERE (e.deleted OR v.publish IS NOT 1) AND (e.published_revision IS NOT NULL OR e.status='error' OR o.state='pending') AND (? IS NULL OR e.episode_id=?) LIMIT 1`,
        target ?? null,
        target ?? null,
      )
      .toArray().length
  )
    return blocked;
  checkBudget(sql, show, [], historical, target);
  for (const row of sql.exec(
    `SELECT e.guid,e.guid_permalink,e.deleted,e.status,e.published_revision,e.current_revision,e.episode_id id,
    o.state outcome,i.publish intent,v.* FROM episodes e JOIN episode_versions i ON i.episode_id=e.episode_id AND i.revision=e.current_revision
    LEFT JOIN publication_outcomes o ON o.target=e.episode_id
    LEFT JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=CASE
    WHEN ? AND e.episode_id IS NOT ? THEN e.published_revision ELSE e.current_revision END
    ORDER BY e.episode_id`,
    Number(historical),
    target ?? null,
  )) {
    const eid = String(row.id);
    const focused = !target || target === eid;
    const withdraw = !!row.deleted || !row.intent;
    const frozen = historical && (!focused || (invalid && !withdraw));
    if ((!frozen && !focused) || (frozen && !row.published_revision)) continue;
    const info = {
      id: eid,
      revision: Number(row.current_revision),
      status: String(row.status),
      prior: row.published_revision as number | null,
      outcome: row.outcome as string | null,
    };
    if (!frozen && withdraw) {
      decisions.push({ ...info, state: "withdraw" });
      continue;
    }
    if (!frozen && invalid) continue;
    const currentVersion = episodeFromRow({ ...row, show_id:id });
    const selected = selectedAsset(sql,id,currentVersion.cover);
    const image = selected?.kind==="cover" && selected.episode_id===eid && selected.state==="present" &&
      selected.logical_name===currentVersion.metadata.artwork && selected.ref.sha256 ? selected : undefined;
    const failedCover = !frozen && !!currentVersion.metadata.artwork &&
      (missing.has(eid) || !image || (!retry && row.outcome==="failed" &&
        sql.exec("SELECT json_extract(record_json,'$.error.code') code FROM publication_outcomes WHERE target=?",eid).one().code==="episode_cover_missing"));
    if (failedCover) {
      decisions.push({...info,state:"failed",coverFailure:true});
      if (rebuild || !info.prior) continue;
    }
    // A failed replacement leaves the last delivered item and both of its paths intact.
    const chosen = failedCover ? selectedEpisode(sql,eid,"published")! : currentVersion;
    const {metadata,instantMs,guid,isPermaLink,asset:key} = chosen;
    const art = failedCover ? selectedAsset(sql,id,chosen.cover) : image;
    const artwork:CopyItem|undefined = art?.kind==="cover" && art.ref.sha256 ? {
      source:art.ref,mime:art.facts.mime,path:id+"/"+eid+"/covers/"+art.ref.sha256+(art.facts.mime==="image/png"?".png":".jpg")
    } : undefined;
    const audio = selectedAsset(sql, id, key);
    if (audio && (audio.kind !== "audio" || audio.episode_id !== eid || audio.state !== "present"))
      throw new IdentityConflict("Audio ownership or state changed");
    const timezone = metadata.timezone!;
    const selection = selectEpisode(
      show,
      {
        metadata,
        deleted: false,
        failed: !frozen && row.outcome === "failed",
        time:
          instantMs === null
            ? null
            : {
                instant_ms: instantMs,
                timezone,
                input_signature: canonicalJson({ timezone, published_at: String(metadata.published_at) }),
              },
        cover: art?.kind==="cover" ? art.facts : undefined,
        audio: audio ? { mime: audio.facts.mime, size: audio.ref.size, durationMs: audio.facts.duration_ms } : undefined,
      },
      now,
      !!retry,
    );
    if (!failedCover && !frozen && selection.state !== "eligible") {
      decisions.push({ ...info, state: selection.state });
      continue;
    }
    if (!audio || instantMs === null) throw new IdentityConflict("Missing delivered audio");
    const item: CopyItem = { source: audio.ref, path: publicAudioKey(id,eid,audio.facts.mime), mime: audio.facts.mime };
    media.push(item);
    if (artwork) media.push(artwork);
    if (!failedCover && !frozen) decisions.push({ ...info, state: "eligible", media: item, artwork });
    entries.push({ artworkUrl:artwork ? base+"/"+artwork.path : undefined, metadata, guid, isPermaLink, audioMime: audio.facts.mime, publishedAt: instantMs, audioBytes: audio.ref.size, durationMs: audio.facts.duration_ms });
  }
  const migration = base !== control.delivery_base || control.migration_operation_id;
  const feed = render
    ? renderFeed({
        show,
        baseUrl: base,
        artworkUrl: base + "/" + cover.path,
        episodes: entries,
        builtAt: now,
        ...(migration ? { newFeedUrl: base + "/" + id + "/feed.xml" } : {}),
      })
    : "";
  return { state: "ready" as const, id, revision, showRevision: version.revision, base, historical, media, decisions, feed, cover };
}
export type Candidate = ReturnType<typeof prepareCandidate>;

import { MAX_PUBLICATION_COPIES } from "./copy-contract";

/** A stopped Show has no public selection. Include the cover in the copy count. */
export function largePublication(sql: SqlStorage, show: Show, now: number) {
  const candidate = prepareCandidate(sql,show.id,now,true,true,false,show);
  if (candidate.state !== "ready" || candidate.media.length <= MAX_PUBLICATION_COPIES) return;
  return {copies:candidate.media.length, episodes:[...new Set(candidate.media.slice(1).map(item=>item.path.split("/")[1]!))]};
}
