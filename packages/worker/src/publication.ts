import { configuredHttpsOrigin } from "@castloop/domain";
import { prepareCandidate, RenderLimit, type Candidate } from "./candidate";
import { audioTypes, publicAudioKey } from "@castloop/domain";
import { COPY_GROUP_SIZE, MAX_PUBLICATION_COPIES, type CopyItem } from "./copy-contract";
import { configuredRestoreOrigins, probeCustomDelivery, purgeZonePaths } from "./delivery";
import { SourceIdentityError, verifySourceRef } from "./objects";
import { mediaOwner } from "./source-ownership";
import { IdentityConflict } from "./storage";
import { ValidationFailure } from "./show";

type Trigger = "acceptance" | "alarm" | "recover";
export type Delivery = "failed" | "scheduled" | "pending" | "blocked" | "applied";
type Ready = Extract<Candidate, { state: "ready" }>;

export function purgeFor(sql: SqlStorage, env: Env) {
  const { delivery_base, pending_base } = sql
    .exec<{ delivery_base: string; pending_base: string | null }>("SELECT delivery_base,pending_base FROM show_control")
    .one();
  if (!configuredRestoreOrigins(delivery_base, pending_base, env.DELIVERY_BASE, env.CUSTOM_DELIVERY_BASE))
    throw new IdentityConflict("Configure the selected delivery origins first");
  return async (paths: string[]) => {
    for (const base of new Set([delivery_base, pending_base])) {
      if (!base) continue;
      if (base === configuredHttpsOrigin(env.DELIVERY_BASE)) await env.DELIVERY_SERVICE.purge(paths);
      else
        await purgeZonePaths(
          {
            base,
            configuredBase: env.CUSTOM_DELIVERY_BASE,
            zoneId: env.CUSTOM_ZONE_ID,
            token: (env as Env & { ZONE_PURGE_TOKEN?: string }).ZONE_PURGE_TOKEN ?? "",
          },
          paths,
        );
    }
  };
}

export async function preflightMigration(sql: SqlStorage, env: Env, id: string, base: string) {
  const candidate = prepareCandidate(sql, id, Date.now());
  if (candidate.state !== "ready" || candidate.historical || candidate.decisions.some((d) => ["invalid", "failed"].includes(d.state)))
    throw new ValidationFailure("Repair the Show and Episodes before migration");
  const current = sql.exec("SELECT delivery_base,pending_base FROM show_control").one();
  if (current.delivery_base === base && !current.pending_base) throw new IdentityConflict("Already at destination");
  if (base === configuredHttpsOrigin(env.DELIVERY_BASE)) return;
  if (base !== configuredHttpsOrigin(env.CUSTOM_DELIVERY_BASE)) throw new ValidationFailure("Destination is not configured");
  const audio = sql
    .exec<{ public_path: string }>("SELECT public_path FROM delivery_refs WHERE target LIKE 'e-%' LIMIT 1")
    .toArray()[0];
  if (!audio) throw new ValidationFailure("Migration requires published audio");
  try {
    await probeCustomDelivery(base, env.CUSTOM_DELIVERY_BASE, audio.public_path);
    await purgeZonePaths(
      {
        base,
        configuredBase: env.CUSTOM_DELIVERY_BASE,
        zoneId: env.CUSTOM_ZONE_ID,
        token: (env as Env & { ZONE_PURGE_TOKEN?: string }).ZONE_PURGE_TOKEN ?? "",
      },
      ["/" + id + "/feed.xml"],
    );
  } catch {
    throw new ValidationFailure("Destination or purge preflight failed");
  }
}

