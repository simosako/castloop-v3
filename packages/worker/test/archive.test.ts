import { test, expect, vi } from "vitest";
import { env } from "cloudflare:workers";
import { fixture, feed, copier, id, ep } from "./publication-fixture";
import { prepareCandidate, checkBudget, renderBudget } from "../src/candidate";
import { publish } from "../src/publication";
import { selectedShow } from "../src/versions";
import { diagnostics } from "../src/diagnostics";
import { newGuid } from "@castloop/domain";

test(
  "999 to 1000 uses no archive probes and preserves unchanged SQL outcomes",
  () =>
    fixture(async (f) => {
      await f.create();
      await f.audio();
      await copier.reset();
      const sql = f.sql;
      const guids: string[] = [];
      f.storage.transactionSync(() => {
        for (let i = 1; i < 999; i++) {
          const eid = "e-" + String(i).padStart(8, "0"),
            guid = newGuid();
          guids.push(guid);
          const key = id + "/" + eid + "/_versions/" + crypto.randomUUID() + "/audio.mp3";
          sql.exec(
            `INSERT INTO source_assets(object_key,kind,episode_id,size,etag,sha256,mime,duration_ms,operation_id,stored_at_ms,registered_at_ms,state)
        SELECT ?,kind,?,size,etag,sha256,mime,duration_ms,?,1,1,state FROM source_assets WHERE episode_id=?`,
            key,
            eid,
            key.split("/")[3]!,
            ep,
          );
          sql.exec(
            `INSERT INTO episode_versions(episode_id,revision,sha256,accepted_at_ms,publish,title,description,published_at,timezone,instant_ms,audio_object_key)
        SELECT ?,4,sha256,1,1,title,description,published_at,timezone,instant_ms,? FROM episode_versions WHERE episode_id=? AND revision=4`,
            eid,
            key,
            ep,
          );
          sql.exec("INSERT INTO episodes(episode_id,guid,current_revision,published_revision,deleted,status) VALUES (?,?,4,4,0,'published')", eid, guid);
          sql.exec("INSERT INTO delivery_refs VALUES (?,4,?,?)", eid, key, "/" + id + "/" + eid + "/audio.mp3");
          sql.exec("INSERT INTO publication_outcomes VALUES (?,'applied','{}')", eid);
        }
      });
      const baseline = prepareCandidate(sql, id, Date.now());
      if (baseline.state !== "ready") throw Error();
      expect(baseline.feed?.match(/<item>/g)).toHaveLength(999);
      const last = "e-99999999";
      await f.create(last);
      await f.audio(last);
      const xml = (await feed())!;
      expect(xml.match(/<item>/g)).toHaveLength(1000);
      expect(guids.every((g) => xml.includes(g))).toBe(true);
      expect(await copier.history()).toEqual(["/" + id + "/" + last + "/audio.mp3"]);
      expect(sql.exec("SELECT count(*) n FROM publication_outcomes WHERE record_json='{}'").one().n).toBe(998);
      const head = vi.fn();
      const fake = {
        ...env,
        MANAGEMENT_BUCKET: { head },
        DELIVERY_BUCKET: env.DELIVERY_BUCKET,
        DELIVERY_SERVICE: env.DELIVERY_SERVICE,
        DELIVERY_BASE: env.DELIVERY_BASE,
      } as unknown as Env;
      expect(await publish(f.storage, fake, id, "acceptance")).toBe("applied");
      expect(head).not.toHaveBeenCalled();
      // Exercise one due release at archive size without staging the previous 999 sources.
      const originalInstant = sql
        .exec<{
          instant_ms: number;
        }>("SELECT instant_ms FROM episode_versions WHERE episode_id=? AND revision=(SELECT current_revision FROM episodes WHERE episode_id=?)", last, last)
        .one().instant_ms;
      const due = Date.now() + 60000;
      sql.exec("UPDATE episode_versions SET instant_ms=? WHERE episode_id=?", due, last);
      sql.exec("UPDATE episodes SET status='scheduled',published_revision=NULL WHERE episode_id=?", last);
      sql.exec("DELETE FROM delivery_refs WHERE target=?", last);
      await copier.reset();
      const clock = vi.spyOn(Date, "now").mockReturnValue(due);
      try {
        await f.instance.alarm();
      } finally {
        clock.mockRestore();
      }
      expect(await copier.history()).toEqual(["/" + id + "/" + last + "/audio.mp3"]);
      expect((await feed())!.match(/<item>/g)).toHaveLength(1000);
      sql.exec("UPDATE episode_versions SET instant_ms=? WHERE episode_id=?", originalInstant, last);

      const show = selectedShow(sql, "current")!.metadata;
      sql.exec("UPDATE episode_versions SET description=?", "Show notes & links. ".repeat(100));
      expect(checkBudget(sql, show)).toBeLessThan(renderBudget);
      expect(await publish(f.storage, fake, id, "acceptance")).toBe("applied");
      expect((await feed())!.match(/<item>/g)).toHaveLength(1000);
      sql.exec("UPDATE episode_versions SET publish=0 WHERE episode_id=?", last);
      sql.exec("UPDATE episode_versions SET description=?", "&".repeat(2000));
      const escaped = prepareCandidate(sql, id, Date.now());
      if (escaped.state !== "ready") throw Error("Expected escaped feed");
      expect(escaped.feed.match(/<item>/g)).toHaveLength(999);
      expect(escaped.feed).not.toContain(last);
      const estimate = checkBudget(sql, show);
      sql.exec("UPDATE episode_versions SET description='' WHERE episode_id=?", last);
      expect(estimate - checkBudget(sql, show)).toBe(24 * 2000);
      const before = await feed();
      sql.exec("UPDATE episode_versions SET description=?", "&".repeat(4000));
      expect(await publish(f.storage, fake, id, "acceptance")).toBe("failed");
      expect(await feed()).toBe(before);
      expect(sql.exec("SELECT record_json FROM publication_outcomes WHERE target='feed'").one().record_json).toContain("Shorten");
    }),
  30000,
);

