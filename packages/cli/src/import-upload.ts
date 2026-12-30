import {awaitingMedia,summary,reportIssues,type ImportIssue} from "./import-diagnostics";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { parseToml, episodeSchema, canonicalJson, MANAGEMENT_PROTOCOL, mutationV4Schema, operationFingerprint, type MetadataV4, type MutationV4 } from "@podaerie/domain";
import { collectSnapshot, fetchCheck, fetchSnapshotPage, ManagementNotFoundError, RejectedOperationError, requireGuards, submitOperation } from "./api";
import { credentialsDirectory, readConfig, readSecrets } from "./config";
import { UsageError } from "./errors";
import { fileExists } from "./fs";
import { prepareImport } from "./import";
import { saveImportBaseline, type ShowBaseline } from "./metadata";
import { stageAudio } from "./operations";
import { createR2Client, putR2Cover } from "./r2";
import { installPulledFile } from "./workspace";

class Reported extends Error {}
class Conflict extends Error {}
type Entry = Extract<Awaited<ReturnType<typeof collectSnapshot>>["entries"][number], {deleted:false}>;
type Prepared = Awaited<ReturnType<typeof prepareImport>>;
type Journal = { target: object; revision: number; pending?: { operation: MutationV4; fingerprint: string; missing: string[] } };

