/// <reference types="@cloudflare/vitest-plugin/types" />
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import {acceptMutation} from "../src/acceptance";
import {versionSnapshot} from "../src/versions";
import type {MetadataV3} from "@castloop/domain";

test("SQL and alarm roll back together after an interrupted transaction", async () => {
  const stub = env.SHOWS.get(env.SHOWS.newUniqueId());
  await runInDurableObject(stub, async (_instance: ShowDO, state) => {
    state.storage.sql.exec("CREATE TABLE probe (value INTEGER NOT NULL)");
    state.storage.sql.exec("INSERT INTO probe VALUES (1)");
    await state.storage.setAlarm(2_000_000_000_000);
    await expect(state.storage.transaction(async () => {
      state.storage.sql.exec("UPDATE probe SET value = 2");
      await state.storage.setAlarm(2_000_000_100_000);
      throw new Error("injected failure");
    })).rejects.toThrow("injected failure");
    expect(state.storage.sql.exec<{ value: number }>("SELECT value FROM probe").one().value).toBe(1);
    expect(await state.storage.getAlarm()).toBe(2_000_000_000_000);
    await state.storage.transaction(async () => {
      state.storage.sql.exec("UPDATE probe SET value = 3");
      await state.storage.setAlarm(2_000_000_200_000);
    });
    expect(state.storage.sql.exec<{ value: number }>("SELECT value FROM probe").one().value).toBe(3);
    expect(await state.storage.getAlarm()).toBe(2_000_000_200_000);
  });
});

test("show storage initializes the versioned tables independently for each show", async () => {
  const first = env.SHOWS.get(env.SHOWS.newUniqueId());
  const second = env.SHOWS.get(env.SHOWS.newUniqueId());
  await runInDurableObject(first, (_instance: ShowDO, state) => {
    expect(state.storage.sql.exec<{ schema_version: number }>("SELECT schema_version FROM schema_meta").one().schema_version).toBe(3);
    state.storage.sql.exec("INSERT INTO source_assets(object_key,size,etag,stored_at_ms,state) VALUES ('key',1,'etag',0,'present')");
    expect(()=>state.storage.sql.exec("UPDATE source_assets SET state='delete_claimed'")).toThrow();
  });
  await runInDurableObject(second, (_instance: ShowDO, state) => {
    expect(state.storage.sql.exec<{ count: number }>("SELECT count(*) AS count FROM source_assets").one().count).toBe(0);
  });
});

test("the selected version and receipt survive duplicate, stale and reused operations",async()=>{
  await runInDurableObject(env.SHOWS.get(env.SHOWS.newUniqueId()), async (_:ShowDO,{storage})=>{
    const id="s-01234567",toml='schema_version=1\nid="s-01234567"';
    const submit=(op:MetadataV3)=>acceptMutation(storage,env.MANAGEMENT_BUCKET,"https://example.test",id,op);
    const op:MetadataV3={protocol_version:3,operation_id:crypto.randomUUID(),action:"metadata.batch",expected_revision:0,
      payload:{show:{mode:"create",toml},episodes:[]}};
    const first=await submit(op);
    expect(await submit(op)).toEqual({...first,acceptance:"already_accepted"});
    await expect(submit({...op,expected_revision:1})).rejects.toThrow("different input");
    await expect(submit({...op,operation_id:crypto.randomUUID(),payload:{episodes:[],show:{
      mode:"update",toml,original_sha256:"a".repeat(64)}}})).rejects.toThrow("changed");
    expect(versionSnapshot(storage,id)).toMatchObject({revision:1,entries:[{sha256:first.targets[0]!.sha256}]});
    expect(storage.sql.exec("SELECT * FROM show_versions").toArray()).toHaveLength(1);
  });
});
