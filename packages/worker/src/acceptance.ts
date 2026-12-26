import { largePublication } from "./candidate";
import { MANAGEMENT_PROTOCOL, MAX_REQUEST_BYTES, checkEpisodeReadiness, checkShowReadiness, configuredHttpsOrigin, metadataResultV4Schema,
  mutationV4Schema, operationFingerprint, parseMetadata, resolveRelease, showIdPattern,
  type Episode, type EpisodeStatus, type MutationV4, type ReadinessIssue, type Show } from "@castloop/domain";
import { inspectUpload, registerUpload, selectedAsset } from "./assets";
import { ensureShowPlaceholder } from "./objects";
import { checkEpisodeCreations, checkSerialTransition, MissingConsent, releaseDecision, selectTarget,
  UncertainReplay, ValidationFailure } from "./show";
import { CreationCollision, IdentityConflict, RevisionConflict, type MutationIssue } from "./storage";
import { insertEpisodeVersion, insertShowVersion, prepareVersion, selectedEpisode, selectedShow } from "./versions";

type Result = ReturnType<typeof metadataResultV4Schema.parse>;
type Receipt = { fingerprint: string; response: Result };
type Control = { show_id: string; revision: number; deleted: number; last_receipt: string | null };
type Previous = NonNullable<ReturnType<typeof selectedEpisode>>;
type EpisodeChange = Awaited<ReturnType<typeof prepareVersion<Episode>>> & {
  cover: string | null;
  previous: Previous | null; instantMs: number | null; guid: string; isPermaLink: boolean;
};

function control(sql: SqlStorage, showId: string) {
  const row = sql.exec<Control>("SELECT show_id,revision,deleted,last_receipt FROM show_control").toArray()[0];
  if (row && row.show_id !== showId) throw new IdentityConflict("Show identity mismatch");
  return row;
}

function lookup(row: Control | undefined, request: MutationV4, fingerprint: string): Result | null {
  if (!row?.last_receipt) return null;
  const receipt: Receipt = JSON.parse(row.last_receipt);
  if (receipt.response.operation_id !== request.operation_id) return null;
  if (receipt.fingerprint !== fingerprint) throw new IdentityConflict("Operation ID reused with different input");
  return { ...receipt.response, acceptance: "already_accepted" };
}

function guard(previous: { sha256: string } | null, hash: string, id: string) {
  if (!previous || previous.sha256 !== hash) throw new RevisionConflict(`${id} changed. Pull before editing.`);
}

function issuesFor(prefix: string, errors: ReadinessIssue[]): MutationIssue[] {
  return errors.map(error => ({ code: "publication_invalid", severity: "error", message: error.message, path: prefix + error.path }));
}

function currentEpisode(sql: SqlStorage, id: string) {
  const row = sql.exec("SELECT deleted FROM episodes WHERE episode_id=?", id).toArray()[0];
  const previous = selectedEpisode(sql, id, "current");
  if (!row || row.deleted || !previous) throw new IdentityConflict("Episode does not exist or is deleted");
  return previous;
}

async function prepareInput<T extends Show | Episode>(metadata:T,asset:string|null) {
  try { return await prepareVersion(metadata,asset); }
  catch (error) {
    if (error instanceof Error && error.message==="Canonical TOML exceeds 256 KiB") throw new ValidationFailure(error.message);
    throw error;
  }
}

function parseInput(text:string, target: Parameters<typeof parseMetadata>[1]) {
  try { return parseMetadata(text,target); }
  catch (error) { throw new ValidationFailure(error instanceof Error ? error.message : "Invalid TOML"); }
}