export async function uploadImport(root: string, options: {verbose?:boolean;json?: boolean; timezone?: string; maxDownloadBytes?: string}) {
  const report = { version: 1, stage: "import.upload", show_id: "", management_url: "", total: 0, total_bytes: 0,
    publish: false, completed: 0, skipped: 0, unresolved: 0, operation_id: "", issues: [] as Prepared["issues"],
    next_action: "Inspect the errors and retry podaerie import upload in this workspace.", exit_code: 0 };
  try {
    if (options.timezone || options.maxDownloadBytes) throw new UsageError("Download options cannot be used with upload");
    const input = await prepareImport(root, undefined, {},undefined,report.issues);
    const { plan, total_bytes, issues } = input;
    Object.assign(report, { show_id: plan.show_id, total: plan.items.length, total_bytes, issues });
    if (input.exit_code) report.exit_code = input.exit_code;
    else {
      await register(root, input, report, !!options.json);
      report.next_action = "Verified privately. Review the Show before separately authorizing publication.";
    }
  } catch (error) {
    report.exit_code = error instanceof Conflict || error instanceof RejectedOperationError && error.status === 409 ? 3 :
      error instanceof UsageError || error instanceof RejectedOperationError && [400,413].includes(error.status) ? 2 : 1;
    if (!(error instanceof Reported)) report.issues.push({
      severity: "error", path: report.show_id,
      code:error instanceof RejectedOperationError ? error.code : "upload_failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
  report.unresolved = report.total - report.completed - report.skipped;
  process.exitCode = report.exit_code;
  if (options.json) console.log(JSON.stringify({...report,summary:summary(report.issues)}));
  else {
    reportIssues(report.issues,options.verbose);
    console.log(`${report.completed} completed, ${report.skipped} skipped, ${report.unresolved} unresolved of ${report.total}. Operation ${report.operation_id || "none"}`);
    console.log(report.next_action);
  }
}

async function register(root: string, input: Prepared,
  report: { issues:ImportIssue[]; management_url:string; completed:number; skipped:number; operation_id:string }, json:boolean) {
  const {plan, records, audioFiles, coverFiles, cover} = input;
  const id = plan.show_id;
  const config = await readConfig(root);
  const {admin_token: token, r2_access_key_id, r2_secret_access_key} = await readSecrets(credentialsDirectory(), process.env, config.profile);
  const {management_url, management_bucket: bucket, account_id, delivery_bucket} = config;
  if (!management_url || !bucket || !account_id || !delivery_bucket || !token || !r2_access_key_id || !r2_secret_access_key)
    throw new UsageError("Configure the installation, admin token and CLI R2 credentials first");
  const origin = new URL(management_url).origin;
  const target = {management_url:origin, account_id, management_bucket:bucket, delivery_bucket, show_id:id,
    r2_endpoint:new URL(config.r2_endpoint ?? `https://${account_id}.r2.cloudflarestorage.com`).origin};
  report.management_url = origin;
  if (!json) console.log(`${origin} ${id} — ${plan.items.length} Episodes, ${input.total_bytes} bytes, publish = false`);
  const path = join(root, ".podaerie/import/upload.json");
  const state: Journal = await fileExists(path) ? JSON.parse(await readFile(path,"utf8")) : {target,revision:0};
  if (canonicalJson(state.target) !== canonicalJson(target) || !Number.isSafeInteger(state.revision) || state.revision < 0)
    throw new Conflict("Import target changed or upload journal is invalid. Inspect the original installation.");
  const save = () => installPulledFile(path, Buffer.from(JSON.stringify(state)), false);
  const client = createR2Client({ accountId:account_id, bucket, endpoint:config.r2_endpoint, accessKeyId:r2_access_key_id, secretAccessKey:r2_secret_access_key });
  const base = () => ({protocol_version: MANAGEMENT_PROTOCOL, operation_id: crypto.randomUUID(), expected_revision:state.revision, import_only:true} as const);

  function append(issue:ImportIssue) {
    const key=issue.path.split(".")[1] ?? issue.path;
    const item=items.get(key);
    const record=records.get(key);
    report.issues.push({...issue,episode_id:item?.episode_id,position:item?.position,
      episode_number:item && record ? episodeSchema.parse(parseToml(record.toml)).episode_number : undefined});
  }
  async function submit(op: MutationV4, missing:string[] = [], retry=false) {
    const operation = mutationV4Schema.parse(op);
    const fingerprint = await operationFingerprint(id,operation);
    if (!("import_only" in operation && operation.import_only) || operation.expected_revision !== state.revision ||
        retry && fingerprint !== state.pending?.fingerprint) throw new Conflict("Invalid pending import receipt");
    report.operation_id = operation.operation_id;
    if (!retry) {
      state.pending = {operation, fingerprint, missing};
      await save();
    }
    const result = await submitOperation(origin,token!,id,operation,undefined,retry).catch(async error => {
      if (error instanceof RejectedOperationError) { delete state.pending; await save(); }
      throw error;
    });
    if (result.accepted_revision !== state.revision + (result.acceptance === "unchanged" ? 0 : 1))
      throw new Conflict("Unexpected accepted revision");
    state.revision = result.accepted_revision;
    delete state.pending;
    await save();
    for (const issue of result.validation_issues) {
      if (operation.action==="metadata.batch" && awaitingMedia(issue,missing)) continue;
      append(issue);
    }
    if (report.issues.some(i=>i.severity==="error")) throw new Reported();
    if (result.delivery === "failed") throw Error("Registration delivery failed. Inspect podaerie check.");
  }

  const items = new Map(plan.items.map(item => [item.episode_id,item]));
  async function snapshot() {
    const entries = new Map<string,Entry>();
    try {
      const remote = await collectSnapshot(id,cursor => fetchSnapshotPage(origin,token!,id,cursor));
      if (remote.revision !== state.revision) throw new Conflict("Existing Show or changed revision. Inspect the remote Show.");
      for (const entry of remote.entries) {
        const item = items.get(entry.episode_id ?? "");
        if (entry.deleted || entry.media === undefined || (entry.episode_id && (!item || entry.guid !== item.guid || entry.is_permalink !== item.is_permalink)))
          throw new Conflict("Unexpected import identity: " + (entry.episode_id ?? id));
        entries.set(entry.episode_id ?? id, entry);
      }
    } catch (error) {
      if (!(error instanceof ManagementNotFoundError && state.revision === 0)) throw error;
    }
    return entries;
  }
  const imageMatches = (key:string,entry?:Entry) => {
    const expected = coverFiles.get(key), art = entry?.artwork;
    if (!expected) return !art;
    return !!art && art.logical_name===items.get(key)?.cover?.path.split("/").at(-1) &&
      art.ref.sha256===expected.sha256 && art.ref.size===expected.size && art.facts.mime===expected.mime &&
      art.facts.width===expected.width && art.facts.height===expected.height;
  };
  const matches = (key:string, entry?:Entry) => {
    const media = entry?.media;
    if (!media) return false;
    if (key === id) return media.kind === "cover" && media.logical_name === plan.cover!.path.split("/")[1] &&
      media.ref.sha256 === cover!.sha256 && media.ref.size === cover!.size && media.facts.mime === cover!.mime &&
      media.facts.width === cover!.width && media.facts.height === cover!.height;
    const facts = audioFiles.get(key)!;
    return media.kind === "audio" && media.ref.sha256 === facts.sha256 && media.ref.size === facts.size &&
      media.facts.mime === facts.mime && media.facts.duration_ms === facts.duration_ms;
  };
  try {
    await requireGuards(management_url,token);
    if (state.pending) await submit(state.pending.operation,state.pending.missing,true);
    const before = await snapshot();
    const show = before.get(id);
    const {toml,sha256} = records.get(id)!;
    if (show?.sha256 !== sha256) await submit({...base(),action:"metadata.batch",payload:{episodes:[],
      show:show ? {mode:"update",original_sha256:show.sha256,toml} : {mode:"create",toml}}},
      show?.media ? [] : ["show.artwork"]);
    if (!matches(id,show)) {
      const op = base();
      const name = plan.cover!.path.split("/")[1]!;
      const bytes = await readFile(join(root,plan.cover!.path));
      const {width,height,mime} = cover!;
      const ref = await putR2Cover(client,bucket,`${id}/_versions/${op.operation_id}/${name}`,bytes,mime);
      if (ref.sha256 !== cover!.sha256) throw Error("Cover changed during import");
      await submit({...op,action:"cover.set",payload:{logical_name:name,cover:{...ref,sha256:cover!.sha256},facts:{width,height,mime,color:"rgb",alpha:false}}});
    }
    let episodes: MetadataV4["payload"]["episodes"] = [];
    let batch = base();
    async function flush() {
      if (!episodes.length) return;
      await submit({...batch,action:"metadata.batch",payload:{episodes}},episodes.filter(e=>!before.get(e.episode_id)?.media).map(e=>"episodes."+e.episode_id+".audio"));
      episodes = [];
      batch = base();
    }
    for (const {episode_id, guid, is_permalink} of plan.items) {
      const existing = before.get(episode_id);
      const {toml,sha256} = records.get(episode_id)!;
      const changed = !imageMatches(episode_id,existing);
      if (existing?.sha256 === sha256 && !changed) continue;
      const edit: typeof episodes[number] = existing ? {mode:"update",episode_id,toml,original_sha256:existing.sha256,intent:"edit",proposed_at_ms:null}
        : {mode:"create",episode_id,toml,guid,imported:{is_permalink}};
      const image = changed && coverFiles.get(episode_id);
      // Reserve a key and ETag before staging, then check the actual envelope too.
      if (episodes.length >= 20 || Buffer.byteLength(JSON.stringify([...episodes,edit])) + (image ? 600 : 0) > 900_000) await flush();
      if (image) {
        const path = items.get(episode_id)!.cover!.path;
        const logical_name = path.split("/").at(-1)!;
        const key = [id,episode_id,"_versions",batch.operation_id,logical_name].join("/");
        const bytes = await readFile(join(root,path));
        const ref = await putR2Cover(client,bucket,key,bytes,image.mime);
        if (ref.sha256 !== image.sha256) throw Error("Cover changed during import: "+episode_id);
        const {sha256,size,...facts} = image;
        edit.artwork = {logical_name,cover:{...ref,sha256},facts};
      }
      if (Buffer.byteLength(JSON.stringify([...episodes,edit])) > 900_000)
        throw new UsageError("Import batch exceeds 900,000 bytes at "+episode_id);
      episodes.push(edit);
    }
    await flush();
    for (const {episode_id:key, audio} of plan.items) {
      const entry = before.get(key);
      if (!matches(key,entry)) {
        const op = await stageAudio(client,bucket,id,key,join(root,audio!.path),audioFiles.get(key)!,state.revision,crypto.randomUUID());
        await submit({...op,import_only:true});
      } else if (entry?.sha256 === records.get(key)!.sha256 && imageMatches(key,entry)) { report.skipped++; continue; }
      report.completed++;
    }
    const after = await snapshot();
    const files: ShowBaseline["files"] = {};
    for (const [key,{sha256,local_sha256}] of records) {
      const entry = after.get(key);
      for (const [role,valid] of [["metadata",entry?.sha256===sha256],["media",matches(key,entry)],["artwork",imageMatches(key,entry)]] as const)
        if (!valid) append({code:"verification_"+role,severity:"error",path:key,message:"Private "+role+" verification failed"});
      files[key === id ? "show.toml" : key+"/episode.toml"] = {sha256,local_sha256,deleted:false};
    }
    const check = await fetchCheck(origin,token,id);
    if (check.revision !== state.revision) throw new Conflict("Show changed during verification");
    for (const issue of check.issues) append(issue);
    if (report.issues.some(i=>i.severity==="error")) throw new Reported();
    await saveImportBaseline(root,id,{revision:state.revision,files});
  } finally { client.destroy(); }
}
