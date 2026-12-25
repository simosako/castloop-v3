import { UsageError } from "./errors";

type Rule = {id?:string; ref:string; expression:string; description:string; action:string; enabled:boolean;
  action_parameters:{from_value:{target_url:{value:string};status_code:number;preserve_query_string:boolean}}};
type Ruleset = {id:string; rules?:Rule[]};
const phase = "http_request_dynamic_redirect";

/** Only individual owned rules are changed. Never PUT a replacement entrypoint. */
export class RedirectRule {
  private rule:Rule;
  constructor(show:string, host:string, destination:string,
    private zone=process.env.CASTLOOP_REDIRECT_ZONE_ID, private token=process.env.CASTLOOP_REDIRECT_API_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN,
    private request:(url:string,init:RequestInit)=>Promise<Response>=fetch) {
    if (!zone || !/^[a-f0-9]{32}$/.test(zone) || !token)
      throw new UsageError("Set CASTLOOP_REDIRECT_ZONE_ID and CLOUDFLARE_API_TOKEN (or CASTLOOP_REDIRECT_API_TOKEN) for the delivery zone");
    this.rule = {ref:"castloop_"+show.replace("-","_"),description:"Castloop feed "+show,action:"redirect",enabled:true,
      expression:`(http.host eq "${host}" and http.request.uri.path eq "/${show}/feed.xml")`,
      action_parameters:{from_value:{status_code:301,target_url:{value:destination},preserve_query_string:false}}};
  }
  private async api(path:string,method="GET",body?:object) {
    const response = await this.request("https://api.cloudflare.com/client/v4/zones/"+this.zone+"/rulesets"+path,{
      method,redirect:"error",headers:{Authorization:"Bearer "+this.token,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data = await response.json() as {success:boolean;result:Ruleset;errors?:{code:number}[]};
    if (method==="GET" && response.status===404) {
      // Distinguish a zone without an entrypoint from an inaccessible zone.
      const list = await this.request("https://api.cloudflare.com/client/v4/zones/"+this.zone+"/rulesets",{
        headers:{Authorization:"Bearer "+this.token},redirect:"error"});
      const result = await list.json() as {success:boolean;result:{phase:string}[]};
      if (list.ok && result.success && Array.isArray(result.result) && !result.result.some(r=>r.phase===phase)) return null;
    }
    if (!response.ok || !data.success || !data.result?.id) throw Error("Cloudflare redirect rule "+method+" failed (HTTP "+response.status+"). Check zone and Dynamic URL Redirects Write.");
    return data.result;
  }
  async inspect(adding=false) {
    const set = await this.api("/phases/"+phase+"/entrypoint");
    const rules = set?.rules ?? [];
    const owned = rules.filter(r=>r.ref===this.rule.ref);
    const found = owned.at(0);
    const value = found?.action_parameters?.from_value;
    if (owned.length>1 || found && (!found.id || found.expression!==this.rule.expression || found.action!=="redirect" ||
      found.description!==this.rule.description || !found.enabled || value?.status_code!==301 ||
      value.target_url?.value!==this.rule.action_parameters.from_value.target_url.value || value.preserve_query_string!==false))
      throw Error("Conflicting redirect rule. Inspect the zone without changing unrelated rules.");
    if (adding && !found && rules.length>=10) throw Error("No free-plan Single Redirect slot available");
    return {set,found};
  }
  async reconcile(enabled:boolean) {
    const {set,found} = await this.inspect(enabled);
    if (!!found===enabled) return;
    try {
      if (found && set) await this.api("/"+set.id+"/rules/"+found.id,"DELETE");
      else if (set) await this.api("/"+set.id+"/rules","POST",this.rule);
      else await this.api("","POST",{name:"Castloop feed redirects",kind:"zone",phase,rules:[this.rule]});
    } catch (error) {
      if (!!(await this.inspect()).found!==enabled) throw error;
      return;
    }
    if (!!(await this.inspect()).found!==enabled) throw Error("Redirect rule not confirmed. Retry the command.");
  }
}
