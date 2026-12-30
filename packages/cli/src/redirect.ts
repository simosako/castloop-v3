import type { Command } from "commander";
import { setTimeout as delay } from "node:timers/promises";
import { MANAGEMENT_PROTOCOL, configuredHttpsOrigin, readImportFeed, redirectStatusSchema, showIdPattern } from "@castloop/domain";
import { managementRequest, requireGuards } from "./api";
import { credentialsDirectory, readConfig, readSecrets } from "./config";
import { limits, publicResponse, type Transport, type Resolver } from "./download";
import { UsageError } from "./errors";
import { printFailure } from "./management";
import { confirmAction, CancelledOperation } from "./operations";
import { RedirectRule } from "./redirect-rule";
import { resolveShowId } from "./workspace";

type Status = ReturnType<typeof redirectStatusSchema.parse>;
type Action = "start"|"cancel"|"status"|"finish";

export async function validateDestination(destination:string, aliases:string[], transport?:Transport,resolver?:Resolver) {
  if (!URL.canParse(destination) || new URL(destination).hash) throw new UsageError("Expected an absolute feed URL without a fragment");
  const response = await publicResponse(destination,transport,resolver,url=>{
    if (aliases.some(feed=>{
      const alias = new URL(feed);
      return alias.host.replace(/\.$/,"")===url.host.replace(/\.$/,"") &&
        decodeURIComponent(url.pathname).replace(/\/+/g,"/")===alias.pathname;
    })) throw new UsageError("Destination redirects back to this Show");
  });
  if (!response.body) throw Error("Missing destination RSS");
  let bytes = 0;
  const chunks:Uint8Array[] = [];
  for await (const chunk of response.body) {
    bytes+=chunk.length;
    if (bytes>limits.rss) throw Error("Destination RSS exceeds 16 MiB");
    chunks.push(chunk);
  }
  const feed = readImportFeed(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)),"UTC");
  if (!feed.show.title || !feed.episodes.some(e=>e.audio)) throw Error("Expected podcast RSS with a title and an enclosure");
}

export async function verifyRoutes(aliases:string[],destination:string|null,offline:boolean,transport:(url:string,init:RequestInit)=>Promise<Response>=fetch,wait=false) {
  const observed = [];
  for (const url of aliases) {
    const deadline = Date.now() + (wait ? 20_000 : 0);
    for (;;) {
      const response = await transport(url,{redirect:"manual",signal:AbortSignal.timeout(15000)});
      const location = response.headers.get("location");
      await response.body?.cancel();

      const ok = destination ? response.status===301 && location===destination :
        offline ? [404,410].includes(response.status) :
        url===aliases.at(-1) ? response.status===200 : response.status===301 && location===aliases.at(-1);
      if (ok) {
        observed.push({url,status:response.status,location});
        break;
      }
      if (Date.now() >= deadline) throw Error(`Routing mismatch at ${url} (HTTP ${response.status}, Location ${location ?? "absent"}). Inspect redirect-status and retry.`);
      await delay(1000);
    }
  }
  return observed;
}

/** A completed transfer needs no second DO transition to replace a missing rule. */
export async function repairForwardingRule(rule: RedirectRule, message: string,
  opts: {json?: boolean; yes?: boolean}, checkCurrent: () => Promise<void>) {
  if ((await rule.inspect(true)).found) return false;
  if (opts.json && !opts.yes) throw new CancelledOperation(message + ". Pass --yes to confirm.");
  await confirmAction(message, opts.yes);
  await checkCurrent();
  await rule.reconcile(true);
  return true;
}

