import { MANAGEMENT_PROTOCOL, configuredHttpsOrigin, redirectRequestSchema } from "@castloop/domain";
import { showState } from "./management";
import { insertShowVersion, prepareVersion, selectedShow } from "./versions";
import { selectTarget } from "./show";
import { IdentityConflict } from "./storage";

type Input = ReturnType<typeof redirectRequestSchema.parse>;
type Row = { state:"normal"|"forwarding"|"finishing"|"stopped"; destination:string|null; pending:"start"|"cancel"|"finish"|null;
  rule_ref:string|null; operation_id:string; expected_revision:number; withdrawal:"pending"|"failed"|"applied"|null; last_receipt:string };
type Receipt = {action:string; destination?:string; paths:string[]; released?:boolean};

function row(sql:SqlStorage) {
  return sql.exec<Row>("SELECT * FROM show_transfer").toArray()[0];
}
export function frozen(sql:SqlStorage) {
  const r = row(sql);
  return !!r && (!!r.pending || r.state === "forwarding" || r.state === "finishing");
}
export function feedRedirect(sql:SqlStorage) {
  const r = row(sql);
  if (!r || r.pending === "cancel" || (!r.pending && r.state !== "forwarding" && r.state !== "finishing")) return null;
  return r.state === "finishing" && JSON.parse(r.last_receipt).released ? null : r.destination;
}

export function transferStatus(sql:SqlStorage, env:Env, id:string) {
  const show = showState(sql,id);
  const workers_base = configuredHttpsOrigin(env.DELIVERY_BASE);
  if (!show || show.deleted || !workers_base) throw new IdentityConflict("Show unavailable");
  const r = row(sql);
  const receipt:Receipt|undefined = r && JSON.parse(r.last_receipt);
  return {protocol_version:MANAGEMENT_PROTOCOL, show_id:id, revision:show.revision, workers_base, delivery_base:show.delivery_base,
    state:r?.state ?? "normal", pending:r?.pending ?? null, destination:r?.destination ?? null, operation_id:r?.operation_id ?? null,
    expected_revision:r?.expected_revision ?? show.revision, rule_ref:r?.rule_ref ?? null, withdrawal:r?.withdrawal ?? null,
    published:!!sql.exec("SELECT 1 FROM delivery_refs WHERE target='feed'").toArray().length,
    released:!!receipt?.released, drafts:Number(sql.exec("SELECT count(*) n FROM episodes WHERE deleted=0 AND status IN ('draft','unpublished')").one().n),
    media_paths:r?.pending === "finish" ? receipt!.paths : sql.exec<{public_path:string}>("SELECT public_path FROM delivery_refs WHERE target!='feed'").toArray().map(x=>x.public_path),
    next_action:r?.pending === "start" ? "Repeat show redirect or run show redirect-cancel to restore the original feed" :
      r?.pending ? "Repeat show redirect-"+r.pending : null};
}

