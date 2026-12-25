import {expect,test} from "bun:test";
import {validateDestination, verifyRoutes} from "../src/redirect";
import {RedirectRule} from "../src/redirect-rule";

const destination="https://example.org/rss";
const aliases=["https://old.example.org/s-01234567/feed.xml","https://worker.example.org/s-01234567/feed.xml"];
test("redirect checks all hops, blocks aliases and requires podcast RSS",async()=>{
  for (const alias of aliases)
    await expect(validateDestination(destination,aliases,async()=>Response.redirect(alias+"?q=1"),async()=>["1.1.1.1"])).rejects.toThrow("back");
  await expect(validateDestination(destination,aliases,async()=>new Response("<html/>"),async()=>["1.1.1.1"])).rejects.toThrow();
  await validateDestination(destination,aliases,async()=>new Response('<rss><channel><title>Demo</title><item><enclosure url="https://example.org/audio"/></item></channel></rss>'),async()=>["1.1.1.1"]);
});

test("lost rule responses reconcile by reference and preserve unrelated zone rules",async()=>{
  const rules = [{id:"other",ref:"unrelated"}];
  const methods:string[]=[];
  const rule = new RedirectRule("s-01234567","old.example.org",destination,"a".repeat(32),"test",async(url,init)=>{
    if (init.method==="GET") return Response.json({success:true,result:{id:"set",rules}});
    methods.push(init.method!);
    if (init.method==="POST" && url.endsWith("/set/rules")) rules.push({...JSON.parse(String(init.body)),id:"ours"});
    else if (init.method==="DELETE" && url.endsWith("/set/rules/ours")) rules.pop();
    else throw Error("Unexpected mutation");
    throw Error("Lost response");
  });
  await rule.reconcile(true);
  await rule.reconcile(true);
  const ours=rules[1]!;
  rules[1]={id:"collision",ref:ours.ref};
  await expect(rule.reconcile(false)).rejects.toThrow("Conflicting");
  rules[1]=ours;
  await rule.reconcile(false);
  await rule.reconcile(false);
  expect(methods).toEqual(["POST","DELETE"]);
  expect(rules).toEqual([{id:"other",ref:"unrelated"}]);
  while (rules.length<10) rules.push({id:"other",ref:"unrelated"});
  await expect(rule.inspect(true)).rejects.toThrow("slot");
  const denied = new RedirectRule("s-01234567","old.example.org",destination,"a".repeat(32),"test",async()=>Response.json({success:false},{status:403}));
  await expect(denied.inspect(true)).rejects.toThrow("403");
});

test("only public probes retry during cache propagation and check exact Location",async()=>{
  let calls=0;
  const observed=await verifyRoutes(aliases,destination,false,async (_url,init)=>{
    expect(init.redirect).toBe("manual");
    return !calls++ ? new Response("stale") : Response.redirect(destination,301);
  },true);
  expect(calls).toBe(3);
  expect(observed).toHaveLength(2);
  await expect(verifyRoutes(aliases,destination,false,async()=>Response.redirect(destination+"?changed",301))).rejects.toThrow("mismatch");
});

test("repair of a completed transfer requires confirmation and a current transfer", async () => {
  const {repairForwardingRule} = await import("../src/redirect");
  const rules: object[] = [];
  let writes = 0;
  const rule = new RedirectRule("s-01234567","old.example.org",destination,"a".repeat(32),"test",async (_,init)=>{
    if (init.method === "POST") {
      writes++;
      rules.push({...JSON.parse(String(init.body)), id:"ours"});
    }
    return Response.json({success:true,result:{id:"set",rules}});
  });
  const current = async () => {};
  await expect(repairForwardingRule(rule,"Repair",{json:true},current)).rejects.toThrow("--yes");
  await expect(repairForwardingRule(rule,"Repair",{yes:true},async () => {throw Error("Changed");})).rejects.toThrow("Changed");
  expect(writes).toBe(0);
  expect(await repairForwardingRule(rule,"Repair",{yes:true},current)).toBe(true);
  expect(await repairForwardingRule(rule,"Repair",{json:true},current)).toBe(false);
  expect(writes).toBe(1);
  rules[0] = {ref:"castloop_s_01234567",id:"other"};
  await expect(repairForwardingRule(rule,"Repair",{yes:true},current)).rejects.toThrow("Conflicting");
  expect(writes).toBe(1);
});

test("custom-domain redirects use the administrator token unless explicitly overridden", async () => {
  const keys = ["CLOUDFLARE_API_TOKEN", "CASTLOOP_REDIRECT_API_TOKEN", "ZONE_PURGE_TOKEN"];
  const saved = keys.map(key => process.env[key]);
  const headers: (string | null)[] = [];
  const rule = () => new RedirectRule("s-01234567","old.example.org",destination,"a".repeat(32),undefined,async (_,init) => {
    headers.push(new Headers(init.headers).get("authorization"));
    return Response.json({success:true,result:{id:"set",rules:[]}});
  });
  try {
    delete process.env.CASTLOOP_REDIRECT_API_TOKEN;
    delete process.env.CLOUDFLARE_API_TOKEN;
    process.env.ZONE_PURGE_TOKEN = "worker";
    expect(rule).toThrow("CLOUDFLARE_API_TOKEN");
    process.env.CLOUDFLARE_API_TOKEN = "admin";
    await rule().inspect();
    process.env.CASTLOOP_REDIRECT_API_TOKEN = "dedicated";
    await rule().inspect();
    process.env.CASTLOOP_REDIRECT_API_TOKEN = "";
    expect(rule).toThrow("CLOUDFLARE_API_TOKEN");
    expect(headers).toEqual(["Bearer admin","Bearer dedicated"]);
  } finally {
    keys.forEach((key,i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
  }
});
