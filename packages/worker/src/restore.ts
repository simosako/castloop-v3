import { MANAGEMENT_PROTOCOL, MAX_MEDIA_PROBES, restoreV4Schema, rebuildV4Schema, showIdPattern } from "@castloop/domain";
import { selectedAsset } from "./assets";
import type { CopyItem } from "./copy-contract";
import { prepareCandidate } from "./candidate";
import { clearPrefix, commitDelivery, copyMedia, purgeFor, schedule, verifyMedia, writeFeed } from "./publication";

type Restore = ReturnType<typeof restoreV4Schema.parse>;
type Step = ReturnType<typeof rebuildV4Schema.parse>;
type Marker = {
  id: string;
  show: string;
  mode: "current" | "pitr";
  started: number;
  bookmark?: string;
  undo?: string;
  previous?: Marker;
};
type Row = {
  hold_id: string;
  phase: string;
  attempt_id: string | null;
  revision: number;
  evaluation_time_ms: number;
  expected_count: number;
  verified_count: number;
  confirmed_count: number;
};
export class RecoveryError extends Error {
  constructor(
    message: string,
    readonly code = "stale_attempt",
    readonly next = "preview",
  ) {
    super(message);
  }
}
const key = (id: string) => id + "/_maintenance/restore.json";
const token = () => crypto.randomUUID();
const markerId = /^[a-f0-9-]{36}$/;

