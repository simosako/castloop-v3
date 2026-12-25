import {env} from "cloudflare:workers";
import {transition} from "../src/redirect";
import {expect,test} from "vitest";
import {fixture,base,id,ep,feed,showText,text} from "./publication-fixture";
import {selectedShow} from "../src/versions";

const destination="https://podcast.example.net/feed?new=1";
test("forwarding freezes writes, cancel restores delivery, finish stops publication until explicit enablement",()=>fixture(async f=>{
  await f.create();
  await f.audio();
  const transfer=(action:string)=>({...base(f.revision()),show_id:id,action});
  const start={...transfer("start"),destination};
  const complete=(body:object)=>f.instance.transfer(id,{...body,step:"complete"});
  const original=await feed();
  const started=await f.instance.transfer(id,start);
  expect(started).toMatchObject({ok:true,data:{pending:"start"}});
  expect(await f.instance.transfer(id,start)).toEqual(started);
  expect(await f.instance.publicRoute(id)).toMatchObject({state:"serve",feed:destination});
  await expect(f.editShow(showText)).rejects.toThrow("frozen");
  expect(await f.recover()).toMatchObject({ok:false});
  expect(await f.instance.maintenance(id,"recover",{action:"current"})).toMatchObject({ok:false});
  expect(await f.instance.check(id)).toMatchObject({ok:true});
  await f.instance.alarm();
  expect(await feed()).toBe(original);
  expect(await complete(start)).toMatchObject({data:{state:"forwarding",pending:null}});
  const cancel=transfer("cancel");
  expect(await f.instance.transfer(id,cancel)).toMatchObject({data:{pending:"cancel"}});
  expect(await f.instance.publicRoute(id)).not.toHaveProperty("feed");
  await expect(f.audio()).rejects.toThrow("frozen");
  await complete(cancel);
  await f.editShow(showText.replace("Test","Changed"));
  const next={...transfer("start"),destination};
  await f.instance.transfer(id,next);
  await complete(next);
  const finish={...transfer("finish"),confirmed:true};
  expect(await f.instance.transfer(id,finish)).toMatchObject({data:{state:"finishing",withdrawal:"applied"}});
  expect(await f.instance.publicRoute(id)).toMatchObject({state:"missing",feed:destination});
  expect(await f.instance.transfer(id,transfer("cancel"))).toMatchObject({ok:false});
  expect(await complete(finish)).toMatchObject({ok:false});
  await f.instance.transfer(id,{...finish,step:"release"});
  expect(await f.instance.publicRoute(id)).toEqual({state:"missing",base:null});
  expect(await complete(finish)).toMatchObject({data:{state:"stopped"}});
  expect(await complete(finish)).toMatchObject({data:{state:"stopped"}});
  expect(selectedShow(f.sql,"current")!.metadata.publish).toBe(false);
  await f.audio(ep);
  expect(await feed()).toBeUndefined();
  await f.editShow(showText);
  expect(await feed()).toContain(ep);
}));

test("scheduled publication, pending domain changes and stale revisions prevent a transfer",()=>fixture(async f=>{
  const start=()=>({...base(f.revision()),show_id:id,action:"start",destination});
  const stale = start();
  await f.create(ep,"2090-01-01T00:00:00Z");
  await f.audio();
  expect(await f.instance.transfer(id,start())).toMatchObject({ok:false});
  await f.edit(text().replace("publish=true","publish=false"));
  expect(await f.instance.transfer(id,stale)).toMatchObject({ok:false});
  f.sql.exec("UPDATE show_control SET pending_base='https://podcasts.example.test'");
  expect(await f.instance.transfer(id,start())).toMatchObject({ok:false});
  expect(await f.instance.publicRoute(id)).not.toHaveProperty("feed");
}));

