import { summary, reportIssues, type ImportIssue as Issue } from "./import-diagnostics";
import { uploadImport } from "./import-upload";
import { verifyImportCommand } from "./import-verify";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  canonicalToml, audioFilename, audioTypes, checkEpisodeReadiness, checkShowReadiness, episodeIdPattern, episodeSchema,
  newGuid, newId, parseToml, readImportFeed, resolvePublicationTime, showIdPattern, showSchema, stringifyToml,
  type Show,
} from "@castloop/domain";
import { readConfig, resolveDeliveryBase, setConfigValue, type ConfigKey } from "./config";
import { Downloads, limits } from "./download";
import { UsageError } from "./errors";
import { fileExists } from "./fs";
import { inspectAudio, inspectCover } from "./media";
import { MetadataPreflightError, preflightMetadata } from "./metadata";
import { initWorkspace, installPulledFile, reservedDraftIds } from "./workspace";

type Asset = { path: string; sha256: string; size: number };
type Item = { position: number; episode_id: string; guid: string; is_permalink: boolean; toml: string; audio?: Asset; cover?: Asset; same_cover?: string };
type Inventory = {
  version: 2; source: string; timezone: string; snapshot_sha256: string;
  show_id: string; toml: string; cover?: Asset; items: Item[];
};
type Options = {
  verbose?: boolean;
  timezone?: string;
  maxDownloadBytes?: string;
  json?: boolean;
  show?: string;
  delivery?: boolean;
  workspace?: string;
  old?: string;
  new?: string;
  sample?: string;
};
type Feed = ReturnType<typeof readImportFeed>;

function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
function digest(bytes: Buffer) { return createHash("sha256").update(bytes).digest("hex"); }
function validateZone(zone?: string): asserts zone is string {
  try {
    if (!zone || /^[+-]/.test(zone)) throw Error();
    new Intl.DateTimeFormat("en", { timeZone: zone }).format(0);
  } catch { throw new UsageError("Specify --timezone with a valid IANA name"); }
}

const linkableConfigKeys: readonly ConfigKey[] = [
  "management_url",
  "account_id",
  "management_bucket",
  "delivery_bucket",
  "r2_endpoint",
  "delivery_base",
  "profile",
];

/** Copy non-secret installation configuration from an existing configured workspace without copying secrets. */
export async function linkWorkspaceConfig(targetRoot: string, sourceWorkspace: string): Promise<void> {
  const sourcePath = resolve(sourceWorkspace);
  const targetPath = resolve(targetRoot);
  if (sourcePath === targetPath) return;
  let sourceConfig;
  try { sourceConfig = await readConfig(sourcePath); }
  catch (error) {
    throw new UsageError(`Could not read installation configuration from ${sourceWorkspace}: ${message(error)}`);
  }
  const deliveryBase = sourceConfig.delivery_base ?? await resolveDeliveryBase(sourcePath, sourceConfig);
  const mergedSource = { ...sourceConfig, ...(deliveryBase ? { delivery_base: deliveryBase } : {}) };
  const targetConfigPath = join(targetPath, ".castloop", "config.toml");
  let existingTarget: Partial<Record<ConfigKey, string>> = {};
  if (await fileExists(targetConfigPath)) {
    existingTarget = await readConfig(targetPath);
    for (const key of linkableConfigKeys) {
      if (mergedSource[key] !== undefined && existingTarget[key] !== undefined && existingTarget[key] !== mergedSource[key]) {
        throw new UsageError(`Target workspace already has conflicting ${key} (${existingTarget[key]}); refusing to overwrite from ${sourceWorkspace}`);
      }
    }
  } else {
    await initWorkspace(targetPath);
  }
  for (const key of linkableConfigKeys) {
    if (mergedSource[key] !== undefined && existingTarget[key] === undefined) {
      await setConfigValue(targetPath, key, mergedSource[key]!);
    }
  }
}

async function allocateImportShowId(root: string): Promise<string> {
  const taken = new Set<string>();
  try {
    for (const entry of await readdir(root)) {
      if (showIdPattern.test(entry)) taken.add(entry);
    }
  } catch { /* Directory may not exist yet. */ }
  try {
    for (const id of await reservedDraftIds(root)) taken.add(id);
  } catch { /* Offline directory without state.json yet. */ }
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = newId("show");
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("Could not allocate an unused show ID for import");
}