/** One instance per DO session. The external marker survives a SQLite rewind. */
export class Recovery {
  private marker?: Marker;
  private loaded = false;
  private pending = false;
  private get sql() {
    return this.storage.sql;
  }
  constructor(
    private storage: DurableObjectStorage,
    private env: Env,
    private show: string,
  ) {}
  get held() {
    return !!this.marker || !this.loaded;
  }
  private row() {
    return this.sql.exec<Row>("SELECT * FROM rebuild").toArray()[0];
  }
  private replace(id: string, phase: string) {
    this.sql.exec("DELETE FROM rebuild_media");
    this.sql.exec("INSERT OR REPLACE INTO rebuild(singleton,hold_id,phase) VALUES(1,?,?)", id, phase);
  }
  private async save(marker: Marker) {
    if (!(await this.env.MANAGEMENT_BUCKET.put(key(this.show), JSON.stringify(marker))))
      throw new Error("Cannot save recovery marker");
    this.marker = marker;
  }
  async load() {
    if (this.loaded) return;
    if (!showIdPattern.test(this.show)) throw new RecoveryError("Invalid Show");
    const object = await this.env.MANAGEMENT_BUCKET.get(key(this.show));
    const row = this.row();
    if (object) {
      const marker = await object.json<Marker>();
      if (marker.show !== this.show || !markerId.test(marker.id) || !["current", "pitr"].includes(marker.mode))
        throw new RecoveryError("Invalid recovery marker", "unknown_outcome", "status");
      this.marker = marker;
      const valid = this.sql.exec("SELECT 1 FROM show_control WHERE show_id=?", this.show).toArray().length;
      if (!valid) throw new RecoveryError("Cannot verify restored Show identity", "unknown_outcome", "status");
      if (row?.hold_id !== marker.id) {
        if (marker.mode !== "pitr") throw new RecoveryError("Unverified recovery hold", "unknown_outcome", "status");
        this.replace(marker.id, "held");
      } else if (row.phase === "rewinding") this.replace(marker.id, "unapplied");
    } else if (row) {
      if (!["rewinding", "opening", "released"].includes(row.phase))
        throw new RecoveryError("Recovery marker missing", "unknown_outcome", "status");
      this.sql.exec("DELETE FROM rebuild_media");
      this.sql.exec("DELETE FROM rebuild");
      await this.reschedule();
    }
    this.loaded = true;
  }
  private async reschedule() {
    const active = this.sql
      .exec(
        `SELECT 1 FROM show_control c JOIN show_versions v ON v.revision=c.current_revision
      WHERE c.deleted=0 AND v.publish=1 AND NOT EXISTS(SELECT 1 FROM publication_outcomes WHERE target='feed' AND state='blocked')`,
      )
      .toArray().length;
    await schedule(this.storage, !!active);
  }
  status() {
    const m = this.marker;
    if (!m) return { protocol_version: MANAGEMENT_PROTOCOL, held: false, allowed_actions: ["start"] };
    const phase = this.row()?.phase;
    const outcome = this.pending
      ? "restart_pending"
      : phase === "unapplied"
        ? "unapplied"
        : m.mode === "current"
          ? "current"
          : "applied";
    const undo_available = outcome === "applied" && !!m.undo;
    const actions = ["status"];
    if (outcome === "unapplied") actions.push("cancel", "start");
    if (outcome === "current" || outcome === "applied") actions.push("preview");
    if (undo_available) actions.push("undo");
    if (outcome === "current" && phase && ["opening", "held", "preview", "verified"].includes(phase)) actions.push("cancel");
    return { protocol_version: MANAGEMENT_PROTOCOL, mode: m.mode, hold_id: m.id, outcome, undo_available, allowed_actions: actions };
  }
  private async release() {
    this.sql.exec("UPDATE rebuild SET phase='released'");
    await this.reschedule();
    await this.env.MANAGEMENT_BUCKET.delete(key(this.show));
    this.sql.exec("DELETE FROM rebuild_media");
    this.sql.exec("DELETE FROM rebuild");
    this.marker = undefined;
  }
  async control(input: Restore | { action: "current" }, restart: () => void) {
    await this.load();
    const previous = this.marker;
    if (input.action === "status") return this.status();
    if (this.pending) throw new RecoveryError("Reconnect after restart", "restart_pending", "status");
    if ("hold_id" in input && previous?.id !== input.hold_id) throw new RecoveryError("Check the hold ID", "stale_attempt", "status");
    if (input.action === "cancel") {
      if (!this.status().allowed_actions.includes("cancel")) throw new RecoveryError("Cancellation is unsafe after reset or rewind");
      if (previous?.previous) {
        await this.save(previous.previous);
        this.replace(previous.previous.id, "reset_required");
      } else await this.release();
      return this.status();
    }
    if (input.action === "current" && previous?.mode === "current") return this.status();
    if (previous && input.action !== "undo" && (input.action !== "start" || this.row()?.phase !== "unapplied"))
      throw new RecoveryError("Already held. Inspect restore status.", "stale_attempt", "status");
    if (input.action === "undo" && (!previous?.undo || !this.status().undo_available))
      throw new RecoveryError("No verified undo bookmark", "undo_unavailable", "status");
    if (!this.sql.exec("SELECT 1 FROM show_control WHERE show_id=?", this.show).toArray().length)
      throw new RecoveryError("Show not found");
    if (this.sql.exec("SELECT 1 FROM source_assets WHERE state='delete_claimed' LIMIT 1").toArray().length)
      throw new RecoveryError("Resolve active cleanup claims before recovery");
    const current = input.action === "current";
    const bookmark = current
      ? undefined
      : input.action === "start"
        ? "time" in input
          ? await this.storage.getBookmarkForTime(Date.parse(input.time))
          : input.bookmark
        : previous!.undo;
    const m: Marker = {
      id: token(),
      show: this.show,
      mode: current ? "current" : "pitr",
      started: Date.now(),
      bookmark,
      previous: input.action === "undo" ? previous : previous?.previous,
    };
    this.replace(m.id, current ? "opening" : "rewinding");
    this.loaded = false;
    await this.save(m);
    this.loaded = true;
    await this.storage.deleteAlarm();
    if (current) {
      this.replace(m.id, "held");
      return this.status();
    }
    this.pending = true;
    try {
      const undo = await this.storage.onNextSessionRestoreBookmark(bookmark!);
      await this.save({ ...m, undo });
    } finally {
      // This session can never claim that the scheduled restore has completed.
      restart();
    }
    return this.status();
  }
  async step(input: Step, mode: "pitr" | "current") {
    await this.load();
    const m = this.marker,
      row = this.row();
    if (
      !m ||
      !row ||
      m.mode !== mode ||
      row.hold_id !== input.hold_id ||
      m.id !== row.hold_id ||
      !this.status().allowed_actions.includes("preview")
    )
      throw new RecoveryError("Inspect the active recovery hold", "stale_attempt", "status");
    const id = this.show;
    const purge = purgeFor(this.sql, this.env);
    const purgeShow = async (stage: "reset" | "finalize") => {
      try {
        await purge(["/" + id + "/"]);
      } catch {
        throw new RecoveryError("Cache purge unconfirmed during " + stage + ". Retry the full rebuild after a pause.",
          "recovery_failed", "status");
      }
    };
    const preview = input.action === "preview";
    const time = preview ? Date.now() : row.evaluation_time_ms;
    const attempt = preview ? token() : row.attempt_id;
    if (!preview && (!attempt || input.attempt_id !== attempt || input.revision !== row.revision || time !== input.evaluation_time_ms))
      throw new RecoveryError("Stale attempt. Restart preview.");
    const destructive = !["held", "opening", "preview", "verified"].includes(row.phase);
    if (preview) this.replace(m.id, destructive ? "reset_required" : "held");
    if (preview && (await this.env.MANAGEMENT_BUCKET.head(id + "/"))?.size !== 0) throw new RecoveryError("Missing Show placeholder");
    const revision = Number(this.sql.exec("SELECT revision FROM show_control").one().revision);
    const args = { protocol_version: MANAGEMENT_PROTOCOL, hold_id: m.id, attempt_id: attempt!, revision, evaluation_time_ms: time };
    if (preview) {
      const candidate = prepareCandidate(this.sql, id, time, true, true);
      if (candidate.state === "hold") throw new RecoveryError("Cannot publish an invalid Show. Inspect check and undo or cancel.");
      const media = candidate.state === "ready" ? candidate.media : [];
      this.storage.transactionSync(() => {
        this.sql.exec(
          `UPDATE rebuild SET phase=?,attempt_id=?,revision=?,evaluation_time_ms=?,expected_count=?`,
          destructive ? "retry_preview" : "preview",
          attempt,
          revision,
          time,
          media.length,
        );
        for (const [position, item] of media.entries())
          this.sql.exec("INSERT INTO rebuild_media VALUES(?,?,?)", position, item.source.key, item.path);
      });
      return {
        ...args,
        expected_count: media.length,
        action: "verify",
        offset: 0,
        publish: candidate.state === "ready",
        episodes: [...new Set(media.slice(1).map(i=>i.path.split("/")[1]!))],
      };
    }
    const count = row.expected_count;
    if (revision !== row.revision) throw new RecoveryError("Selection changed");
    if (input.action === "verify" || input.action === "copy") {
      const verifying = input.action === "verify";
      const offset = verifying ? row.verified_count : row.confirmed_count;
      if (
        input.offset !== offset ||
        !(verifying ? ["preview", "retry_preview"].includes(row.phase) : row.phase === "copying" && offset < count)
      )
        throw new RecoveryError("Unexpected batch offset or phase");
      const batch: CopyItem[] = [];
      for (const { object_key, path } of this.sql.exec<{ object_key: string; path: string }>(
        "SELECT object_key,path FROM rebuild_media WHERE position>=? ORDER BY position LIMIT ?",
        offset,
        MAX_MEDIA_PROBES,
      )) {
        const asset = selectedAsset(this.sql, id, object_key);
        if (!asset || asset.state !== "present" || !path.startsWith(id + "/")) throw new RecoveryError("Source unavailable");
        batch.push({ source: asset.ref, path, mime: asset.facts.mime });
      }
      if (batch.length !== Math.min(count - offset, MAX_MEDIA_PROBES)) throw new RecoveryError("Incomplete recovery selection");
      try {
        if (verifying) await verifyMedia(this.env, id, batch);
        else await copyMedia(this.env, batch);
      } catch {
        this.replace(m.id, destructive ? "reset_required" : "held");
        throw new RecoveryError(
          verifying ? "Source verification failed. Check missing media." : "Copy failed. Restart with a new preview and reset.",
        );
      }
      const next = offset + batch.length;
      if (verifying)
        this.sql.exec(
          "UPDATE rebuild SET verified_count=?,phase=?",
          next,
          next === count ? (destructive ? "retry_verified" : "verified") : row.phase,
        );
      else this.sql.exec("UPDATE rebuild SET confirmed_count=?", next);
      return { ...args, action: next < count ? input.action : verifying ? "reset" : "finalize", offset: next };
    }
    if (input.action === "reset") {
      if (!["verified", "retry_verified"].includes(row.phase) || row.verified_count !== count)
        throw new RecoveryError("Complete verification before reset", "verification_incomplete", "preview");
      this.sql.exec("UPDATE rebuild SET phase='reset_required',attempt_id=NULL");
      await clearPrefix(this.env.DELIVERY_BUCKET, id);
      await purgeShow("reset");
      this.sql.exec("UPDATE rebuild SET phase='copying',attempt_id=?", attempt);
      return { ...args, action: count ? "copy" : "finalize", offset: 0 };
    }
    if (input.action !== "finalize" || row.phase !== "copying" || row.confirmed_count !== count)
      throw new RecoveryError("Copies incomplete");
    this.sql.exec("UPDATE rebuild SET phase='reset_required',attempt_id=NULL");
    const candidate = prepareCandidate(this.sql, id, time, true, true);
    if (candidate.state === "hold" || (candidate.state === "ready" ? candidate.media.length : 0) !== count)
      throw new RecoveryError("Selection changed");
    if (candidate.state === "ready") await writeFeed(this.env, candidate);
    await purgeShow("finalize");
    this.storage.transactionSync(() => commitDelivery(this.sql, candidate, "recover", true));
    await this.release();
    return { ...args, expected_count: count, action: "done", offset: count };
  }
}
