/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import type { ShowDO } from "../src";
import { capabilitiesV4Schema, checkV4Schema } from "@podaerie/domain";

const origin = "https://example.test/v1/";
const headers = { authorization:"Bearer local-test-token", "PodAerie-Protocol":"4" };
const get = (path:string) => SELF.fetch(origin+path,{headers});
const create = (id:string) => ({protocol_version:4,operation_id:crypto.randomUUID(),expected_revision:0,
  action:"metadata.batch",payload:{show:{mode:"create",toml:'schema_version=1\nid="'+id+'"\npublish=true'},episodes:[]}});
const post = (id:string,data:unknown,h:Record<string,string>=headers) =>
  SELF.fetch(origin+"shows/"+id+"/operations",{headers:h,method:"POST",body:JSON.stringify(data)});

test("authenticate discovery and reject incompatible clients before writes",async()=>{
  const id = "s-01234567";
  expect((await SELF.fetch(origin+"capabilities")).status).toBe(401);
  const auth = {authorization:headers.authorization};
  const capabilitiesResponse = await SELF.fetch(origin+"capabilities",{headers:auth});
  expect(capabilitiesResponse.status).toBe(200);
  expect(capabilitiesResponse.headers.get("cache-control")).toBe("no-store");
  const workerVersion = capabilitiesResponse.headers.get("PodAerie-Worker-Version");
  expect(workerVersion).toBeTruthy();
  expect(workerVersion!.trim()).toBe(workerVersion);
  const capabilitiesBody = await capabilitiesResponse.json();
  expect(capabilitiesBody).toEqual({protocol_version:4});
  expect(capabilitiesV4Schema.safeParse(capabilitiesBody).success).toBe(true);
  for(const h of [auth,{...auth,"PodAerie-Protocol":"1"},{...auth,"PodAerie-Protocol":"2"},{...auth,"PodAerie-Protocol":"3"}]) expect((await post(id,create(id),h)).status).toBe(409);
  expect((await post(id,{...create(id),protocol_version:2})).status).toBe(400);
  expect((await get("shows/"+id+"/snapshot")).status).toBe(404);
  expect(await env.MANAGEMENT_BUCKET.head(id+"/")).toBeNull();
  for(const toml of ["[","extra=1","publish=1",'schema_version=1\nid="s-00000000"']) {
    const op=create(id);
    op.payload.show.toml=toml;
    expect((await post(id,op)).status).toBe(400);
  }
  expect((await post(id,create(id))).status).toBe(200);
  const snapshot=await get("shows/"+id+"/snapshot");
  expect(snapshot.headers.get("cache-control")).toBe("no-store");
  expect(await snapshot.json()).toMatchObject({entries:[{episode_id:null,deleted:false}],revision:1});
  expect((await get("shows/"+id+"/snapshot?cursor=bad!")).status).toBe(400);
  await env.MANAGEMENT_BUCKET.put("s-99999999/stray","orphan");
  expect(await (await get("shows")).json()).toMatchObject({shows:[{show_id:id}],incomplete:false});
  const info = await (await get("shows/"+id+"/info")).json() as {sha256:string};
  const stop = {...create(id),expected_revision:1,payload:{episodes:[],show:{mode:"update",original_sha256:info.sha256,
    toml:create(id).payload.show.toml.replace("true","false")}}};
  expect((await post(id,stop)).status).toBe(409);
  expect((await post(id,{...stop,payload:{...stop.payload,confirm_show_stop:true}})).status).toBe(200);
});

test("check pages cap public probes, report missing copies and reject stale cursors",async()=>{
  const id="s-12345678";
  await post(id,create(id));
  const stub=env.SHOWS.getByName(id);
  await runInDurableObject(stub, (_:ShowDO,state)=>{
    for(let i=0;i<51;i++) state.storage.sql.exec("INSERT INTO delivery_refs VALUES (?,1,NULL,?)",String(i),"/"+id+"/"+i);
  });
  const path="shows/"+id+"/check";
  const first=checkV4Schema.parse(await (await get(path)).json());
  expect(first.probes).toBe(50);
  expect(first.issues.filter(i=>i.code==="public_missing")).toHaveLength(50);
  const next=path+"?cursor="+encodeURIComponent(first.next_cursor!);
  expect(await (await get(next)).json()).toMatchObject({probes:1,next_cursor:null});
  await runInDurableObject(stub, (_:ShowDO,state)=>{state.storage.sql.exec("UPDATE show_control SET revision=2");});
  expect((await get(next)).status).toBe(409);
});