test("an import never rebases onto another edit or changes a published Show",()=>fixture(async f=>{

  const show = (toml:string) => ({mode:"update",toml,original_sha256:selectedShow(f.sql,"current")!.sha256});
  const request = (toml:string) => ({...base(f.revision()),action:"metadata.batch",import_only:true,payload:{show:show(toml),episodes:[]}});
  const stopped=showText.replace("publish=true","publish=false");
  expect(await f.instance.operation(id,request(stopped))).toMatchObject({ok:false,status:409});
  await f.editShow(stopped);
  const stale=request(stopped.replace("Test","Overwritten"));
  await f.create();
  expect(await f.instance.operation(id,stale)).toMatchObject({ok:false,status:409});
  expect(selectedShow(f.sql,"current")!.metadata.title).toBe("Test");
}));

test("finish retries a failed withdrawal with the same operation ID and stopped version",()=>fixture(async f=>{
  const start={...base(f.revision()),show_id:id,action:"start",destination};
  await f.instance.transfer(id,start);
  await f.instance.transfer(id,{...start,step:"complete"});
  const finish={...base(f.revision()),show_id:id,action:"finish",confirmed:true};
  await expect(transition(f.storage,env,{...finish,action:"finish",confirmed:true},async()=>"failed")).rejects.toThrow("Withdrawal failed");
  const revision=f.revision();
  expect(await f.instance.publicRoute(id)).toMatchObject({feed:destination});
  expect(await f.instance.transfer(id,finish)).toMatchObject({data:{revision,withdrawal:"applied"}});
  expect(f.revision()).toBe(revision);
  expect(await feed()).toBeUndefined();
}));

test("cancel supersedes a pending start and keeps edits frozen until original routing is verified",()=>fixture(async f=>{
  const original = await feed();
  const start = {...base(f.revision()),show_id:id,action:"start",destination};
  const staleCancel = {...base(f.revision()),show_id:id,action:"cancel"};
  expect(await f.instance.transfer(id,start)).toMatchObject({data:{pending:"start"}});
  expect(await f.instance.transfer(id,staleCancel)).toMatchObject({ok:false});
  expect(await f.instance.transfer(id,{...base(f.revision()),show_id:id,action:"finish",confirmed:true})).toMatchObject({ok:false});
  const cancel = {...base(f.revision()),show_id:id,action:"cancel"};
  const pending = await f.instance.transfer(id,cancel);
  expect(pending).toMatchObject({data:{pending:"cancel",operation_id:cancel.operation_id}});
  expect(await f.instance.transfer(id,cancel)).toEqual(pending);
  expect(await f.instance.transfer(id,{...start,step:"complete"})).toMatchObject({ok:false});
  expect(await f.instance.publicRoute(id)).not.toHaveProperty("feed");
  await expect(f.editShow(showText)).rejects.toThrow("frozen");
  expect(await feed()).toEqual(original);
  expect(await f.instance.transfer(id,{...cancel,step:"complete"})).toMatchObject({data:{state:"normal",pending:null}});
  await f.editShow(showText.replace("Test","Resumed"));
}));

test("drafts are counted but do not block forwarding once delivery is healthy",()=>fixture(async f=>{
  await f.create();
  await f.audio();
  await f.edit(text().replace("publish=true","publish=false"));
  const start=()=>({...base(f.revision()),show_id:id,action:"start",destination});
  const original=await feed();
  expect(original).toBeDefined();
  await f.storage.setAlarm(Date.now()+60000);
  expect(await f.instance.transfer(id,start())).toMatchObject({ok:false,status:409});
  await f.storage.deleteAlarm();
  f.sql.exec("UPDATE publication_outcomes SET state='failed' WHERE target='feed'");
  expect(await f.instance.transfer(id,start())).toMatchObject({ok:false,status:409});
  expect(await f.instance.publicRoute(id)).not.toHaveProperty("feed");
  expect(await feed()).toBe(original);
  f.sql.exec("UPDATE publication_outcomes SET state='applied' WHERE target='feed'");
  expect(await f.instance.transfer(id,start())).toMatchObject({ok:true,data:{pending:"start",drafts:1}});
}));