test("publication counts two copies per custom Episode but confirms each ID once",()=>fixture(async f=>{
  await f.create();
  await f.audio();
  await f.artwork();
  const {largePublication}=await import("../src/candidate");
  for(let n=2;n<=51;n++){
    const eid="e-"+String(n).padStart(8,"0");
    for(const kind of ["audio","cover"]) {
      const key=f.sql.exec("SELECT object_key FROM source_assets WHERE episode_id=? AND kind=?",ep,kind).one().object_key as string;
      f.sql.exec(`INSERT INTO source_assets SELECT ?,kind,?,size,etag,sha256,mime,duration_ms,width,height,color,alpha,logical_name,
        operation_id,stored_at_ms,registered_at_ms,state,claim_operation_id FROM source_assets WHERE object_key=?`,key.replace(ep,eid),eid,key);
    }
    f.sql.exec(`INSERT INTO episode_versions SELECT ?,revision,sha256,accepted_at_ms,publish,title,description,published_at,timezone,instant_ms,
      website,explicit,episode_number,season_number,episode_type,author,artwork,replace(cover_object_key,?,?),replace(audio_object_key,?,?)
      FROM episode_versions WHERE episode_id=? AND revision=5`,eid,ep,eid,ep,eid,ep);
    f.sql.exec("INSERT INTO episodes(episode_id,guid,current_revision,status) VALUES(?,?,5,'scheduled')",eid,newGuid());
    if(n===50){
      const c=prepareCandidate(f.sql,id,Date.now());
      expect(c).toMatchObject({state:"ready",media:{length:101}});
      expect(largePublication(f.sql,selectedShow(f.sql,"current")!.metadata,Date.now())).toBeUndefined();
    }
  }
  const plan=largePublication(f.sql,selectedShow(f.sql,"current")!.metadata,Date.now())!;
  expect(plan.copies).toBe(103);
  expect(new Set(plan.episodes).size).toBe(51);
  expect(plan.episodes).toHaveLength(51);

  // The cloned SQL rows deliberately have no matching private R2 objects.
  const missing: string[] = [];
  const paths: string[] = [];
  let cursor: string | undefined;
  let probes = 0;
  do {
    const page = await diagnostics(f.storage, env, id, cursor);
    expect(page.probes).toBeLessThanOrEqual(50);
    probes += page.probes;
    paths.push(...page.delivery_paths);
    missing.push(...page.issues.filter(i => i.code === "source_missing").map(i => i.path));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  expect(probes).toBe(103 + paths.length);
  expect(new Set(paths).size).toBe(paths.length);
  expect(missing).toHaveLength(100);
  expect(new Set(missing).size).toBe(100);
  expect(missing).toContain("episodes.e-00000025.artwork");
  expect(missing).toContain("episodes.e-00000025.audio");
}));