/** Parse and hash outside the write transaction. Only new media needs R2 inspection. */
export async function prepareMutation(sql: SqlStorage, showId: string, op: MutationV4) {
  const batch = op.action === "metadata.batch" ? op.payload : null;
  const edit = batch?.show;
  const before = selectedShow(sql, "current");
  if (edit?.mode === "create" && before) throw new CreationCollision("Show ID is already in use", "show.id");
  if (edit?.mode !== "create" && !before) throw new IdentityConflict("Show does not exist");
  if (edit?.mode === "update") guard(before, edit.original_sha256, showId);
  const show = edit ? parseInput(edit.toml, { show_id: showId }) as Show : before!.metadata;
  const cover = selectedAsset(sql, showId, before?.asset ?? null);
  const showCover = op.action === "cover.set" && !op.payload.episode_id;
  if (showCover && op.payload.logical_name !== show.artwork)
    throw new ValidationFailure("Cover name must match the selected show artwork");
  const artwork = showCover ? op.payload.facts :
    cover?.kind === "cover" && cover.logical_name === show.artwork ? cover.facts : undefined;
  const issues = op.action === "episode.delete" || op.action === "show.delete" ? [] :
    issuesFor("show.", checkShowReadiness(show, artwork));
  const stop = !!before?.metadata.publish && !show.publish;
  const version = edit || showCover ? await prepareInput(show,
    showCover ? op.payload.cover.key : before?.asset ?? null) : null;
  const episodes: EpisodeChange[] = [];
  const changes = batch?.episodes ?? [];
  checkEpisodeCreations(sql, changes);
  for (const item of changes) {
    const id = item.episode_id;
    const previous = item.mode === "update" ? currentEpisode(sql, id) : null;
    if (item.mode === "update") guard(previous, item.original_sha256, id);
    const data = parseInput(item.toml, { show_id: showId, episode_id: id }) as Episode;
    data.timezone ??= previous?.metadata.timezone ?? show.timezone;
    let instantMs: number | null = null;
    try {
      instantMs = resolveRelease(data, show.timezone, previous ?
        { ...previous.metadata, instant_ms: previous.instantMs } : undefined).instant_ms;
    } catch (error) {
      // Invalid local times remain editable drafts. Readiness supplies the diagnostic below.
      if (!(error instanceof Error)) throw error;
    }
    const prepared = await prepareInput(data, previous?.asset ?? null);
    const selected = data.artwork ? item.artwork?.cover.key ?? previous?.cover ?? null : null;
    if (item.artwork && item.artwork.logical_name !== data.artwork)
      throw new ValidationFailure("Imported cover must match Episode artwork");
    if (data.artwork && !item.artwork) {
      const art = selectedAsset(sql,showId,selected);
      if (art?.kind !== "cover" || art.episode_id !== id || art.state !== "present" || art.logical_name !== data.artwork)
        throw new ValidationFailure("Unknown Episode artwork. Use episode upload-cover or episode update --clear-artwork.");
    }
    episodes.push({ ...prepared, cover:selected, previous, instantMs, guid: item.mode === "create" ? item.guid : previous!.guid,
      isPermaLink: item.mode === "create" ? !!item.imported?.is_permalink : previous!.isPermaLink });
  }
  if (op.action === "audio.set") {
    const previous = currentEpisode(sql, op.payload.episode_id);
    episodes.push({ ...previous, previous, asset: op.payload.audio.key });
  }
  if (op.action === "cover.set" && op.payload.episode_id) {
    const previous = currentEpisode(sql,op.payload.episode_id);
    const prepared = await prepareInput({...previous.metadata,artwork:op.payload.logical_name},previous.asset);
    episodes.push({...previous,...prepared,previous,cover:op.payload.cover.key});
  }
  const withdrawalOnly = episodes.length > 0 && episodes.every(item => item.previous?.metadata.publish && !item.metadata.publish);
  if (episodes.length && !withdrawalOnly && (issues.length || (edit && before && checkShowReadiness(before.metadata,
    cover?.kind === "cover" && cover.logical_name === before.metadata.artwork ? cover.facts : undefined).length)))
    throw new ValidationFailure("Repair the Show before updating Episodes");
  const showBlocked = !!show.publish && issues.length > 0 && !withdrawalOnly;
  const items = episodes.map((item,index) => {
    const staged = op.action === "cover.set" && op.payload.episode_id ? op.payload : changes[index]?.artwork;
    const art = staged ?? selectedAsset(sql,showId,item.cover);
    const facts = art?.facts.width !== undefined ? art.facts : undefined;
    const audio = op.action === "audio.set" ? { facts: op.payload.facts, ref: op.payload.audio, kind: "audio" } as const :
      selectedAsset(sql, showId, item.asset);
    const errors = checkEpisodeReadiness(item.metadata, show, audio?.kind === "audio" ?
      { size: audio.ref.size, mime: audio.facts.mime, durationMs: audio.facts.duration_ms } : undefined,
      { cover:facts, acceptedTimeMatches: item.instantMs !== null });
    issues.push(...issuesFor(`episodes.${item.metadata.id}.`, errors));
    return { ...item, ready: !errors.length && item.instantMs !== null };
  });
  return { before, show, version, stop, items, issues, blocked: showBlocked || items.some(item => item.metadata.publish && !item.ready) };
}

type Plan = Awaited<ReturnType<typeof prepareMutation>>;

