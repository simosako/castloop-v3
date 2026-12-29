import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MANAGEMENT_PROTOCOL, MAX_TOML_BYTES, metadataV4Schema, canonicalToml, newGuid, episodeIdPattern, episodeSchema, newId, parseToml, showIdPattern, showSchema, stringifyToml, type MutationV4 as Operation } from "@castloop/domain";
import { collectSnapshot, operationBody } from "./api";
import { UsageError } from "./errors";
import { decidePull, installPulledFile, reservedDraftIds } from "./workspace";

export interface MetadataFile { path: string; kind: "show" | "episode"; showId: string; episodeId?: string }
export interface CheckedMetadata extends MetadataFile { bytes: Uint8Array }
type MetadataProblem = { file: string; path: string; code: string; message: string };
export class MetadataPreflightError extends Error {
  constructor(readonly problems: MetadataProblem[]) {
    super(problems.map(p => [p.file, p.path, p.message].filter(Boolean).join(": ")).join("\n"));
  }
}

/** Preflight every targeted file before any caller begins uploading. */
export async function preflightMetadata(files: MetadataFile[]): Promise<CheckedMetadata[]> {
  const checked: CheckedMetadata[] = [];
  const errors: MetadataProblem[] = [];
  for (const file of files) {
    try {
      if (!showIdPattern.test(file.showId)) throw new Error("Invalid show ID");
      const bytes = await readFile(file.path);
      if (bytes.length > MAX_TOML_BYTES) throw new Error("TOML exceeds 256 KiB");
      const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const parsed = parseToml(source);
      const result = (file.kind === "show" ? showSchema : episodeSchema).safeParse(parsed);
      if (!result.success) {
        for (const issue of result.error.issues) {
          errors.push({ file: file.path, path: issue.path.join("."), code: issue.code, message: issue.message });
        }
        continue;
      }
      const metadata = result.data;
      canonicalToml(metadata);
      if ("show_id" in metadata) {
        if (!file.episodeId || !episodeIdPattern.test(file.episodeId)) throw new Error("Invalid episode ID");
        if (metadata.id !== file.episodeId || metadata.show_id !== file.showId) throw new Error("Episode identity does not match its path");
      } else if (metadata.id !== file.showId) throw new Error("Show ID does not match its path");
      checked.push({ ...file, bytes });
    } catch (error) {
      errors.push({ file: file.path, path: "", code: "import_invalid", message: error instanceof Error ? error.message : String(error) });
    }
  }
  if (errors.length) throw new MetadataPreflightError(errors);
  return checked;
}

export interface TimezoneNormalization { original: Uint8Array; normalized: Uint8Array; insertedTimezone: string | null }

/** Prepare a preview; existing episode timezone takes precedence over the show default. */
export function prepareTimezoneNormalization(source: Uint8Array, showTimezone?: string, previousTimezone?: string): TimezoneNormalization {
  if (source.byteLength > MAX_TOML_BYTES) throw new Error("TOML exceeds 256 KiB");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(source);
  const parsed = parseToml(text);
  const episode = episodeSchema.parse(parsed);
  const timezone = previousTimezone || showTimezone;
  if (episode.timezone !== undefined || !timezone) return { original: source, normalized: source, insertedTimezone: null };
  const normalized = new TextEncoder().encode(stringifyToml({ ...parsed, timezone }));
  if (normalized.byteLength > MAX_TOML_BYTES) throw new Error("Normalized TOML exceeds 256 KiB");
  return { original: source, normalized, insertedTimezone: timezone };
}

/** Apply a preview only after preserving the exact original source as a backup. */
export async function applyTimezoneNormalization(path: string, preview: TimezoneNormalization): Promise<string | null> {
  if (!preview.insertedTimezone) return null;
  const current = await readFile(path);
  if (!current.equals(Buffer.from(preview.original))) throw new Error("Episode TOML changed after normalization preview");
  return installPulledFile(path, preview.normalized, true);
}

interface ReidentificationJournal {
  version: 1; kind: "show" | "episode"; showId: string; oldId: string; newId: string;
  files: { relative: string; original: string; replacement: string }[];
}
const journalPath = (root: string) => join(root, ".castloop", "reidentify.json");

