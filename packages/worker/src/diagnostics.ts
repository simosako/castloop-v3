import { MANAGEMENT_PROTOCOL, checkEpisodeReadiness, checkShowReadiness, MAX_MEDIA_PROBES, MAX_REQUEST_BYTES,
  type ReadinessIssue } from "@castloop/domain";
import { selectedAsset } from "./assets";
import { showState } from "./management";
import { mediaDigestMatches } from "./objects";
import { IdentityConflict, SnapshotChanged, SnapshotNotFound, type MutationIssue } from "./storage";
import { selectedEpisode, selectedShow } from "./versions";

// Keyset pagination across independent kinds of diagnostic records. Each row needs at most one HEAD.
const records = `SELECT * FROM (
  SELECT '0' AS id,NULL AS value
  UNION ALL SELECT '1'||e.episode_id||role,NULL FROM episodes e
    JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision
    CROSS JOIN (SELECT '/audio' role UNION ALL SELECT '/cover')
    WHERE e.deleted=0 AND (role='/audio' OR v.cover_object_key IS NOT NULL)
  UNION ALL SELECT '2'||target,public_path FROM delivery_refs
  UNION ALL SELECT '3'||target,record_json FROM publication_outcomes
  UNION ALL SELECT '4'||object_key,claim_operation_id FROM source_assets WHERE state='delete_claimed'
) WHERE id>? ORDER BY id LIMIT 101`;

export async function diagnostics(storage: DurableObjectStorage, env: Env, showId: string, cursor?: string) {
  const sql = storage.sql;
  const control = showState(sql, showId);
  if (!control) throw new SnapshotNotFound("Show not found");
  const { revision } = control;
  let after = "";
  if (cursor !== undefined) {
    try {
      const data = JSON.parse(decodeURIComponent(atob(cursor)));
      if (!Array.isArray(data) || data.length !== 4 || data[0] !== "check" || data[1] !== showId ||
        typeof data[3] !== "string" || !/^[0-4]/.test(data[3])) throw new Error();
      if (data[2] !== revision) throw new SnapshotChanged("Show changed. Restart check.");
      after = data[3];
    } catch (error) {
      if (error instanceof SnapshotChanged) throw error;
      throw new IdentityConflict("Invalid check cursor");
    }
  }
  const show = selectedShow(sql, "current")!;
  const rows = sql.exec<{id:string; value:string}>(records, after).toArray();
  const page = { protocol_version: MANAGEMENT_PROTOCOL, show_id: showId, revision, delivery_base: control.delivery_base,
    previous_delivery_base: control.previous_base, pending_delivery_base: control.pending_base,
    issues: [] as MutationIssue[], delivery_paths: [] as string[], outcomes: [] as unknown[],
    cleanup_claims: [] as {object_key:string;claim_operation_id:string}[], incomplete:false,
    next_cursor:null as string|null, probes:0 };
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  let used = bytes(page);
  for (const [index, row] of rows.entries()) {
    if (index === 100 || page.probes === MAX_MEDIA_PROBES) break;
    const key = row.id.slice(1);
    const issues: MutationIssue[] = [];
    if (row.id==="0" && control.held) issues.push({code:"restore_hold",path:"show",severity:"warning",
      message:"Publication paused. Run castloop restore "+showId+" --status before changing this Show."});
    const invalid = (prefix: string, errors: ReadinessIssue[]) => {
      for (const e of errors) issues.push({code:e.code,path:prefix+e.path,message:e.message,severity:"error"});
    };
    const probe = async (path:string, asset?: NonNullable<ReturnType<typeof selectedAsset>>) => {
      page.probes++;
      try {
        if (asset) {
          const obj = await env.MANAGEMENT_BUCKET.head(asset.ref.key);
          if (!obj || obj.size !== asset.ref.size || obj.httpEtag !== asset.ref.etag || !mediaDigestMatches(asset.kind,asset.ref,obj))
            issues.push({code:"source_missing",path,message:asset.kind==="cover" && asset.episode_id ? "Missing or changed "+asset.logical_name+". Use episode upload-cover or episode update --clear-artwork." : "Management source missing or changed. Upload it again.",severity:"error"});
        } else if (!await env.DELIVERY_BUCKET.head(path.slice(1))) {
          issues.push({code:"public_missing",path,message:"Public copy missing. Check the source before recovery.",severity:"error"});
        }
      } catch {
        page.incomplete = true;
        issues.push({code:"check_incomplete",path,message:"Could not verify object. Retry check.",severity:"error"});
      }
    };
    const paths:string[] = [], outcomes:unknown[] = [], claims:typeof page.cleanup_claims = [];
    if (row.id==="0" && !control.deleted) {
      const cover = selectedAsset(sql,showId,show.asset);
      const matched = cover?.kind==="cover" && cover.logical_name===show.metadata.artwork ? cover : null;
      invalid("show.",checkShowReadiness(show.metadata,matched?.facts));
      if (matched) await probe("show.artwork",matched);
    } else if (row.id[0]==="1" && !control.deleted) {
      const [id,role] = key.split("/");
      const item = selectedEpisode(sql,id!,"current")!;
      const art = selectedAsset(sql,showId,item.cover);
      const prefix = "episodes."+id+".";
      if (role==="cover") {
        if (art) await probe(prefix+"artwork",art);
      } else {
        const audio = selectedAsset(sql,showId,item.asset);
        invalid(prefix,checkEpisodeReadiness(item.metadata,show.metadata,
          audio?.kind==="audio" ? {...audio.facts,size:audio.ref.size,durationMs:audio.facts.duration_ms}:undefined,
          {acceptedTimeMatches:item.instantMs!==null,cover:art?.kind==="cover" && art.episode_id===id &&
            art.logical_name===item.metadata.artwork ? art.facts:undefined}));
        if (audio) await probe(prefix+"audio",audio);
      }
    } else if (row.id[0]==="2") {
      if (!row.value.startsWith("/"+showId+"/")) throw new IdentityConflict("Invalid public path");
      paths.push(row.value);
      await probe(row.value);
    } else if (row.id[0]==="3") outcomes.push(JSON.parse(row.value));
    else if (row.id[0]==="4") claims.push({object_key:key,claim_operation_id:row.value});
    const next = index+1 < rows.length ? btoa(encodeURIComponent(JSON.stringify(["check",showId,revision,row.id]))) : null;
    const extra = [issues,paths,outcomes,claims].reduce((n,a)=>n+(a.length ? bytes(a)-1 : 0),0);
    if (used+extra+bytes(next)-4+(page.probes>=10 ? 1:0)>MAX_REQUEST_BYTES) {
      if (!index) throw new IdentityConflict("Diagnostic too large: "+row.id);
      break;
    }
    used += extra;
    page.issues.push(...issues);
    page.delivery_paths.push(...paths);
    page.outcomes.push(...outcomes);
    page.cleanup_claims.push(...claims);
    page.next_cursor = next;
  }
  if (showState(sql,showId)?.revision !== revision) throw new SnapshotChanged("Show changed. Restart check.");
  return page;
}