function apply(sql: SqlStorage, op: MutationV4, plan: Plan, initialBase: string, object: R2Object | null,
  revision: number, acceptedAt: number): Result {
  const { show, before, version, stop, items, issues } = plan;
  const batch = op.action === "metadata.batch" ? op.payload : null;
  if (stop && !batch?.confirm_show_stop) throw new MissingConsent("Stopping an enabled Show requires confirmation");
  const targets: Result["targets"] = [];
  const stamp = { revision, acceptedAt };
  if (op.action === "audio.set" || op.action === "cover.set") {
    if (!object) throw new IdentityConflict("Upload not verified");
    registerUpload(sql, show.id, op, object, acceptedAt);
  }
  if (batch) {
    checkEpisodeCreations(sql, batch.episodes);
    checkSerialTransition(sql, before?.metadata ?? null, show, items.map(({ metadata: m }) => ({
      episode_id: m.id, title: m.title ?? null, publish: !!m.publish, episode_number: m.episode_number ?? null
    })));
  }
  let changed = false;
  if(op.action==="delivery.set"){
    sql.exec("UPDATE show_control SET pending_base=?,pending_migration_id=?,pending_revision=?",op.payload.target_base,op.operation_id,revision);
    changed=true;
  }
  if (version) {
    targets.push({ episode_id: null, sha256: version.sha256 });
    if (version.sha256 !== before?.sha256 || version.asset !== before.asset) {
      changed = true;
      insertShowVersion(sql, { ...version, ...stamp });
      if (before) sql.exec("UPDATE show_control SET current_revision=?", revision);
      else {
        const base = configuredHttpsOrigin(initialBase);
        if (!base) throw new ValidationFailure("Delivery base must be an HTTPS origin");
        sql.exec(`INSERT INTO show_control(singleton,show_id,revision,current_revision,delivery_base,accepted_at_ms)
          VALUES(1,?,?,?,?,?)`, show.id, revision, revision, base, acceptedAt);
      }
      if (stop) selectTarget(sql, "show-withdrawal", String(revision));
    }
  }
  for (const [i, item] of items.entries()) {
    const { previous, metadata: m } = item;
    targets.push({ episode_id: m.id, sha256: item.sha256 });
    if (previous?.sha256 === item.sha256 && previous.asset === item.asset && previous.cover === item.cover) continue;
    changed = true;
    const edit = batch?.episodes[i];
    const prior = sql.exec<{ status: EpisodeStatus; failed: number }>(`SELECT e.status,o.state IS 'failed' AS failed
      FROM episodes e LEFT JOIN publication_outcomes o ON o.target=e.episode_id WHERE e.episode_id=?`, m.id).toArray()[0];
    if (edit?.mode === "update" && previous && prior && releaseDecision({
      status: prior.status, publish: !!previous.metadata.publish, time: previous.instantMs === null ? null : { instant_ms: previous.instantMs }
    }, item.instantMs, !!m.publish, edit, !!prior.failed, acceptedAt)) throw new MissingConsent("Rescheduling requires --force");
    let status: EpisodeStatus = m.publish ? (item.ready ? "scheduled" : "error") : (item.ready ? "unpublished" : "draft");
    if (status === "scheduled" && previous?.metadata.publish && previous.instantMs === item.instantMs &&
      (prior?.status === "published" || prior?.status === "publishing")) status = prior.status;
    if (selectTarget(sql, m.id, String(revision))) status = "error";
    insertEpisodeVersion(sql, { ...item, ...stamp });
    sql.exec(`INSERT INTO episodes(episode_id,guid,guid_permalink,current_revision,status) VALUES(?,?,?,?,?)
      ON CONFLICT(episode_id) DO UPDATE SET current_revision=excluded.current_revision,status=excluded.status`,
      m.id, item.guid, Number(item.isPermaLink), revision, status);
  }
  if (op.action === "episode.delete") {
    const id = op.payload.episode_id;
    if (!sql.exec("UPDATE episodes SET deleted=1 WHERE episode_id=? AND deleted=0", id).rowsWritten)
      throw new IdentityConflict("Episode does not exist or is deleted");
    selectTarget(sql, id, String(revision));
    changed = true;
  }
  if (op.action === "show.delete") {
    sql.exec("UPDATE show_control SET deleted=1");
    selectTarget(sql, "show-withdrawal", String(revision));
    changed = true;
  }
  if (changed && show.publish && op.action !== "show.delete") {
    sql.exec("DELETE FROM show_transfer WHERE state='stopped'");
    selectTarget(sql, "feed", String(revision));
  }
  return { protocol_version: MANAGEMENT_PROTOCOL, operation_id: op.operation_id, acceptance: changed ? "accepted" : "unchanged",
    accepted_revision: changed ? revision : revision - 1, targets, validation_issues: issues,
    delivery: !changed ? "applied" : plan.blocked && !op.action.endsWith(".delete") ? "blocked" : "pending" };
}