async function redirect(action:Action,explicitShow:string|undefined,raw:string|undefined,opts:{json?:boolean;yes?:boolean}) {
  const command = "show.redirect"+(action==="start"?"":"-"+action);
  let op:string|undefined;
  let state:Status|undefined;
  try {
    const show = await resolveShowId(process.cwd(), explicitShow);
    const config = await readConfig(process.cwd());
    const origin = config.management_url;
    const {admin_token:token} = await readSecrets(credentialsDirectory(), process.env, config.profile);
    if (!origin || !token) throw Error("Configure the management URL and admin token");
    await requireGuards(origin,token,show);
    async function request(input:object) {
      const response = redirectStatusSchema.parse(await managementRequest(origin!,token!,show,"redirect",
        {protocol_version:MANAGEMENT_PROTOCOL,show_id:show,...input}));
      if (response.show_id!==show || !response.workers_base || !response.delivery_base ||
          response.workers_base!==configuredHttpsOrigin(response.workers_base) || response.delivery_base!==configuredHttpsOrigin(response.delivery_base))
        throw Error("Invalid transfer status");
      return response;
    }
    async function send(input:object) {
      try {
        return await request(input);
      } catch (error) {
        // The DO can persist a pending transition before an external step fails.
        // Never present the preflight snapshot as the result of that write.
        state = await request({action:"status"}).catch(() => undefined);
        throw error;
      }
    }
    state = await request({action:"status"});
    const workers = state.workers_base!, delivery = state.delivery_base!;
    const bases = [...new Set([workers,delivery])];
    const aliases = bases.map(base=>base+"/"+show+"/feed.xml");
    const paths = state.media_paths ?? [];
    const retry = state.pending === action;
    const cancelStart = action === "cancel" && state.pending === "start";
    if (action!=="status" && state.pending && !retry && !cancelStart) throw Error(state.next_action!);
    if (raw && !URL.canParse(raw)) throw new UsageError("Invalid destination");
    const destination = raw ? new URL(raw).href : state.destination;
    if (action==="start" && state.destination && state.destination!==destination) throw Error("A different transfer is active");
    const rule = delivery!==workers && destination ? new RedirectRule(show,new URL(delivery).hostname,destination) : null;
    if (rule && state.rule_ref && state.rule_ref!=="castloop_"+show.replace("-","_")) throw Error("Rule ownership mismatch");
    const warnings = state.drafts ? [state.drafts+" draft or unpublished Episodes are absent from public RSS."] : [];
    const done = !state.pending && (action==="start" && state.state==="forwarding" || action==="finish" && state.state==="stopped" ||
      action==="cancel" && state.state==="normal" && state.operation_id);
    const changing = action!=="status" && !done;
    if (action==="start") {
      if (raw && new URL(raw).href !== raw) throw new UsageError("Use a normalized destination URL without credentials");
      if (!destination) throw new UsageError("Missing destination");
      await validateDestination(destination,aliases);
    }
    let repaired = false;
    if (action === "start" && done && rule) {
      const previous = state;
      repaired = await repairForwardingRule(rule, `Restore missing redirect from ${aliases.at(-1)} to ${destination}`, opts, async () => {
        const latest = await request({action:"status"});
        if (latest.state !== "forwarding" || latest.pending || latest.revision !== previous.revision ||
            latest.destination !== destination || latest.rule_ref !== previous.rule_ref || latest.delivery_base !== delivery)
          throw Error("Transfer changed. Inspect show redirect-status before retrying.");
      });
    }
    if (changing && rule) {
      const {found} = await rule.inspect(action==="start");
      if (action==="start" && !state.pending && found) throw Error("An existing rule already uses this Show reference. Inspect the zone.");
    }
    if (changing && !retry) {
      const message = action==="start" ? `Forward ${aliases.join(", ")} to ${destination} and freeze edits` :
        action==="finish" ? `Retire ${aliases.join(", ")} and all ${paths.length} media URLs under ${bases.map(b=>b+"/"+show+"/").join(", ")}` :
        "Restore original feed delivery and resume edits";
      if (!opts.json) for (const warning of warnings) console.warn(warning);
      if (opts.json && !opts.yes) throw new CancelledOperation([...warnings,message,"Pass --yes to confirm."].join(" "));
      await confirmAction(message,opts.yes);
    }
    const transition = {action, operation_id:retry ? state.operation_id! : crypto.randomUUID(),
      expected_revision:retry ? state.expected_revision : state.revision,
      ...(action==="start"?{destination}:{}),...(action==="finish"?{confirmed:true}:{})};
    if (changing) {
      op=transition.operation_id;
      state=await send(transition);
      if (action==="finish" && state.withdrawal!=="applied") throw Error("Withdrawal unconfirmed. Retry finish.");
      await rule?.reconcile(action==="start");
      if (action==="finish" && !state.released) state=await send({...transition,step:"release"});
    }
    const retired = (state.state==="normal" && !state.pending && !state.published) || state.state==="stopped" || state.released && state.state==="finishing";
    const forwarding = state.pending!=="cancel" && !retired && (state.pending==="start" || state.state==="forwarding" || state.state==="finishing");
    if (rule && !!(await rule.inspect()).found!==forwarding) {
      if (state.state === "forwarding" && !state.pending)
        state.next_action = `Run castloop show redirect ${show} ${destination} to restore the missing rule`;
      throw Error("Zone rule differs from transfer state. " + (state.next_action ?? "Inspect the zone."));
    }
    const observed = await verifyRoutes(aliases,forwarding ? state.destination : null,!!retired,fetch,changing || repaired);
    if (forwarding) await validateDestination(state.destination!,aliases);
    if (changing && action==="finish") {
      for (const path of paths) {
        if (!path.startsWith("/"+show+"/")) throw Error("Invalid media path");
        await verifyRoutes(bases.map(base=>base+path),null,true,fetch,true);
      }
    }
    if (changing) state=await send({...transition,step:"complete"});
    if (!opts.json && action==="status") for (const warning of warnings) console.warn(warning);
    if (opts.json) console.log(JSON.stringify({version:1,command,data:{...state,observed},issues:warnings.map(message=>({severity:"warning",message})),
      next_action:state.next_action,exit_code:0}));
    else {
      console.log(show,state.state,state.destination ?? "", "revision",state.revision);
      for (const route of observed) console.log(route.url,route.status,route.location ?? "");
      if (state.next_action) console.log(state.next_action);
      if (action==="finish") console.log("Run castloop pull before editing the stopped Show.");
    }
  } catch(error) {
    if (state && opts.json) {
      const exit_code = error instanceof CancelledOperation ? 4 : error instanceof UsageError ? 2 :
        error instanceof Error && "status" in error && error.status===409 ? 3 : 1;
      process.exitCode=exit_code;
      console.log(JSON.stringify({version:1,command,data:state,issues:[{severity:"error",message:error instanceof Error?error.message:String(error)}],
        next_action:state.next_action ?? (op?"Run show redirect-status before retrying":null),exit_code}));
    } else printFailure(command,error,!!opts.json,op);
  }
}

export function registerRedirects(shows:Command) {
  shows.command("redirect <arg1> [arg2]").description("Forward the feed to another host and freeze edits")
    .option("--yes").option("--json").action((arg1: string, arg2: string | undefined, opts: {json?: boolean; yes?: boolean}) => {
      const [show, url] = arg2 !== undefined ? [arg1, arg2] : [undefined, arg1];
      return redirect("start", show, url, opts);
    });
  for (const action of ["status","cancel","finish"] as const) {
    const cmd=shows.command("redirect-"+action+" [show]").option("--json");
    if (action!=="status") cmd.option("--yes");
    cmd.action((show: string | undefined, opts: {json?: boolean; yes?: boolean}) => redirect(action, show, undefined, opts));
  }
}