export async function clearPrefix(bucket: R2Bucket, id: string) {
  const prefix = id + "/";
  const keys: string[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({ prefix, cursor });
    for (const { key } of page.objects) {
      if (!key.startsWith(prefix)) throw new Error("Unexpected delivery path");
      keys.push(key);
    }
    cursor = page.truncated ? page.cursor : undefined;
    if (page.truncated && (!cursor || seen.has(cursor))) throw new Error("Invalid listing cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  await remove(bucket, keys);
}
async function remove(bucket: R2Bucket, keys: string[]) {
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}
export async function verifyMedia(env: Env, id: string, items: CopyItem[]) {
  for (let i = 0; i < items.length; i += 5)
    await Promise.all(
      items.slice(i, i + 5).map((item) => verifySourceRef(env.MANAGEMENT_BUCKET, item.source, mediaOwner(item.source.key, id))),
    );
}
export async function copyMedia(env: Env, items: CopyItem[]) {
  for (let i = 0; i < items.length; i += COPY_GROUP_SIZE) await env.COPIER.copy(items.slice(i, i + COPY_GROUP_SIZE));
}
export async function writeFeed(env: Env, c: Ready) {
  const key = c.id + "/feed.xml";
  await env.DELIVERY_BUCKET.delete(key);
  await env.DELIVERY_BUCKET.put(key, c.feed, {
    httpMetadata: {
      contentType: "application/rss+xml; charset=utf-8",
      cacheControl: "public, max-age=0, s-maxage=2592000, must-revalidate",
    },
  });
}
export async function schedule(storage: DurableObjectStorage, enabled = true) {
  const next = enabled
    ? storage.sql
        .exec<{ at: number | null }>(
          `SELECT min(v.instant_ms) at FROM episodes e
    JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision
    WHERE e.deleted=0 AND v.publish=1 AND e.status='scheduled'`,
        )
        .one().at
    : null;
  if (next === null) await storage.deleteAlarm();
  else await storage.setAlarm(Math.max(next, Date.now() + 1000));
}
function outcome(
  sql: SqlStorage,
  target: string,
  revision: number,
  trigger: Trigger,
  state: "applied" | "failed" | "blocked",
  message?: string,
  code = "delivery_failed",
) {
  const old = sql.exec<{ record_json: string }>("SELECT record_json FROM publication_outcomes WHERE target=?", target).toArray()[0];
  const prev = old && JSON.parse(old.record_json);
  const identity = prev?.desired_identity ?? String(revision);
  const record = {
    record_version: 1,
    target,
    desired_identity: identity,
    applied_identity: state === "applied" ? identity : (prev?.applied_identity ?? null),
    attempt_revision: revision,
    state,
    trigger,
    // One feed notice covers this attempt, even if hundreds of Episodes were affected.
    notification: message && (!target.startsWith("e-") || code==="episode_cover_missing") ? "unconfigured" : null,
    error: message
      ? {
          code,
          message,
          at: Date.now(),
          operation_id: sql.exec("SELECT json_extract(last_receipt,'$.response.operation_id') id FROM show_control").one().id,
        }
      : null,
  };
  sql.exec("INSERT OR REPLACE INTO publication_outcomes VALUES (?,?,?)", target, state, JSON.stringify(record));
}
function ref(sql: SqlStorage, target: string, revision: number, path: string, key: string | null = null) {
  sql.exec("INSERT OR REPLACE INTO delivery_refs VALUES (?,?,?,?)", target, revision, key, "/" + path);
}
export function commitDelivery(sql: SqlStorage, c: Candidate, trigger: Trigger, reset = false) {
  if (sql.exec("SELECT revision FROM show_control").one().revision !== c.revision) throw new IdentityConflict("Stale delivery");
  if (c.state === "hold") {
    outcome(sql, "feed", c.revision, trigger, "blocked");
    return;
  }
  if (reset || c.state === "withdraw") {
    sql.exec("DELETE FROM delivery_refs");
    sql.exec("UPDATE episodes SET published_revision=NULL WHERE published_revision IS NOT NULL");
  }
  if (c.state === "withdraw") {
    sql.exec("UPDATE show_control SET published_revision=NULL,pending_base=NULL,pending_revision=NULL,pending_migration_id=NULL");
    sql.exec("UPDATE episodes SET status='scheduled' WHERE status IN ('published','publishing')");
    sql.exec("DELETE FROM publication_outcomes");
    outcome(sql, "show-withdrawal", c.revision, trigger, "applied");
    return;
  }
  sql.exec("DELETE FROM publication_outcomes WHERE target='show-withdrawal'");
  for (const d of c.decisions) {
    if (d.coverFailure) {
      sql.exec("UPDATE episodes SET status='error' WHERE episode_id=?",d.id);
      if (d.outcome!=="failed" || trigger==="recover")
        outcome(sql,d.id,c.revision,trigger,"failed","Use episode upload-cover or episode update --clear-artwork.","episode_cover_missing");
      continue;
    }
    const published = d.media ? d.revision : null;
    const status = d.media
      ? "published"
      : d.state === "scheduled"
        ? "scheduled"
        : d.state === "withdraw"
          ? d.status === "draft"
            ? "draft"
            : "unpublished"
          : "error";
    const result = d.state === "invalid" ? "blocked" : "applied";
    if (!reset && d.prior === published && d.status === status && d.outcome === result) continue;
    if (d.artwork) ref(sql,"cover/"+d.id,d.revision,d.artwork.path,d.artwork.source.key);
    else sql.exec("DELETE FROM delivery_refs WHERE target=?","cover/"+d.id);
    if (d.media) ref(sql, d.id, d.revision, d.media.path, d.media.source.key);
    else sql.exec("DELETE FROM delivery_refs WHERE target=?", d.id);
    sql.exec("UPDATE episodes SET published_revision=?,status=? WHERE episode_id=?", published, status, d.id);
    if (d.state !== "failed") outcome(sql, d.id, c.revision, trigger, result);
  }
  ref(sql, "feed", c.showRevision, c.id + "/feed.xml");
  ref(sql, "cover", c.showRevision, c.cover.path, c.cover.source.key);
  outcome(sql, "feed", c.revision, trigger, "applied");
  sql.exec("UPDATE show_control SET published_revision=?", c.showRevision);
  if (!c.historical)
    sql.exec(`UPDATE show_control SET
    previous_base=CASE WHEN delivery_base<>pending_base THEN delivery_base ELSE previous_base END,
    migration_operation_id=CASE WHEN delivery_base<>pending_base THEN pending_migration_id ELSE migration_operation_id END,
    applied_revision=CASE WHEN delivery_base<>pending_base THEN revision ELSE applied_revision END,
    delivery_base=pending_base,pending_base=NULL,pending_revision=NULL,pending_migration_id=NULL WHERE pending_base IS NOT NULL`);
}

export async function publish(
  storage: DurableObjectStorage,
  env: Env,
  id: string,
  trigger: Trigger,
  episode?: string,
  targets?: Set<string>,
): Promise<Delivery> {
  const sql = storage.sql;
  const control = sql
    .exec<{ revision: number; deleted: number; publish: number; pending_base: string | null }>(
      `SELECT c.revision,c.deleted,v.publish,c.pending_base FROM show_control c
    JOIN show_versions v ON v.revision=c.current_revision WHERE show_id=?`,
      id,
    )
    .one();
  const stopped = control.deleted || !control.publish;
  const target = stopped ? "show-withdrawal" : "feed";
  const prior = sql.exec("SELECT state FROM publication_outcomes WHERE target=?", target).toArray()[0];
  if (stopped && !prior && trigger !== "recover") {
    sql.exec("DELETE FROM publication_outcomes WHERE state='pending'");
    return "applied";
  }
  if (stopped && prior?.state === "applied" && trigger !== "recover") {
    sql.exec("DELETE FROM publication_outcomes WHERE state='pending'");
    return "applied";
  }
  if (prior?.state === "failed" && trigger === "acceptance" && !stopped) {
    const pending = sql
      .exec(
        "SELECT 1 FROM episodes e JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision JOIN publication_outcomes o ON o.target=e.episode_id WHERE (e.published_revision IS NOT NULL OR o.state IN ('failed','pending')) AND (e.deleted OR v.publish IS NOT 1)",
      )
      .toArray();
    if (!pending.length) return "failed";
  }
  const bucket = env.DELIVERY_BUCKET;
  const touched = new Set<string>();

  let stage = "selection";
  let enabled = false;
  const revision = control.revision;
  const now = Date.now();
  try {
    const purge = purgeFor(sql, env);
    let c = prepareCandidate(sql, id, now, episode ?? trigger === "recover");
    if (c.state === "withdraw") {
      stage = "withdraw";
      await clearPrefix(bucket, id);
      await purge(["/" + id + "/"]);
    } else if (c.state === "ready") {
      enabled = !c.historical;
      const copies: CopyItem[] = [];
      const removePaths: string[] = [];
      const withdrawn: string[] = [];
      const retired: string[] = [];
      const previous = sql
        .exec<{ object_key: string; public_path: string }>("SELECT object_key,public_path FROM delivery_refs WHERE target='cover'")
        .toArray()[0];
      if (!c.historical && (previous?.object_key !== c.cover.source.key || trigger === "recover")) copies.push(c.cover);
      const refs = new Map(
        sql
          .exec<{ target: string; object_key: string }>("SELECT target,object_key FROM delivery_refs")
          .toArray()
          .map((r) => [r.target, r.object_key]),
      );
      const paths = new Map(sql.exec<{target:string;public_path:string}>(
        "SELECT target,public_path FROM delivery_refs WHERE target LIKE 'cover/%'").toArray().map(r=>[r.target.slice(6),r.public_path.slice(1)]));
      const missing = new Set<string>();
      const images = new Set<string>();
      stage = "verify_artwork";
      for (const d of c.decisions) {
        if (!d.artwork) continue;
        const art = d.artwork;
        const unchanged = paths.get(d.id)===art.path;
        if (unchanged && (trigger!=="recover" || (episode && episode!==d.id))) continue;
        if (unchanged && await bucket.head(art.path)) continue;
        touched.add(d.id);
        try {
          await verifySourceRef(env.MANAGEMENT_BUCKET,art.source,mediaOwner(art.source.key,id));
          images.add(d.id);
        } catch (error) {
          if (!(error instanceof SourceIdentityError)) throw error;
          missing.add(d.id);
        }
      }
      if (missing.size) {
        const revised = prepareCandidate(sql,id,now,episode ?? trigger==="recover",false,true,undefined,missing);
        if (revised.state!=="ready" || revised.revision!==revision) throw Error("Selection changed");
        c = revised;
      }
      for (const d of c.decisions) {
        if (d.coverFailure) continue;
        const old = paths.get(d.id);
        if (d.artwork && images.has(d.id)) copies.push(d.artwork);
        if (d.media && old && old!==d.artwork?.path) retired.push(old);
        if (d.media) {
          if (refs.get(d.id) !== d.media.source.key || episode === d.id || (trigger === "recover" && d.outcome === "failed")) {
            copies.push(d.media);
            if (refs.has(d.id) || d.outcome === "failed" || trigger === "recover")
              retired.push(...audioTypes.map(mime => publicAudioKey(id,d.id,mime)).filter(key => key !== d.media!.path));
            touched.add(d.id);
          }
          if (d.prior !== d.revision || d.status !== "published") touched.add(d.id);
        } else if (d.state === "withdraw") {
          // A copy may have finished before delivery_refs were committed. Pending
          // withdrawals need one sweep, even when the first release never completed.
          if (refs.has(d.id) || old || d.outcome === "pending" || d.outcome === "failed" || d.status === "error") {
            withdrawn.push(id + "/" + d.id);
            touched.add(d.id);
          }
        } else if (refs.has(d.id) || d.outcome === "failed" || d.status === "error" || trigger === "recover") {
          if (old || d.outcome === "failed") {
            const prefix = id + "/" + d.id + "/covers/";
            let cursor: string | undefined;
            do {
              const page: R2Objects = await bucket.list({ prefix, cursor });
              for (const obj of page.objects) if (obj.key.startsWith(prefix)) removePaths.push(obj.key);
              cursor = page.truncated ? page.cursor : undefined;
            } while (cursor);
            if (old && !removePaths.includes(old)) removePaths.push(old);
          }
          removePaths.push(...audioTypes.map(mime => publicAudioKey(id,d.id,mime)));
          if (d.state !== "scheduled" && d.state !== "failed") touched.add(d.id);
        }
      }
      if (copies.length > MAX_PUBLICATION_COPIES)
        throw new RenderLimit(`Need ${copies.length} copies (limit ${MAX_PUBLICATION_COPIES}). Run castloop recover ${id} --rebuild`);
      for (const d of c.decisions)
        if (d.media && d.status !== "published") sql.exec("UPDATE episodes SET status='publishing' WHERE episode_id=?", d.id);
      stage = "verify";
      await verifyMedia(env,id,copies.filter(item=>item.path.split("/").length===3));
      removePaths.push(...copies.map((i) => i.path));
      stage = "remove";
      for (const prefix of withdrawn) await clearPrefix(bucket, prefix);
      await remove(bucket, removePaths);
      stage = "copy";
      await copyMedia(env, copies);
      stage = "media_purge";
      // Purge the entire Episode even on retry after a successful delete and failed purge.
      const mediaPaths = [...removePaths, ...withdrawn.map(prefix => prefix + "/")];
      if (mediaPaths.length) await purge(mediaPaths.length > 25 ? ["/" + id + "/"] : mediaPaths.map((p) => "/" + p));
      stage = "write_feed";
      await writeFeed(env, c);
      stage = "feed_purge";
      // A domain change also reroutes cached media and artwork on the old origin.
      await purge([control.pending_base ? "/" + id + "/" : "/" + id + "/feed.xml"]);
      if (retired.length) {
        stage = "retire_audio";
        await remove(bucket, retired);
        await purge(retired.length > 25 ? ["/" + id + "/"] : retired.map(path => "/" + path));
      }
      if (previous && previous.public_path !== "/" + c.cover.path && previous.public_path.startsWith("/" + id + "/covers/")) {
        await bucket.delete(previous.public_path.slice(1));
        await purge([previous.public_path]);
      }
    }
    stage = "commit";
    storage.transactionSync(() => commitDelivery(sql, c, trigger));
    await schedule(storage, enabled || (c.state === "ready" && !!episode));
    if (c.state === "hold") return "blocked";
    if (c.state === "ready") {
      if (c.decisions.some(d=>d.coverFailure && d.outcome!=="failed")) return "failed";
      const relevant = c.decisions.filter((d) => !targets || targets.has(d.id));
      if (relevant.some((d) => d.state === "failed")) return "failed";
      if (relevant.some((d) => d.state === "invalid")) return "blocked";
      if (relevant.some((d) => d.state === "scheduled") && (targets || trigger === "recover")) return "scheduled";
    }
    return "applied";
  } catch (error) {
    if (sql.exec("SELECT revision FROM show_control").one().revision !== revision) return "pending";
    const message = error instanceof RenderLimit ? error.message : "Delivery did not complete. Check sources and recover.";
    console.error(JSON.stringify({ event: "publication_failed", show_id: id, revision, trigger, target, stage, message }));
    storage.transactionSync(() => {
      outcome(sql, target, revision, trigger, "failed", message);
      for (const eid of touched) {
        sql.exec("UPDATE episodes SET status='error' WHERE episode_id=?", eid);
        outcome(sql, eid, revision, trigger, "failed", message);
      }
    });
    await schedule(storage, enabled && touched.size > 0);
    return "failed";
  }
}