/** A revision change during preparation invalidates the whole plan, including carried-forward media.
 * Reprepare guarded text once against the latest selection. Media and deletions require the exact revision. */
export async function acceptMutation(storage: DurableObjectStorage, bucket: R2Bucket, initialBase: string,
  showId: string, input: MutationV4, replay = false, migrate?: (base:string)=>Promise<void>): Promise<Result> {
  if (!showIdPattern.test(showId)) throw new IdentityConflict("Invalid Show ID");
  const op = mutationV4Schema.parse(input);

  const rebuilding = op.action === "metadata.batch" && op.rebuild;
  const importing = "import_only" in op && op.import_only;
  const fingerprint = await operationFingerprint(showId, op);
  const sql = storage.sql;
  for (let attempt = 0; ; attempt++) {
    const row = control(sql, showId);
    const receipt = lookup(row, op, fingerprint);
    if (receipt) return receipt;
    const observed = row?.revision ?? 0;
    if (replay && observed !== op.expected_revision) throw new UncertainReplay("Receipt displaced. Inspect the Show and pull.");
    if (op.expected_revision > observed || ((importing || rebuilding || op.action !== "metadata.batch") && op.expected_revision !== observed))
      throw new RevisionConflict("Show revision changed; pull before retrying");
    if (row?.deleted) throw new IdentityConflict("Show is deleted");
    if (sql.exec("SELECT 1 FROM rebuild").toArray().length) throw new IdentityConflict("Rebuild in progress");
    if(op.action==="delivery.set"){
      if(!migrate) throw new ValidationFailure("Missing migration preflight");
      await migrate(op.payload.target_base);
    }
    const plan = await prepareMutation(sql, showId, op);
    if (!row) await ensureShowPlaceholder(bucket, showId);
    const object = op.action === "audio.set" || op.action === "cover.set" ? await inspectUpload(bucket, showId, op) : null;
    const images: {upload:Parameters<typeof inspectUpload>[2]; object:R2Object}[] = [];
    if (op.action === "metadata.batch") for (const item of op.payload.episodes) {
      if (!item.artwork) continue;
      const upload = {protocol_version: MANAGEMENT_PROTOCOL, action:"cover.set", operation_id:op.operation_id,
        expected_revision:observed, payload:{...item.artwork,episode_id:item.episode_id}} as const;
      images.push({upload,object:await inspectUpload(bucket,showId,upload)});
    }
    const result = storage.transactionSync(() => {
      const latest = control(sql, showId);
      const duplicate = lookup(latest, op, fingerprint);
      if (duplicate) return duplicate;
      if ((latest?.revision ?? 0) !== observed) return null;
      if (sql.exec("SELECT 1 FROM rebuild").toArray().length) throw new IdentityConflict("Rebuild in progress");
      if (!Number.isSafeInteger(observed + 1)) throw new RevisionConflict("Show revision limit reached");
      const acceptedAt = Date.now();
      if (importing && (plan.before?.metadata.publish || plan.show.publish ||
          plan.items.some(item => !item.metadata.publish || item.instantMs === null || item.instantMs > acceptedAt)))
        throw new RevisionConflict("Import requires an unpublished Show and already due Episodes");
      if (rebuilding) {
        if (importing || !plan.before || plan.before.metadata.publish || !plan.show.publish || !plan.version || plan.items.length || plan.issues.length)
          throw new ValidationFailure("Invalid rebuild request");
        const needed = largePublication(sql, plan.show, acceptedAt);
        if (!needed || needed.copies !== rebuilding.copies || needed.episodes.join() !== rebuilding.episodes.join())
          throw new RevisionConflict("Publication set changed. Review and confirm again.");
      }
      for (const image of images) registerUpload(sql,showId,image.upload,image.object,acceptedAt);
      const response = apply(sql, op, plan, initialBase, object, observed + 1, acceptedAt);
      if (new TextEncoder().encode(JSON.stringify(response)).length > MAX_REQUEST_BYTES)
        throw new ValidationFailure("Operation response exceeds 1 MiB. Reduce the batch.");
      if (response.acceptance === "accepted") sql.exec(
        "UPDATE show_control SET revision=?,accepted_at_ms=?,last_receipt=?",
        observed + 1, acceptedAt, JSON.stringify({ fingerprint, response }));
      return response;
    });
    if (result) return result;
    if (replay) throw new UncertainReplay("Receipt displaced. Inspect the Show and pull.");
    if (attempt || op.action !== "metadata.batch") throw new RevisionConflict("Show changed during submission");
  }
}