/** ShowDO serializes this transition with ordinary commits, cleanup and alarms. */
export async function transition(storage:DurableObjectStorage, env:Env, input:Exclude<Input,{action:"status"}>,
  withdraw:()=>Promise<string>) {
  const {show_id:id,operation_id,expected_revision,action,step="begin"} = input;
  const sql = storage.sql;
  const status = () => transferStatus(sql,env,id);
  const before = status();
  const previous = row(sql);
  const destination = action === "start" ? input.destination : undefined;
  if (previous?.operation_id === operation_id) {
    const receipt:Receipt = JSON.parse(previous.last_receipt);
    if (previous.expected_revision !== expected_revision || receipt.action !== action || receipt.destination !== destination)
      throw new IdentityConflict("Transfer operation ID reused with different input");
    if (!previous.pending) return before;
    if (step === "release") {
      if (action !== "finish" || previous.withdrawal !== "applied") throw new IdentityConflict("Withdrawal incomplete");
      sql.exec("UPDATE show_transfer SET last_receipt=?",JSON.stringify({...receipt,released:true}));
      return status();
    }
    if (step === "complete") {
      if (action === "finish" && (!receipt.released || previous.withdrawal !== "applied")) throw new IdentityConflict("Retirement incomplete");
      sql.exec("UPDATE show_transfer SET state=?, pending=NULL, destination=?,rule_ref=?,last_receipt=?",
        action==="start"?"forwarding":action==="finish"?"stopped":"normal",action==="start"?previous.destination:null,
        action==="start"?previous.rule_ref:null,JSON.stringify({...receipt,paths:[]}));
      return status();
    }
    if (action !== "finish" || previous.withdrawal === "applied") return before;
  } else {
    // Cancellation supersedes an incomplete start with its own receipt and revision.
    const cancelStart = action === "cancel" && before.pending === "start";
    if (step!=="begin" || (before.pending && !cancelStart) || before.revision !== expected_revision) throw new IdentityConflict("Stale revision or conflicting transfer");
    const current = selectedShow(sql,"current")!;
    if (action==="start") {
      const url = new URL(input.destination);
      if (url.username || url.password || url.hash || url.href!==input.destination ||
          ([before.delivery_base,before.workers_base].includes(url.origin) && decodeURIComponent(url.pathname)==="/"+id+"/feed.xml"))
        throw new IdentityConflict("Invalid destination or feed loop");
      if (before.state!=="normal" || !current.metadata.publish || showState(sql,id)?.pending_base ||
          !sql.exec("SELECT 1 FROM delivery_refs WHERE target='feed'").toArray().length ||
          sql.exec("SELECT 1 FROM publication_outcomes WHERE state!='applied' LIMIT 1").toArray().length ||
          sql.exec("SELECT 1 FROM episodes WHERE deleted=0 AND status IN ('scheduled','publishing','error') LIMIT 1").toArray().length ||
          sql.exec("SELECT 1 FROM source_pins UNION ALL SELECT 1 FROM source_assets WHERE state='delete_claimed' LIMIT 1").toArray().length ||
          await storage.getAlarm() !== null)
        throw new IdentityConflict("Publish the Show and resolve scheduled Episodes, delivery, migration and cleanup before forwarding");
    } else if (!cancelStart && before.state!=="forwarding") throw new IdentityConflict("No active forwarding");
    const stopped = action==="finish" ? await prepareVersion({...current.metadata,publish:false},current.asset) : null;
    storage.transactionSync(()=>{
      if (showState(sql,id)?.revision!==expected_revision) throw new IdentityConflict("Show changed");
      const revision = expected_revision+1;
      if (stopped) {
        insertShowVersion(sql,{...stopped,revision,acceptedAt:Date.now()});
        sql.exec("UPDATE show_control SET current_revision=?",revision);
        selectTarget(sql,"show-withdrawal",String(revision));
      }
      sql.exec("UPDATE show_control SET revision=?,accepted_at_ms=?,last_receipt=NULL",revision,Date.now());
      sql.exec(`INSERT OR REPLACE INTO show_transfer(singleton,state,destination,rule_ref,pending,operation_id,expected_revision,withdrawal,last_receipt)
        VALUES(1,?,?,?,?,?,?,?,?)`,stopped?"finishing":before.state,destination ?? before.destination,
        before.delivery_base===before.workers_base ? null : "castloop_"+id.replace("-","_"),action,operation_id,expected_revision,
        stopped?"pending":null,JSON.stringify({action,destination,paths:stopped?before.media_paths:[]}));
    });
  }
  if (action==="finish") {
    try {
      if (await withdraw() !== "applied" || (await env.DELIVERY_BUCKET.list({prefix:id+"/",limit:1})).objects.length)
        throw Error("Public objects still exist");
      sql.exec("UPDATE show_transfer SET withdrawal='applied'");
    } catch {
      sql.exec("UPDATE show_transfer SET withdrawal='failed'");
      throw new IdentityConflict("Withdrawal failed. Repeat show redirect-finish.");
    }
  }
  return status();
}