async function inventoryFor(root: string, source: string, timezone: string, bytes: Buffer, feed: Feed): Promise<Inventory> {
  const show_id = await allocateImportShowId(root);
  const ids = new Set<string>();
  const items = feed.episodes.map((episode, index) => {
    let episode_id = newId("episode");
    while (ids.has(episode_id)) episode_id = newId("episode");
    ids.add(episode_id);
    return { position: index + 1, episode_id, guid: episode.guid ?? newGuid(), is_permalink: episode.is_permalink,
      toml: show_id + "/" + episode_id + "/episode.toml" };
  });
  return { version: 2, source, timezone, snapshot_sha256: digest(bytes), show_id, toml: show_id + "/show.toml", items };
}

function verifyInventory(plan: Inventory, feed: Feed) {
  const invalid = new UsageError("Import inventory conflicts with the saved RSS or workspace paths. Start in a fresh directory.");
  if (plan.version !== 2 || !showIdPattern.test(plan.show_id) || plan.toml !== plan.show_id + "/show.toml" ||
      !Array.isArray(plan.items) || plan.items.length !== feed.episodes.length) throw invalid;
  const ids = new Set<string>();
  const paths = new Set([plan.show_id + "/cover.jpg", plan.show_id + "/cover.png"]);
  if (plan.cover && !paths.has(plan.cover.path)) throw invalid;
  plan.items.forEach((item, i) => {
    const original = feed.episodes[i];
    const base = plan.show_id + "/" + item.episode_id + "/";
    if (item.position !== i + 1 || !episodeIdPattern.test(item.episode_id) || ids.has(item.episode_id) ||
        item.toml !== base + "episode.toml" || item.is_permalink !== original.is_permalink ||
        (original.guid ? original.guid !== item.guid : !/^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.guid)) ||
        (item.cover && !["cover.jpg","cover.png"].includes(item.cover.path.slice(base.length))) ||
        (item.cover && !item.cover.path.startsWith(base)) ||
        (item.audio && !audioTypes.some(type => item.audio!.path === base + audioFilename(type)))) throw invalid;
    ids.add(item.episode_id);
  });
}