export async function hasInterruptedReidentification(root: string): Promise<boolean> {
  try { await lstat(journalPath(root)); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function saveReidentification(root: string, journal: ReidentificationJournal): Promise<void> {
  const destination = journalPath(root), temporary = `${destination}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(journal), { flag: "wx", mode: 0o600 });
    await link(temporary, destination); // Never overwrite an unresolved move.
  } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
}

/** Restore a move interrupted before completion, without overwriting later edits. */
export async function recoverReidentification(root: string): Promise<{ oldId: string; newId: string } | null> {
  let bytes: Buffer;
  try { bytes = await readFile(journalPath(root)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  const j = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as ReidentificationJournal;
  if (j.version !== 1 || !showIdPattern.test(j.showId) || !Array.isArray(j.files) || !j.files.length ||
      (j.kind === "show" ? !showIdPattern.test(j.oldId) || !showIdPattern.test(j.newId) || j.showId !== j.oldId :
       j.kind === "episode" ? !episodeIdPattern.test(j.oldId) || !episodeIdPattern.test(j.newId) : true) || j.oldId === j.newId) throw new Error("Invalid ID-change recovery record; inspect .castloop/reidentify.json");
  const parent = j.kind === "show" ? root : join(root, j.showId), oldDir = join(parent, j.oldId), newDir = join(parent, j.newId);
  const exists = async (path: string) => { try { return (await lstat(path)).isDirectory(); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; } };
  const oldExists = await exists(oldDir), newExists = await exists(newDir);
  if (oldExists && !newExists) { await unlink(journalPath(root)); return { oldId: j.oldId, newId: j.newId }; }
  if (oldExists || !newExists) throw new Error("ID-change recovery found unexpected directories; inspect .castloop/reidentify.json");
  const seen = new Set<string>();
  const entries = await Promise.all(j.files.map(async file => {
    if (!file || typeof file.relative !== "string" || typeof file.original !== "string" || typeof file.replacement !== "string" ||
        !(file.relative === (j.kind === "show" ? "show.toml" : "episode.toml") || (j.kind === "show" && /^e-[0-9abcdefghjkmnpqrstvwxyz]{8}[\\/]episode\.toml$/.test(file.relative))) || seen.has(file.relative)) throw new Error("Invalid ID-change recovery file");
    seen.add(file.relative);
    const original = Buffer.from(file.original, "base64"), replacement = Buffer.from(file.replacement, "base64");
    if (original.length > MAX_TOML_BYTES || replacement.length > MAX_TOML_BYTES || original.toString("base64") !== file.original || replacement.toString("base64") !== file.replacement) throw new Error("Invalid ID-change recovery contents");
    const path = join(newDir, file.relative), current = await readFile(path);
    if (!current.equals(original) && !current.equals(replacement)) throw new Error(`ID-change recovery stopped because ${path} was edited; inspect the recovery record`);
    return { path, current, original };
  }));
  for (const entry of entries) if (!entry.current.equals(entry.original)) await installPulledFile(entry.path, entry.original, false);
  await rename(newDir, oldDir);
  await unlink(journalPath(root));
  return { oldId: j.oldId, newId: j.newId };
}

/** Move an unaccepted Episode draft, preserving all local files and the original TOML. */
export async function reidentifyEpisodeDraft(root: string, showId: string, episodeId: string, expected: Uint8Array): Promise<{ episodeId: string; path: string; bytes: Uint8Array; backup: string }> {
  if (!showIdPattern.test(showId) || !episodeIdPattern.test(episodeId)) throw new Error("Invalid draft identity");
  const dir = join(root, showId, episodeId), path = join(dir, "episode.toml");
  const current = await readFile(path);
  if (!current.equals(Buffer.from(expected))) throw new Error("Episode TOML changed after push preflight");
  const parsed = parseToml(new TextDecoder("utf-8", { fatal: true }).decode(current));
  const episode = episodeSchema.parse(parsed);
  if (episode.id !== episodeId || episode.show_id !== showId) throw new Error("Episode identity does not match its path");
  const reserved = await reservedDraftIds(root, showId);
  for (let attempt = 0; attempt < 10; attempt++) {
    const next = newId("episode"), target = join(root, showId, next);
    if (reserved.has(next)) continue;
    try { await mkdir(target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
    // The workspace is operated by one CLI at a time. Reserve and then move the
    // directory so MP3 and other local files do not need to be copied.
    await rmdir(target);
    const bytes = new TextEncoder().encode(stringifyToml({ ...parsed, id: next }));
    if (bytes.length > MAX_TOML_BYTES) throw new Error("Reidentified TOML exceeds 256 KiB");
    await saveReidentification(root, { version: 1, kind: "episode", showId, oldId: episodeId, newId: next,
      files: [{ relative: "episode.toml", original: current.toString("base64"), replacement: Buffer.from(bytes).toString("base64") }] });
    const newPath = join(target, "episode.toml");
    try {
      await rename(dir, target);
      if (!(await readFile(newPath)).equals(current)) throw new Error("Episode TOML changed while moving the draft");
      const backup = await installPulledFile(newPath, bytes, true);
      if (!backup) throw new Error("Could not preserve original TOML");
      await unlink(journalPath(root));
      return { episodeId: next, path: newPath, bytes, backup };
    } catch (error) {
      try { await recoverReidentification(root); }
      catch { throw new Error(`Could not finish or roll back Episode ID change; inspect ${target} and .castloop/reidentify.json: ${error instanceof Error ? error.message : String(error)}`); }
      throw error;
    }
  }
  throw new Error("Could not allocate an unused episode ID");
}

/** Reidentify a wholly new Show and its Episode TOML, retaining media and backups. */
export async function reidentifyShowDraft(root: string, showId: string, expectedShow: Uint8Array, expectedEpisodes: { episodeId: string; bytes: Uint8Array }[]): Promise<{ showId: string; show: Uint8Array; episodes: { episodeId: string; bytes: Uint8Array }[]; backups: string[] }> {
  if (!showIdPattern.test(showId) || expectedEpisodes.some(item => !episodeIdPattern.test(item.episodeId)) || new Set(expectedEpisodes.map(item => item.episodeId)).size !== expectedEpisodes.length) throw new Error("Invalid draft identity");
  const dir = join(root, showId);
  const files = [{ relative: "show.toml", expected: expectedShow, episodeId: null as string | null }, ...expectedEpisodes.map(item => ({ relative: join(item.episodeId, "episode.toml"), expected: item.bytes, episodeId: item.episodeId }))];
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && episodeIdPattern.test(entry.name) && await readOptional(join(dir, entry.name, "episode.toml")) !== null) found.push(entry.name);
  }
  if (found.length !== expectedEpisodes.length || found.some(id => !expectedEpisodes.some(item => item.episodeId === id))) throw new Error("Episode drafts changed after push preflight");
  const parsed = await Promise.all(files.map(async file => {
    const current = await readFile(join(dir, file.relative));
    if (!current.equals(Buffer.from(file.expected))) throw new Error(`${file.relative} changed after push preflight`);
    const raw = parseToml(new TextDecoder("utf-8", { fatal: true }).decode(current));
    if (file.episodeId) {
      const episode = episodeSchema.parse(raw);
      if (episode.id !== file.episodeId || episode.show_id !== showId) throw new Error("Episode identity does not match its path");
    } else if (showSchema.parse(raw).id !== showId) throw new Error("Show identity does not match its path");
    return raw;
  }));
  const reserved = await reservedDraftIds(root);
  for (let attempt = 0; attempt < 10; attempt++) {
    const next = newId("show"), target = join(root, next);
    if (reserved.has(next)) continue;
    try { await mkdir(target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
    await rmdir(target);
    const replacements = parsed.map((raw, i) => new TextEncoder().encode(stringifyToml({ ...raw, ...(files[i]!.episodeId ? { show_id: next } : { id: next }) })));
    if (replacements.some(bytes => bytes.length > MAX_TOML_BYTES)) throw new Error("Reidentified TOML exceeds 256 KiB");
    await saveReidentification(root, { version: 1, kind: "show", showId, oldId: showId, newId: next,
      files: files.map((file, i) => ({ relative: file.relative, original: Buffer.from(file.expected).toString("base64"), replacement: Buffer.from(replacements[i]!).toString("base64") })) });
    const backups: string[] = [];
    try {
      await rename(dir, target);
      for (let i = 0; i < files.length; i++) {
        const path = join(target, files[i]!.relative);
        if (!(await readFile(path)).equals(Buffer.from(files[i]!.expected))) throw new Error(`${files[i]!.relative} changed while moving the draft`);
        const backup = await installPulledFile(path, replacements[i]!, true);
        if (!backup) throw new Error("Could not preserve original TOML");
        backups.push(backup);
      }
      await unlink(journalPath(root));
      return { showId: next, show: replacements[0]!, episodes: files.slice(1).map((file, i) => ({ episodeId: file.episodeId!, bytes: replacements[i + 1]! })), backups };
    } catch (error) {
      try { await recoverReidentification(root); }
      catch { throw new Error(`Could not finish or roll back Show ID change; inspect ${target} and .castloop/reidentify.json: ${error instanceof Error ? error.message : String(error)}`); }
      throw error;
    }
  }
  throw new Error("Could not allocate an unused show ID");
}

export interface FileBaseline { sha256: string; local_sha256?: string; deleted: boolean }
export interface ShowBaseline { revision: number; files: Record<string, FileBaseline> }
interface WorkspaceState { version: 1; shows: Record<string, ShowBaseline> }
interface PullDependencies {
  getPage(cursor?: string): Promise<unknown>;

}
function digest(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
async function readOptional(path: string): Promise<Buffer | null> {
  try { return await readFile(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function parseState(value: unknown): WorkspaceState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace state");
  const state = value as Record<string, unknown>;
  if (state.version !== 1 || !state.shows || typeof state.shows !== "object" || Array.isArray(state.shows)) throw new Error("Invalid workspace state");
  for (const [id, value] of Object.entries(state.shows)) {
    if (!showIdPattern.test(id) || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace show state");
    const show = value as Record<string, unknown>;
    if (!Number.isSafeInteger(show.revision) || (show.revision as number) < 0 || !show.files || typeof show.files !== "object" || Array.isArray(show.files)) throw new Error("Invalid workspace show state");
    for (const [path, item] of Object.entries(show.files)) {
      if (!(path === "show.toml" || /^e-[0-9abcdefghjkmnpqrstvwxyz]{8}\/episode\.toml$/.test(path)) || !item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid workspace file state");
      const file = item as Record<string, unknown>;
      if (file.local_sha256 !== undefined && (typeof file.local_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.local_sha256))) throw new Error("Invalid local baseline");
      if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256) || typeof file.deleted !== "boolean" || file.ref !== undefined) throw new Error("Invalid workspace file state");
    }
  }
  return state as unknown as WorkspaceState;
}

export interface ShowPushPlan { showId: string; baseline: ShowBaseline | undefined; show: CheckedMetadata | null; showSource: CheckedMetadata | null; episodes: CheckedMetadata[] }

export interface PreparedEpisode {
  file: CheckedMetadata;
  baseline: FileBaseline | undefined;
  preview: TimezoneNormalization;
  at: number | null;
}

/** Preflight the exact encoded request before local rewrites. */
export function prepareMetadataBatch(plan: ShowPushPlan,
  episodes: PreparedEpisode[],
  confirmed: boolean, force: boolean) {
  const operationId = crypto.randomUUID();
  const show = plan.show && {
    ...(plan.baseline ? { mode: "update", original_sha256: plan.baseline.files["show.toml"]!.sha256 } : { mode: "create" }),
    toml: new TextDecoder().decode(plan.show.bytes),
  };
  const edits = episodes.map(({ file, baseline, preview, at }) => {
    const episode_id = file.episodeId!;
    const toml = new TextDecoder().decode(preview.normalized);
    return baseline ? { mode: "update", episode_id, toml, original_sha256: baseline.sha256,
      intent: at === null ? "edit" : "schedule", proposed_at_ms: at, ...(at !== null && force ? { confirm_withdrawal: true } : {}) }
      : { mode: "create", episode_id, toml, guid: newGuid() };
  });
  const operation = { protocol_version: MANAGEMENT_PROTOCOL, operation_id: operationId,
    expected_revision: plan.baseline?.revision ?? 0, action: "metadata.batch",
    payload: { ...(show ? { show } : {}), episodes: edits, ...(confirmed ? { confirm_show_stop: true } : {}) } } as const;
  if (Buffer.byteLength(JSON.stringify(operation))>1024*1024) {
    const paths = [plan.show?.path,...episodes.map(e=>e.file.path)].filter(Boolean);
    throw new UsageError("Metadata request exceeds 1 MiB. Reduce changed files: "+paths.join(", "));
  }
  return metadataV4Schema.parse(operation);
}

/** Preflight every targeted TOML before returning any upload plan. */
export async function planMetadataPush(root: string, onlyShow?: string): Promise<ShowPushPlan[]> {
  if (onlyShow !== undefined && !showIdPattern.test(onlyShow)) throw new UsageError("Invalid show ID");
  const state = parseState(JSON.parse(await readFile(join(root, ".castloop", "state.json"), "utf8")));
  let activeImportShowId: string | null = null;
  try {
    const raw = JSON.parse(await readFile(join(root, ".castloop", "import", "inventory.json"), "utf8")) as { show_id?: unknown };
    if (typeof raw?.show_id === "string" && showIdPattern.test(raw.show_id) && !state.shows[raw.show_id]) {
      activeImportShowId = raw.show_id;
    }
  } catch { /* No active import inventory. */ }
  if (activeImportShowId && onlyShow === activeImportShowId) {
    throw new UsageError(`Show ${activeImportShowId} is an in-progress import; run castloop import upload instead of castloop push`);
  }
  const ids = onlyShow
    ? [onlyShow]
    : (await readdir(root, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && showIdPattern.test(entry.name) && entry.name !== activeImportShowId)
        .map(entry => entry.name)
        .sort();
  const files: MetadataFile[] = [];
  for (const showId of ids) {
    const showDir = join(root, showId);
    let entries;
    try { entries = await readdir(showDir, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && !onlyShow) continue; throw error; }
    if (entries.some(entry => entry.isFile() && entry.name === "show.toml")) files.push({ kind: "show", showId, path: join(showDir, "show.toml") });
    for (const entry of entries) {
      if (!entry.isDirectory() || !episodeIdPattern.test(entry.name)) continue;
      const path = join(showDir, entry.name, "episode.toml");
      if (await readOptional(path) !== null) files.push({ kind: "episode", showId, episodeId: entry.name, path });
    }
  }
  const checked = await preflightMetadata(files);
  const plans: ShowPushPlan[] = [];
  for (const showId of ids) {
    const baseline = state.shows[showId];
    const changed = checked.filter(file => {
      const prior = baseline?.files[file.kind === "show" ? "show.toml" : `${file.episodeId}/episode.toml`];
      return file.showId === showId && digest(file.bytes) !== (prior?.local_sha256 ?? prior?.sha256);
    });
    const show = changed.find(file => file.kind === "show") ?? null;
    if (show && baseline?.files["show.toml"]?.deleted) throw new Error(`${showId}: a deleted show cannot be recreated with push`);
    const episodes = changed.filter(file => file.kind === "episode");
    for (const episode of episodes) if (baseline?.files[`${episode.episodeId}/episode.toml`]?.deleted) throw new Error(`${showId}/${episode.episodeId}: a deleted episode cannot be recreated with push`);
    const showSource = checked.find(file => file.showId === showId && file.kind === "show") ?? null;
    plans.push({ showId, baseline, show, showSource, episodes });
  }
  return plans;
}

/** Pull one consistent metadata snapshot; media bodies are never downloaded. */
export async function pullShow(root: string, showId: string, deps: PullDependencies): Promise<{ revision: number; backups: string[]; tombstones: string[] }> {
  const statePath = join(root, ".castloop", "state.json");
  const state = parseState(JSON.parse(await readFile(statePath, "utf8")));
  const snapshot = await collectSnapshot(showId, deps.getPage);
  const previous = state.shows[showId];
  const downloads = snapshot.entries.map(entry=>{
    const relative = entry.episode_id ? entry.episode_id+"/episode.toml" : "show.toml";
    if (entry.deleted || snapshot.entries[0]!.deleted)
      return {relative,deleted:true,bytes:null,sha256:previous?.files[relative]?.sha256 ?? "0".repeat(64)};
    const bytes = Buffer.from(entry.toml);
    if (digest(bytes)!==entry.sha256) throw new Error(relative+": object digest mismatch");
    const raw = parseToml(entry.toml);
    if (entry.episode_id) {
      const episode = episodeSchema.parse(raw);
      if (episode.id!==entry.episode_id || episode.show_id!==showId) throw new Error(relative+": episode identity mismatch");
    } else if (showSchema.parse(raw).id!==showId) throw new Error(relative+": show identity mismatch");
    return {relative,deleted:false,bytes,sha256:entry.sha256};
  });

  const files = await Promise.all(downloads.map(async entry => {
    const path = join(root, showId, entry.relative);
    const local = await readOptional(path);
    const prior = previous?.files[entry.relative];
    const decision = decidePull(prior?.sha256 ?? null, local ? digest(local) : null, entry.bytes ? entry.sha256 : null, prior?.local_sha256);
    return { ...entry, path, local, decision, temporary: `${path}.${crypto.randomUUID()}.tmp` };
  }));
  const backups: string[] = [];
  const staged: string[] = [];
  try {
    for (const file of files) {
      if (file.decision !== "install" && file.decision !== "backup-and-install") continue;
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.temporary, file.bytes!, { flag: "wx" });
      staged.push(file.temporary);
    }
    for (const file of files) {
      if (file.decision !== "backup-and-install") continue;
      let saved = false;
      for (let n = 0; n < 1000; n++) {
        const path = `${file.path}.bak${n ? `.${n}` : ""}`;
        try { await copyFile(file.path, path, constants.COPYFILE_EXCL); backups.push(path); saved = true; break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      }
      if (!saved) throw new Error(`Could not back up ${file.path}`);
    }
    // Never install a snapshot over edits made while fetching or backing up.
    for (const file of files) {
      if (file.decision !== "install" && file.decision !== "backup-and-install") continue;
      const now = await readOptional(file.path);
      if ((file.local === null) !== (now === null) || (file.local && now && !file.local.equals(now))) throw new Error(`${file.path}: local file changed during pull; run pull again`);
    }
    for (const file of files) {
      if (file.decision === "install" || file.decision === "backup-and-install") await rename(file.temporary, file.path);
    }
    const nextFiles = { ...(previous?.files ?? {}) };
    for (const file of files) {
      const prior = previous?.files[file.relative];
      // Keeping a dirty file must never mark its unsent bytes as synchronized.
      const local_sha256 = file.decision === "keep" && file.local && digest(file.local) !== file.sha256
        ? prior?.local_sha256 ?? prior?.sha256 : file.sha256;
      nextFiles[file.relative] = { sha256: file.sha256, local_sha256, deleted: file.deleted };
    }
    state.shows[showId] = { revision: snapshot.revision, files: nextFiles };
    const stateTemp = `${statePath}.${crypto.randomUUID()}.tmp`;
    staged.push(stateTemp);
    await writeFile(stateTemp, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx" });
    await rename(stateTemp, statePath);
  } finally {
    for (const path of staged) await unlink(path).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
  }
  return { revision: snapshot.revision, backups, tombstones: files.filter(file => file.deleted).map(file => file.relative) };
}

/** Advance the local baseline only after a structurally valid acceptance response. */
export async function recordAcceptedOperation(root: string, showId: string, operation: Operation, acceptedRevision: number, targets: {episode_id:string|null;sha256:string}[] = [], refreshed=false): Promise<boolean> {
  const guarded = operation.action==="metadata.batch" || !!(operation.action==="cover.set" && operation.payload.episode_id);
  if (!showIdPattern.test(showId) || !Number.isSafeInteger(acceptedRevision) ||
    (guarded ? acceptedRevision < operation.expected_revision : acceptedRevision !== operation.expected_revision + 1)) throw new Error("Accepted operation identity or revision is invalid");

  const path = join(root, ".castloop", "state.json");
  const state = parseState(JSON.parse(await readFile(path, "utf8")));
  const old = state.shows[showId];
  // An operation based on a fresh remote snapshot must not make an older local
  // TOML baseline look current. The administrator must pull that snapshot first.
  if (old && old.revision > acceptedRevision) return false;
  if (!guarded && old && old.revision === acceptedRevision) return true;
  if (!guarded && (old?.revision ?? 0) !== operation.expected_revision) return false;
  const files = { ...(old?.files ?? {}) };
  if (operation.action === "metadata.batch") {
    const edits = operation.payload;
    const record = (id:string|null,toml:string) => {
      const sha256 = targets.find(item=>item.episode_id===id)?.sha256;
      if (!sha256) throw new Error("Missing confirmed metadata hash");
      files[id ? id+"/episode.toml" : "show.toml"] = {sha256,
        local_sha256:refreshed ? sha256 : digest(Buffer.from(toml)),deleted:false};
    };
    if (edits.show) record(null,edits.show.toml);
    for (const item of edits.episodes) record(item.episode_id,item.toml);
  } else if (operation.action === "cover.set" && operation.payload.episode_id && refreshed) {
    const sha256 = targets.find(t=>t.episode_id===operation.payload.episode_id)?.sha256;
    if (!sha256) throw Error("Missing confirmed Episode hash");
    files[operation.payload.episode_id+"/episode.toml"] = {sha256,local_sha256:sha256,deleted:false};
  } else if (operation.action === "episode.delete") {
    const key = `${operation.payload.episode_id}/episode.toml`;
    if (files[key]) files[key] = { ...files[key], deleted: true };
  } else if (operation.action === "show.delete") {
    for (const [key, file] of Object.entries(files)) files[key] = { ...file, deleted: true };
  }
  const contiguous = (old?.revision ?? 0) + 1 === acceptedRevision;
  state.shows[showId] = { revision: contiguous ? acceptedRevision : old?.revision ?? 0, files };
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: "wx" });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }); }
  return true;
}

export async function localObservation(root: string, showId: string, relative: string) {
  const bytes = await readOptional(join(root, showId, relative));
  const state = parseState(JSON.parse(await readFile(join(root, ".castloop", "state.json"), "utf8")));
  const prior = state.shows[showId]?.files[relative];
  return { local: bytes ? digest(bytes) : null, baseline: prior?.local_sha256 ?? prior?.sha256 };
}

/** Write the temporary file before the last local check. Keep the final check and rename adjacent. */
export async function refreshTarget(path: string, initial: string, contents: string, expected: string, replace = rename) {
  const bytes = Buffer.from(contents);
  if (digest(bytes) !== expected) return false;
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  const original = await readOptional(path);
  if (!original) return false;
  if (original.equals(bytes)) return true;
  if (digest(original) !== initial) return false;
  await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
  try {
    const current = await readOptional(path);
    if (!current) return false;
    if (current.equals(bytes)) return true;
    if (digest(current) !== initial) return false;
    await replace(temp, path);
    return true;
  } finally { await unlink(temp).catch(error => { if (error.code !== "ENOENT") throw error; }); }
}

export async function saveImportBaseline(root: string, id: string, baseline: ShowBaseline) {
  const path = join(root, ".castloop", "state.json");
  const state = parseState(JSON.parse(await readFile(path, "utf8")));
  if ((state.shows[id]?.revision ?? 0) > baseline.revision) throw Error("Local Show baseline advanced during verification");
  state.shows[id] = baseline;
  await installPulledFile(path, Buffer.from(JSON.stringify(state)), false);
}