async function writeDraft(path: string, data: Record<string, unknown>) {
  try { await writeFile(path, stringifyToml(data), { flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
}

async function snapshot(root: string, dir: string, downloads: Downloads, source?: string, timezone?: string) {
  const path = join(dir, "inventory.json"), rss = join(dir, "source.xml");
  const save = (plan: Inventory) => installPulledFile(path, Buffer.from(JSON.stringify(plan, null, 2) + "\n"), false);
  const parse = (bytes: Buffer, zone: string) => readImportFeed(new TextDecoder("utf8", { fatal: true }).decode(bytes), zone);
  if (await fileExists(path)) {
    const plan: Inventory = JSON.parse(await readFile(path, "utf8"));
    if (plan.version !== 2) throw new UsageError("Expected import inventory 2. Start in a fresh directory.");
    if (source !== undefined && (plan.source !== source || plan.timezone !== timezone))
      throw new UsageError("Different source URL or timezone. Start in a fresh directory.");
    validateZone(plan.timezone);
    const size = (await stat(rss)).size;
    if (size > limits.rss) throw new UsageError("Saved RSS exceeds 16 MiB");
    downloads.retain(size);
    const bytes = await readFile(rss);
    if (digest(bytes) !== plan.snapshot_sha256) throw new UsageError("Saved RSS changed. Start in a fresh directory.");
    const feed = parse(bytes, plan.timezone);
    verifyInventory(plan, feed);
    return { plan, feed, save };
  }
  if (source === undefined || !timezone) throw new UsageError("No import inventory. Run castloop import first.");
  await mkdir(dir, { recursive: true });
  const temp = rss + "." + crypto.randomUUID() + ".tmp";
  await downloads.receive(source, temp, limits.rss);
  try {
    const bytes = await readFile(temp);
    const feed = parse(bytes, timezone);
    const plan = await inventoryFor(root, source, timezone, bytes, feed);
    await rename(temp, rss);
    await save(plan);
    return { plan, feed, save };
  } finally { await unlink(temp).catch(() => {}); }
}

export async function prepareImport(root: string, source: string | undefined, options: Options, request?: Downloads["request"], issues:Issue[] = []) {
  const records = new Map<string, {toml:string; sha256:string; local_sha256:string}>();
  const audioFiles = new Map<string, Awaited<ReturnType<typeof inspectAudio>>>();
  const coverFiles = new Map<string,Awaited<ReturnType<typeof inspectCover>>>();
  const preparing = source !== undefined;
  if (preparing) validateZone(options.timezone);
  if (options.delivery) throw new UsageError("--local cannot be combined with --delivery");
  const max = options.maxDownloadBytes ?? String(limits.total);
  if (!/^\d+$/.test(max) || !Number.isSafeInteger(+max) || +max <= 0) throw new UsageError("Expected positive --max-download-bytes");
  // Offline checks and upload only inspect existing files. An archive prepared
  // with a larger download budget must remain verifiable without that option.
  const downloads = new Downloads(preparing ? +max : Number.MAX_SAFE_INTEGER, request);
  const { plan, feed, save } = await snapshot(root, join(root, ".castloop", "import"), downloads, source, options.timezone);
  const showId = plan.show_id;
  if (options.show && options.show !== showId) throw new UsageError("Show ID differs from the import");
  function issue(path: string, message: string, item?: Item, severity: Issue["severity"] = "error",code="import_invalid") {
    issues.push({ code,path, message, severity, episode_id: item?.episode_id, position: item?.position });
  }
  function metadataError(file: string, error: unknown, item?: Item) {
    if (!(error instanceof MetadataPreflightError)) return issue(file, message(error), item);
    for (const problem of error.problems)
      issue(problem.path ? file + ":" + problem.path : file, problem.message, item, "error", problem.code);
  }
  const showDir = join(root, showId);
  if (preparing) await mkdir(showDir, { recursive: true });
  const showEntries = await readdir(showDir);
  const expected = new Set(plan.items.map(item => item.episode_id));
  for (const entry of showEntries) {
    if (episodeIdPattern.test(entry) && !expected.has(entry)) issue(entry, "Unexpected Episode outside the saved import");
  }
  // Reserve retained bytes first, even when a missing earlier item is retried.
  const retained = new Set<string>();
  for (const asset of [plan.cover, ...plan.items.flatMap(item => [item.audio,item.cover])]) {
    if (asset && await fileExists(join(root, asset.path))) {
      downloads.retain((await stat(join(root, asset.path))).size);
      retained.add(asset.path);
    }
  }

  for (const path of [showId + "/cover.original", ...plan.items.flatMap(item => ["audio","cover"].map(kind=>showId + "/" + item.episode_id + "/"+kind+".original"))]) {
    try { downloads.retain((await stat(join(root, path))).size); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }

  let failedDownload = false;
  async function media<T extends Awaited<ReturnType<typeof inspectCover | typeof inspectAudio>>>(
    item: Item | undefined, url: string | undefined, inspect: (path: string, displayPath?: string) => Promise<T>, name: (facts: T) => string, kind:"audio"|"cover" = item?"audio":"cover",
  ): Promise<T | undefined> {
    const base = showId + "/" + (item ? item.episode_id + "/" : "");
    const existing = item ? item[kind] : plan.cover;
    const original = join(root, base, kind + ".original");
    const relativeOriginal = base + kind + ".original";
    try {
      if (existing && retained.has(existing.path)) {
        const facts = await inspect(join(root, existing.path), existing.path);
        if (facts.sha256 !== existing.sha256 || facts.size !== existing.size || base + name(facts) !== existing.path)
          throw new UsageError("File differs from the verified download. Move it aside and retry import.");
        return facts;
      }
      if (await fileExists(original)) throw new UsageError("Inspect and move aside " + original + " before retrying.");
      if (!preparing) throw new UsageError("Missing verified download. Retry import.");
      if (!url) throw new UsageError("Missing or ambiguous " + kind + " URL in RSS");
      const temp = join(root, base, "." + crypto.randomUUID() + ".tmp");
      const size = await downloads.receive(url, temp, limits[kind]);
      let facts;
      try { facts = await inspect(temp, relativeOriginal); }
      catch (error) {
        await rename(temp, original);
        throw new UsageError(message(error) + ". Original saved at " + original);
      }
      if (kind==="cover" && item && facts.sha256===plan.cover?.sha256 && !existing) {
        await unlink(temp);
        item.same_cover = facts.sha256;
        await save(plan);
        return;
      }
      const path = base + name(facts);
      if (await fileExists(join(root, path)) || (existing && existing.sha256 !== facts.sha256)) {
        await unlink(temp);
        downloads.used -= size;
        throw new UsageError("Conflicting file or changed source at " + path + ". Inspect it before retrying.");
      }
      await rename(temp, join(root, path));
      const asset = { path, sha256: facts.sha256, size };
      if (item) item[kind] = asset;
      else plan.cover = asset;
      await save(plan);
      return facts;
    } catch (error) {
      if (!(error instanceof UsageError)) failedDownload = true;
      issue(base + kind, message(error), item);
    }
  }

  const absolute = (url?:string) => url && URL.canParse(url,plan.source) ? new URL(url,plan.source).href : url;
  for (const notice of feed.notices) issue(plan.toml + ":" + notice.path, notice.message, undefined, notice.severity, notice.code);
  for (const warning of feed.warnings) issue(plan.toml, warning, undefined, "warning","rss_conversion");
  const cover = await media(undefined, absolute(feed.cover), inspectCover, f => f.mime === "image/png" ? "cover.png" : "cover.jpg");
  let show: Show = { schema_version: 1, id: showId };
  const path = join(root, plan.toml);
  if (preparing) {
    const draft = { schema_version: 1, id: showId, ...feed.show };
    // Complete an untouched draft after a failed cover download, never overwrite an edit.
    const artwork = plan.cover?.path.split("/")[1];
    if (artwork && await fileExists(path) && await readFile(path, "utf8") === stringifyToml(draft))
      await installPulledFile(path, Buffer.from(stringifyToml({ ...draft, artwork })), false);
    else await writeDraft(path, { ...draft, artwork });
  }
  try {
    const [file] = await preflightMetadata([{ path, showId, kind: "show" }]);
    show = showSchema.parse(parseToml(new TextDecoder().decode(file.bytes)));
    records.set(showId, {toml: Buffer.from(file.bytes).toString(), sha256: digest(Buffer.from(canonicalToml(show))), local_sha256: digest(Buffer.from(file.bytes))});
    if (show.publish !== false) issue(plan.toml, "Set publish = false until upload verification succeeds");
    if (show.timezone !== plan.timezone) issue(plan.toml, "Restore the import timezone");
    if (plan.cover && showId + "/" + show.artwork !== plan.cover.path) issue(plan.toml, "Set artwork to " + plan.cover.path.split("/")[1]);
    for (const problem of checkShowReadiness(show, cover)) issue(plan.toml + ":" + problem.path, problem.message,undefined,"error",problem.code);
  } catch (error) { metadataError(plan.toml, error); }

  for (const item of plan.items) {
    const original = feed.episodes[item.position - 1];
    for (const notice of original.notices) issue(item.toml + ":" + notice.path, notice.message, item, notice.severity, notice.code);
    for (const warning of original.warnings) issue(item.toml, warning, item, "warning","rss_conversion");
    for (const error of original.errors) issue(item.toml, error, item);
    const path = join(root, item.toml);
    if (preparing) await mkdir(join(showDir, item.episode_id), { recursive: true });
    const image = absolute(original.cover);
    // Wait for the Show digest before assigning an override, including across retries.
    const custom = plan.cover && image && image !== absolute(feed.cover) && !(item.same_cover && item.same_cover===plan.cover?.sha256)
      ? await media(item,image,inspectCover,f=>f.mime==="image/png"?"cover.png":"cover.jpg","cover") : undefined;
    if (custom) coverFiles.set(item.episode_id,custom);
    const artwork = item.cover?.path.split("/").at(-1);
    if (preparing) {
      const draft = {schema_version:1,id:item.episode_id,show_id:showId,...original.metadata};
      if (artwork && await fileExists(path) && await readFile(path,"utf8")===stringifyToml(draft))
        await installPulledFile(path,Buffer.from(stringifyToml({...draft,artwork})),false);
      else await writeDraft(path,{...draft,artwork});
    }
    const audio = await media(item, original.audio, inspectAudio, f => audioFilename(f.mime));
    try {
      const [file] = await preflightMetadata([{ path, showId, episodeId: item.episode_id, kind: "episode" }]);
      const episode = episodeSchema.parse(parseToml(new TextDecoder().decode(file.bytes)));
      records.set(item.episode_id, {toml: Buffer.from(file.bytes).toString(), sha256: digest(Buffer.from(canonicalToml(episode))), local_sha256: digest(Buffer.from(file.bytes))});
      if (audio) audioFiles.set(item.episode_id, audio);
      if (episode.artwork !== artwork) issue(item.toml+":artwork","Restore the imported artwork selection",item);
      if (episode.publish !== true) issue(item.toml, "Imported Episodes must have publish = true", item);
      if (episode.timezone !== plan.timezone) issue(item.toml, "Restore the import timezone", item);
      const readiness = checkEpisodeReadiness(episode, show, audio && { ...audio, durationMs: audio.duration_ms }, {cover:custom});
      for (const problem of readiness)
        issue(item.toml + ":" + problem.path, problem.message, item,"error",problem.code);
      if (episode.published_at && episode.timezone === plan.timezone && !readiness.some(p => p.path === "published_at")) {
        const instant = resolvePublicationTime(episode.published_at, plan.timezone);
        const saved = original.metadata.published_at;
        if (instant > Date.now()) issue(item.toml, "Future publication times cannot be imported", item);
        if (saved && instant !== resolvePublicationTime(saved, plan.timezone)) issue(item.toml, "Restore the original publication instant", item);
      }
    } catch (error) { metadataError(item.toml, error, item); }
  }
  for (const finding of issues) if (finding.position)
    finding.episode_number=feed.episodes[finding.position-1]?.metadata.episode_number;
  return { records, audioFiles, coverFiles, cover, plan, issues, total_bytes: downloads.used, exit_code: failedDownload ? 1 : issues.some(i => i.severity === "error") ? 2 : 0 };
}

export async function importCommand(source: string | undefined, targetOrOptions?: string | Options, maybeOptions?: Options) {
  const target = typeof targetOrOptions === "string" ? targetOrOptions : undefined;
  const options: Options = (targetOrOptions && typeof targetOrOptions === "object" ? targetOrOptions : maybeOptions) ?? {};
  if (source === "verify") {
    if (options.timezone || options.maxDownloadBytes) {
      const msg = "Download options cannot be used with import verify";
      process.exitCode = 2;
      if (options.json) console.log(JSON.stringify({ version: 1, stage: "import.verify", passed: false, issues: [{ severity: "error", code: "invalid_options", message: msg }], exit_code: 2 }));
      else console.error(msg);
      return;
    }
    return verifyImportCommand(target, options);
  }
  if (target !== undefined) {
    const msg = `Unexpected argument: ${target}`;
    process.exitCode = 2;
    if (options.json) console.log(JSON.stringify({ version: 1, stage: source === "upload" ? "import.upload" : "import", issues: [{ severity: "error", code: "invalid_options", path: "", message: msg }], exit_code: 2 }));
    else console.error(msg);
    return;
  }
  if (options.old || options.new || options.sample) {
    const msg = "--old, --new, and --sample can only be used with castloop import verify";
    process.exitCode = 2;
    if (options.json) console.log(JSON.stringify({ version: 1, stage: source === "upload" ? "import.upload" : "import", issues: [{ severity: "error", code: "invalid_options", path: "", message: msg }], exit_code: 2 }));
    else console.error(msg);
    return;
  }
  if (source === "upload") {
    if (options.workspace) {
      try { await linkWorkspaceConfig(process.cwd(), options.workspace); }
      catch (error) {
        const msg = message(error);
        const code = error instanceof UsageError ? 2 : 1;
        process.exitCode = code;
        if (options.json) console.log(JSON.stringify({ version: 1, stage: "import.upload", issues: [{ severity: "error", code: "workspace_link_failed", path: ".castloop/config.toml", message: msg }], exit_code: code }));
        else console.error(msg);
        return;
      }
    }
    return uploadImport(process.cwd(), options);
  }
  const stage = source === undefined ? "check.local" : "import";
  const issues:Issue[]=[];
  let result;
  try {
    if (options.workspace && source !== undefined) await linkWorkspaceConfig(process.cwd(), options.workspace);
    result = await prepareImport(process.cwd(),source,options,undefined,issues);
  }
  catch (error) {
    issues.push({severity:"error",code:"import_failed",path:".castloop/import",message:message(error)});
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
  const exit_code=result?.exit_code ?? Number(process.exitCode);
  const next_action=exit_code ? "Correct the errors and retry import in the same workspace unless the source changed." : null;
  process.exitCode=exit_code;
  if (options.json) console.log(JSON.stringify({version:1,stage,show_id:result?.plan.show_id,total:result?.plan.items.length ?? null,
    total_bytes:result?.total_bytes,issues,summary:summary(issues),next_action,exit_code}));
  else {
    if (result) console.log(stage,result.plan.show_id,result.plan.items.length,"Episodes",result.total_bytes,"bytes");
    reportIssues(issues,options.verbose);
    console.log(next_action ?? "Local validation passed. No data uploaded.");
  }
}
