import { frozen, feedRedirect, transferStatus, transition } from "./redirect";
import { redirectRequestSchema } from "@podaerie/domain";
import { Recovery, RecoveryError } from "./restore";
import { MANAGEMENT_PROTOCOL, restoreV4Schema, rebuildV4Schema } from "@podaerie/domain";
import { publish, preflightMigration, type Delivery } from "./publication";
import { notifyFailures } from "./notification";
import { recoverRequestSchema, type RecoverRequest } from "@podaerie/domain";
import { managementRead, showState } from "./management";
import { diagnostics } from "./diagnostics";
import { acceptMutation } from "./acceptance";
import { versionSnapshot } from "./versions";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import {
  configuredHttpsOrigin,
  MAX_REQUEST_BYTES,
  oversizedToml,
  cleanupClaimSchema,
  cleanupCompleteSchema,
  inventoryRegisterSchema,
  mutationV4Schema,
  showIdPattern,
  type CleanupClaim,
  type CleanupComplete,
  type InventoryRegister,
} from "@podaerie/domain";
import {
  CreationCollision,
  IdentityConflict,
  initializeSchema,
  RevisionConflict,
  SnapshotChanged,
  SnapshotNotFound,
} from "./storage";
import { MissingConsent, UncertainReplay, ValidationFailure } from "./show";
import { SourceIdentityError } from "./objects";
import { claimMedia, completeMedia } from "./media-cleanup";
import { readInventory, registerInventory } from "./inventory";
import { sendFailureNotice, type FailureNotice } from "./notification";

declare const __PODAERIE_VERSION__: string | undefined;

const WORKER_VERSION = typeof __PODAERIE_VERSION__ === "string" && __PODAERIE_VERSION__.trim()
  ? __PODAERIE_VERSION__.trim()
  : "dev";

/** Private service entrypoint; no recipient or sender is supplied by the caller. */
export class Notifier extends WorkerEntrypoint<Env> {
  send(notice: FailureNotice) {
    return sendFailureNotice(this.env.EMAIL, this.env.EMAIL_FROM, this.env.EMAIL_TO, notice);
  }
}

/** Only delivery routing facts are exposed through this private binding. */
export class Routing extends WorkerEntrypoint<Env> {
  async route(showId: string) {
    if (!showIdPattern.test(showId)) return { state: "missing" as const, base: null };
    return this.env.SHOWS.getByName(showId).publicRoute(showId);
  }
}

/** Per-show storage host; management routes are added with their acceptance checks. */
export class ShowDO extends DurableObject<Env> {
  private recovery?: Recovery;
  private async session(id: string) {
    this.recovery ??= new Recovery(this.ctx.storage, this.env, id);
    await this.recovery.load();
    return this.recovery;
  }
  private supported = true;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      try {
        initializeSchema(ctx.storage);
        const id = ctx.id.name ?? ctx.storage.sql.exec<{ show_id: string }>("SELECT show_id FROM show_control").toArray()[0]?.show_id;
        if (id && showIdPattern.test(id)) await this.session(id).catch(() => console.error("restore_marker_unavailable"));
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith("Unsupported storage schema"))) throw error;
        this.supported = false;
      }
    });
  }

  compatible() {
    return this.supported;
  }

  async management(showId: string, resource: string, query: string, preview?: unknown) {
    try {
      return { ok: true as const, data: await managementRead(this.ctx.storage, showId, resource, query, preview) };
    } catch (error) {
      if (error instanceof SnapshotNotFound) return { ok: false as const, status: 404, code: "not_found", message: error.message };
      if (error instanceof IdentityConflict)
        return { ok: false as const, status: 409, code: "identity_conflict", message: error.message };
      if (error instanceof RevisionConflict)
        return { ok: false as const, status: 409, code: "selection_changed", message: error.message };
      if (error instanceof ValidationFailure || error instanceof RangeError || (error instanceof Error && error.name === "ZodError"))
        return { ok: false as const, status: 400, code: "malformed_input", message: error.message };
      throw error;
    }
  }

  async transfer(id:string, body:unknown) {
    const parsed = redirectRequestSchema.safeParse(body);
    if (!parsed.success || parsed.data.show_id !== id) return {ok:false as const,status:400, message:"Invalid transfer request"};
    if (this.busy) return {ok:false as const,status:409,message:"Show busy. Retry transfer."};
    this.busy = true;
    try {
      const request = parsed.data;
      if (request.action==="status") return {ok:true as const,data:transferStatus(this.ctx.storage.sql,this.env,id)};
      if ((await this.session(id)).held) throw new IdentityConflict("Restore hold active");
      const data = await transition(this.ctx.storage,this.env,request,()=>this.runPublication(id,"recover"));
      // Custom-domain withdrawal only purges the zone. Clear any legacy workers.dev
      // responses on begin and retry, even if withdrawal was already recorded.
      if (request.action==="finish" && (request.step ?? "begin")==="begin" &&
          data.pending==="finish" && data.delivery_base!==data.workers_base) {
        try { await this.env.DELIVERY_SERVICE.purge(["/"+id+"/"]); }
        catch { return {ok:false as const,status:503,message:"Legacy cache purge unconfirmed. Repeat show redirect-finish."}; }
      }
      if (data.pending==="start" && request.action==="start") {
        try { await this.env.DELIVERY_SERVICE.purge(["/"+id+"/feed.xml"]); }
        catch { return {ok:false as const,status:503,message:"Feed purge unconfirmed. Repeat show redirect."}; }
      }
      return {ok:true as const,data};
    } catch(error) {
      if (error instanceof IdentityConflict) return {ok:false as const,status:409,message:error.message};
      throw error;
    } finally { this.busy=false; }
  }

  async publicRoute(showId: string): Promise<{ state: "serve" | "missing" | "redirect"; base: string | null; feed?:string }> {
    if (!this.supported) return { state: "missing", base: null };
    const state = showState(this.ctx.storage.sql, showId);
    const feed = feedRedirect(this.ctx.storage.sql);
    if (feed && state && !state.deleted && !this.ctx.storage.sql.exec("SELECT 1 FROM delivery_refs WHERE target='feed'").toArray().length)
      return {state:"missing",base:null,feed};
    if (!state || state.deleted || !this.ctx.storage.sql.exec("SELECT 1 FROM delivery_refs WHERE target='feed'").toArray().length)
      return { state: "missing", base: null };
    if (state.delivery_base === configuredHttpsOrigin(this.env.DELIVERY_BASE)) return { state: "serve", base: null, ...(feed ? {feed} : {}) };
    if (state.delivery_base !== configuredHttpsOrigin(this.env.CUSTOM_DELIVERY_BASE))
      throw new Error("Delivery origin is not configured");
    return { state: "redirect", base: state.delivery_base, ...(feed ? {feed} : {}) };
  }

  listing(showId: string) {
    if (!this.compatible())
      return {
        ok: false as const,
        code: "unsupported_data_version",
        message: "Unsupported Show data. Expected storage schema 4. Use a fresh deployment.",
      };
    const control = showState(this.ctx.storage.sql, showId);
    if (!control) return null;
    return {
      ok: true as const,
      data: {
        show_id: showId,
        revision: control.revision,
        deleted: !!control.deleted,
        restore_hold: !!control.held,
        sha256: control.sha256,
      },
    };
  }

  snapshot(showId: string, cursor?: string) {
    if (!this.compatible())
      return {
        ok: false as const,
        status: 409,
        code: "unsupported_data_version",
        message: "Unsupported Show data. Expected storage schema 4. Use a fresh deployment.",
      };
    try {
      return { ok: true as const, data: versionSnapshot(this.ctx.storage, showId, cursor) };
    } catch (error) {
      if (error instanceof SnapshotChanged)
        return { ok: false as const, status: 409, code: "snapshot_revision_changed", message: error.message };
      if (error instanceof SnapshotNotFound) return { ok: false as const, status: 404, code: "not_found", message: error.message };
      if (error instanceof IdentityConflict)
        return { ok: false as const, status: 400, code: "malformed_input", message: error.message };
      throw error;
    }
  }

  async cleanupClaim(showId: string, raw: CleanupClaim) {
    return this.withMediaGuard(showId, async () => {
      const request = cleanupClaimSchema.parse(raw);
      const now = Date.now();
      const result = claimMedia(this.ctx.storage, showId, request.operation_id, request.candidates, request.older_than_days, now);
      return {
        protocol_version: MANAGEMENT_PROTOCOL,
        show_id: showId,
        operation_id: request.operation_id,
        cutoff_at: now - request.older_than_days * 86400000,
        claimed: result.claimed,
        skipped: result.skipped.map((item) => ({ key: item.key, issues: [item.reason] })),
      };
    });
  }

  async cleanupComplete(showId: string, raw: CleanupComplete) {
    return this.withMediaGuard(showId, async () => {
      const request = cleanupCompleteSchema.parse(raw);
      const result = await completeMedia(this.ctx.storage, this.env.MANAGEMENT_BUCKET, showId, request.operation_id, request.keys);
      return { protocol_version: MANAGEMENT_PROTOCOL, show_id: showId, operation_id: request.operation_id, ...result };
    });
  }

  inventory(showId: string, cursor?: string) {
    try {
      return { ok: true as const, data: readInventory(this.ctx.storage, showId, cursor) };
    } catch (error) {
      if (error instanceof IdentityConflict) return { ok: false as const, message: error.message };
      throw error;
    }
  }

  async inventoryRegister(showId: string, raw: InventoryRegister) {
    return this.withMediaGuard(showId, async () => {
      const input = inventoryRegisterSchema.parse(raw);
      const result = await registerInventory(this.ctx.storage, this.env.MANAGEMENT_BUCKET, showId, input.objects);
      return { protocol_version: MANAGEMENT_PROTOCOL, show_id: showId, ...result };
    });
  }

  private busy = false;
  private async withMediaGuard<T>(id: string, work: () => Promise<T>) {
    if (this.busy) throw new IdentityConflict("Recovery or publication active");
    this.busy = true;
    try {
      if ((await this.session(id)).held) throw new IdentityConflict("Recovery or publication active");
      if (frozen(this.ctx.storage.sql)) throw new IdentityConflict("Show frozen for transfer");
      return await work();
    } finally {
      this.busy = false;
    }
  }
  private async publishOnce(id: string, trigger: "acceptance" | "alarm" | "recover", episode?: string, targets?: Set<string>) {
    return publish(this.ctx.storage, this.env, id, trigger, episode, targets);
  }
  private async runPublication(
    id: string,
    trigger: "acceptance" | "alarm" | "recover",
    episode?: string,
    targets?: Set<string>,
  ): Promise<Delivery> {
    const result = await this.publishOnce(id, trigger, episode, targets);
    if (result === "failed" && this.env.EMAIL_FROM && this.env.EMAIL_TO) {
      try {
        await notifyFailures(this.ctx.storage, id, undefined, (notice) => this.env.NOTIFIER.send(notice));
      } catch {
        console.error("notification_dispatch_failed");
      }
    }
    return result;
  }
  async alarm() {
    if (!this.supported) return;
    const storage = this.ctx.storage;
    const id = storage.sql
      .exec<{ show_id: string }>("SELECT show_id FROM show_control WHERE deleted=0 AND NOT EXISTS(SELECT 1 FROM rebuild)")
      .toArray()[0]?.show_id;
    if (!id || (await this.session(id)).held || frozen(storage.sql)) return;
    if (
      !storage.sql
        .exec(
          "SELECT 1 FROM episodes e JOIN episode_versions v ON v.episode_id=e.episode_id AND v.revision=e.current_revision WHERE e.deleted=0 AND e.status='scheduled' AND v.instant_ms<=?",
          Date.now(),
        )
        .toArray().length
    )
      return;
    if (this.busy) {
      await storage.setAlarm(Date.now() + 2000);
      return;
    }
    this.busy = true;
    try {
      await this.runPublication(id, "alarm");
    } catch {
      console.error("publication_alarm_failed");
    } finally {
      this.busy = false;
    }
  }
  async maintenance(id: string, resource: string, body: unknown) {
    if (this.busy) return { ok: false as const, code: "busy", message: "Show busy", next: "status" };
    this.busy = true;
    try {
      const session = await this.session(id);
      if (resource === "restore" && (body as { action: string })?.action === "bookmark") {
        if (session.held || !showState(this.ctx.storage.sql, id)) throw new RecoveryError("No active Show");
        return { ok: true as const, data: { protocol_version: MANAGEMENT_PROTOCOL, bookmark: await this.ctx.storage.getCurrentBookmark() } };
      }
      if (frozen(this.ctx.storage.sql) && !(resource==="restore" && ["status","undo"].includes(String((body as {action:string}).action)) && session.held))
        throw new RecoveryError("Show frozen for transfer. If restored into a transfer, inspect restore status and undo.");
      if (resource === "restore" || (resource === "recover" && (body as { action: string })?.action === "current")) {
        const input = resource === "restore" ? restoreV4Schema.parse(body) : { action: "current" as const };
        const data = await session.control(input, () => this.ctx.abort("PITR requested"));
        return { ok: true as const, data };
      }
      const data = await session.step(rebuildV4Schema.parse(body), resource === "recover" ? "current" : "pitr");
      return { ok: true as const, data };
    } catch (e) {
      if (e instanceof RecoveryError) return { ok: false as const, code: e.code, next: e.next, message: e.message };
      return {
        ok: false as const,
        code: "recovery_failed",
        next: "status",
        message: "Recovery interrupted. Inspect restore status and restart preview.",
      };
    } finally {
      this.busy = false;
    }
  }
  async recover(id: string, request: RecoverRequest) {
    const storage = this.ctx.storage;
    const state = showState(storage.sql, id);
    if (
      !state ||
      (request.episode_id && !storage.sql.exec("SELECT 1 FROM episodes WHERE episode_id=?", request.episode_id).toArray().length)
    )
      return { ok: false as const, status: 404, code: "not_found", message: "Show or Episode not found" };
    if (
      (await this.session(id)).held || frozen(storage.sql) ||
      this.busy ||
      state.held ||
      state.revision !== request.expected_revision ||
      (state.pending_base && request.episode_id)
    )
      return {
        ok: false as const,
        status: 409,
        code: "revision_conflict",
        message: "Check Show revision, restore hold and pending migration before retrying",
      };
    this.busy = true;
    try {
      const delivery = await this.runPublication(id, "recover", request.episode_id);
      return {
        ok: true as const,
        data: { protocol_version: MANAGEMENT_PROTOCOL, observed_revision: state.revision, operation_id: request.operation_id, delivery, issues: [] },
      };
    } finally {
      this.busy = false;
    }
  }

  async operation(showId: string, raw: unknown, replay = false) {
    if (this.busy) return { ok: false as const, status: 409, code: "revision_conflict", message: "Show busy. Refresh and retry." };
    this.busy = true;
    try {
      if ((await this.session(showId)).held) throw new IdentityConflict("Restore hold. Inspect restore status.");
      if (frozen(this.ctx.storage.sql)) throw new IdentityConflict("Show frozen for transfer");
      const request = mutationV4Schema.parse(raw);
      const data = await acceptMutation(
        this.ctx.storage,
        this.env.MANAGEMENT_BUCKET,
        this.env.DELIVERY_BASE,
        showId,
        request,
        replay,
        (base) => preflightMigration(this.ctx.storage.sql, this.env, showId, base),
      );
      if (data.acceptance === "accepted" && !(request.action === "metadata.batch" && request.rebuild)) {
        const targets =
          request.action === "metadata.batch" && !request.payload.show
            ? new Set(request.payload.episodes.map((e) => e.episode_id))
            : request.action === "audio.set" || request.action === "episode.delete" || (request.action === "cover.set" && request.payload.episode_id)
              ? new Set([request.payload.episode_id!])
              : undefined;
        try {
          const delivery = await this.runPublication(showId, "acceptance", undefined, targets);
          if (delivery !== "applied" || data.delivery !== "blocked") data.delivery = delivery;
          this.ctx.storage.sql.exec(
            "UPDATE show_control SET last_receipt=json_set(last_receipt,'$.response.delivery',?) WHERE revision=?",
            data.delivery,
            data.accepted_revision,
          );
        } catch {
          data.delivery = "pending";
          console.error("publication_executor_unavailable");
        }
      }
      return { ok: true as const, data };
    } catch (error) {
      if (error instanceof RevisionConflict)
        return { ok: false as const, status: 409, code: "revision_conflict", message: error.message };
      if (error instanceof MissingConsent)
        return { ok: false as const, status: 409, code: "confirmation_required", message: error.message };
      if (error instanceof UncertainReplay)
        return { ok: false as const, status: 409, code: "outcome_uncertain", message: error.message };
      if (error instanceof CreationCollision)
        return { ok: false as const, status: 409, code: "identity_conflict", message: error.message, path: error.path };
      if (error instanceof IdentityConflict || error instanceof SourceIdentityError)
        return { ok: false as const, status: 409, code: "identity_conflict", message: error.message };
      if (error instanceof ValidationFailure || error instanceof RangeError || (error instanceof Error && error.name === "ZodError"))
        return { ok: false as const, status: 400, code: "malformed_input", message: error.message };
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async check(showId: string, cursor?: string) {
    try {
      return { ok: true as const, data: await diagnostics(this.ctx.storage, this.env, showId, cursor) };
    } catch (error) {
      if (error instanceof SnapshotNotFound) return { ok: false as const, status: 404, code: "not_found", message: error.message };
      if (error instanceof SnapshotChanged)
        return { ok: false as const, status: 409, code: "snapshot_revision_changed", message: error.message };
      if (error instanceof IdentityConflict)
        return { ok: false as const, status: 400, code: "malformed_input", message: error.message };
      throw error;
    }
  }
}

async function isAuthorized(request: Request, expected: string | undefined): Promise<boolean> {
  if (!expected) return false;
  const header = request.headers.get("Authorization") ?? "";
  const provided = /^Bearer (.+)$/.exec(header)?.[1] ?? "";
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  // Bun's DOM globals omit this Workers extension; it is present in generated runtime types.
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: ArrayBuffer): boolean };
  return subtle.timingSafeEqual(a, b);
}

function success(data: unknown) {
  const body = JSON.stringify(data);
  if (new TextEncoder().encode(body).length > MAX_REQUEST_BYTES)
    return issue(413, "size_limit", "Response exceeds 1 MiB. Reduce the page or batch size.");
  return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function issue(status: number, code: string, message: string): Response {
  return Response.json(
    { protocol_version: MANAGEMENT_PROTOCOL, issues: [{ code, path: "", message, severity: "error" }] },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function rejected(status: number, code: string, message: string, operationId: string | null, path = ""): Response {
  return Response.json(
    { protocol_version: MANAGEMENT_PROTOCOL, operation_id: operationId, acceptance: "rejected", issues: [{ code, path, message, severity: "error" }] },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

class BodyTooLarge extends Error {}
async function readBoundedJson(request: Request): Promise<unknown> {
  const limit = MAX_REQUEST_BYTES;
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > limit) throw new BodyTooLarge();
  if (!request.body) throw new Error("Missing request body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!(await isAuthorized(request, env.ADMIN_TOKEN))) return issue(401, "unauthorized", "Authentication required");
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/v1/capabilities") {
      return Response.json(
        { protocol_version: MANAGEMENT_PROTOCOL },
        {
          headers: {
            "Cache-Control": "no-store",
            "PodAerie-Worker-Version": WORKER_VERSION,
          },
        },
      );
    }
    if (request.headers.get("PodAerie-Protocol") !== String(MANAGEMENT_PROTOCOL))
      return issue(409, "unsupported_client", "Use a matching PodAerie CLI and Worker (protocol 4).");
    const scoped = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/(.+)$/.exec(url.pathname);
    if (scoped) {
      const [, showId, resource] = scoped;
      const stub = env.SHOWS.getByName(showId);
      try {
        if (!(await stub.compatible()))
          return issue(409, "unsupported_data_version", "Unsupported Show data. Expected storage schema 4. Use a fresh deployment.");
        if (request.method==="POST" && resource==="redirect" && !url.search) {
          const result = await stub.transfer(showId,await readBoundedJson(request).catch(()=>null));
          return result.ok ? success(result.data) : issue(result.status,"transfer_conflict",result.message);
        }
        if (request.method === "POST" && ["recover", "restore", "restore-resume"].includes(resource) && !url.search) {
          const body = (await readBoundedJson(request).catch(() => null)) as Record<string, unknown> | null;
          if (!body || body.protocol_version !== MANAGEMENT_PROTOCOL) return issue(400, "malformed_input", "Expected protocol 4");
          if (resource !== "recover" || body.action) {
            const simple =
              Object.keys(body).length === 2 &&
              ((resource === "restore" && body.action === "bookmark") || (resource === "recover" && body.action === "current"));
            if (!simple && !(resource === "restore" ? restoreV4Schema : rebuildV4Schema).safeParse(body).success)
              return issue(
                400,
                body.action === "reset" ? "consent_required" : "malformed_input",
                "Invalid recovery request or missing confirmation",
              );
            const result = await stub.maintenance(showId, resource, body);
            if (result.ok) return success(result.data);
            return Response.json(
              {
                protocol_version: MANAGEMENT_PROTOCOL,
                issues: [{ code: result.code, message: result.message, path: "", severity: "error" }],
                next_action: result.next,
              },
              { status: 409 },
            );
          }
          const parsed = recoverRequestSchema.safeParse(body);
          if (!parsed.success) return issue(400, "malformed_input", "Invalid recovery request");
          const result = await stub.recover(showId, parsed.data);
          return result.ok ? success(result.data) : issue(result.status, result.code, result.message);
        }
        if (
          (request.method === "GET" && /^(info|episodes(\/e-[0-9abcdefghjkmnpqrstvwxyz]{8})?)$/.test(resource)) ||
          (request.method === "POST" && resource === "preview")
        ) {
          if (resource !== "episodes" && url.search) return issue(400, "malformed_input", "Unexpected query");
          let body: unknown;
          if (resource === "preview") {
            try {
              body = await readBoundedJson(request);
              const payload = (body as { payload?: { show?: unknown; episodes?: unknown } } | null)?.payload;
              const tooLarge = (item: unknown) => {
                const toml = (item as { toml?: unknown } | null)?.toml;
                return typeof toml === "string" && oversizedToml(toml);
              };
              if (tooLarge(payload?.show) || (Array.isArray(payload?.episodes) && payload.episodes.some(tooLarge))) {
                return issue(413, "preview_too_large", "Preview TOML exceeds 256 KiB (UTF-8)");
              }
            } catch (e) {
              return e instanceof BodyTooLarge
                ? issue(413, "preview_too_large", "Preview exceeds 1 MiB")
                : issue(400, "malformed_input", "Invalid preview");
            }
          }
          const result = await stub.management(showId, resource, url.search, body);
          return result.ok ? success(result.data) : issue(result.status, result.code, result.message);
        }
      } catch {
        return issue(503, "dependency_unavailable", "Show state unavailable");
      }
    }
    if (request.method === "GET" && url.pathname === "/v1/shows") {
      if ([...url.searchParams.keys()].some((key) => key !== "cursor") || url.searchParams.getAll("cursor").length > 1)
        return issue(400, "malformed_input", "Invalid query parameters");
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null && (!cursor || cursor.length > 4096)) return issue(400, "malformed_input", "Invalid listing cursor");
      try {
        const page = await env.MANAGEMENT_BUCKET.list({ delimiter: "/", limit: 100, ...(cursor ? { cursor } : {}) });
        if (page.truncated && (!page.cursor || page.cursor === cursor)) throw new Error("Listing cursor did not advance");
        const shows: { show_id: string; revision: number; deleted: boolean; restore_hold: boolean; sha256: string }[] = [];
        const issues: { code: string; path: string; message: string; severity: "error" }[] = [];
        for (const prefix of page.delimitedPrefixes) {
          const showId = prefix.endsWith("/") ? prefix.slice(0, -1) : "";
          if (!showIdPattern.test(showId)) continue;
          try {
            const result = await env.SHOWS.getByName(showId).listing(showId);
            if (!result) continue;
            if (result.ok) shows.push(result.data);
            else issues.push({ code: result.code, path: showId, message: result.message, severity: "error" });
          } catch {
            issues.push({ code: "dependency_unavailable", path: showId, message: "Show state is unavailable", severity: "error" });
          }
        }
        return Response.json(
          { protocol_version: MANAGEMENT_PROTOCOL, shows, incomplete: issues.length > 0, issues, next_cursor: page.truncated ? page.cursor : null },
          { headers: { "Cache-Control": "no-store" } },
        );
      } catch (error) {
        console.error(JSON.stringify({ event: "show_listing_failed", message: error instanceof Error ? error.message : "unknown" }));
        return issue(503, "dependency_unavailable", "Show listing is unavailable");
      }
    }
    const inventory = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/inventory$/.exec(url.pathname);
    if (inventory && (request.method === "GET" || request.method === "POST")) {
      const showId = inventory[1]!;
      if (request.method === "GET") {
        if ([...url.searchParams.keys()].some((key) => key !== "cursor") || url.searchParams.getAll("cursor").length > 1)
          return issue(400, "malformed_input", "Invalid query parameters");
        try {
          const result = await env.SHOWS.getByName(showId).inventory(showId, url.searchParams.get("cursor") ?? undefined);
          return result.ok ? success(result.data) : issue(400, "malformed_input", result.message);
        } catch {
          return issue(503, "dependency_unavailable", "Inventory unavailable");
        }
      }
      if (url.search) return issue(400, "malformed_input", "Unexpected query parameters");
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return issue(
          error instanceof BodyTooLarge ? 413 : 400,
          error instanceof BodyTooLarge ? "size_limit" : "malformed_input",
          "Invalid or oversized request body",
        );
      }
      const parsed = inventoryRegisterSchema.safeParse(body);
      if (!parsed.success) return issue(400, "malformed_input", "Invalid inventory request");
      try {
        return success(await env.SHOWS.getByName(showId).inventoryRegister(showId, parsed.data));
      } catch {
        return issue(503, "dependency_unavailable", "Inventory inspection unavailable");
      }
    }
    const cleanup = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/cleanup\/(claim|complete)$/.exec(url.pathname);
    if (request.method === "POST" && cleanup) {
      if (url.search) return issue(400, "malformed_input", "Unexpected query parameters");
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return issue(
          error instanceof BodyTooLarge ? 413 : 400,
          error instanceof BodyTooLarge ? "size_limit" : "malformed_input",
          "Invalid or oversized request body",
        );
      }
      const showId = cleanup[1]!;
      try {
        if (cleanup[2] === "claim") {
          const parsed = cleanupClaimSchema.safeParse(body);
          if (!parsed.success) return issue(400, "malformed_input", "Invalid cleanup claim");
          const result = await env.SHOWS.getByName(showId).cleanupClaim(showId, parsed.data);
          return success(result);
        }
        const parsed = cleanupCompleteSchema.safeParse(body);
        if (!parsed.success) return issue(400, "malformed_input", "Invalid cleanup completion");
        const result = await env.SHOWS.getByName(showId).cleanupComplete(showId, parsed.data);
        return success(result);
      } catch (error) {
        console.error(
          JSON.stringify({ event: "cleanup_request_failed", message: error instanceof Error ? error.message : "unknown" }),
        );
        return issue(503, "dependency_unavailable", "Cleanup outcome is uncertain; inspect claims before retrying");
      }
    }
    const check = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/check$/.exec(url.pathname);
    if (request.method === "GET" && check) {
      if ([...url.searchParams.keys()].some((k) => k !== "cursor") || url.searchParams.getAll("cursor").length > 1)
        return issue(400, "malformed_input", "Unexpected query parameters");
      try {
        const result = await env.SHOWS.getByName(check[1]!).check(check[1]!, url.searchParams.get("cursor") ?? undefined);
        if (!result.ok) return issue(result.status, result.code, result.message);
        return success(result.data);
      } catch (error) {
        console.error(JSON.stringify({ event: "check_failed", message: error instanceof Error ? error.message : "unknown" }));
        return issue(503, "dependency_unavailable", "Check unavailable");
      }
    }
    const mutation = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/operations$/.exec(url.pathname);
    if (request.method === "POST" && mutation) {
      if (url.search && url.search !== "?retry=1") return rejected(400, "malformed_input", "Unexpected query parameters", null);
      let body: unknown;
      try {
        body = await readBoundedJson(request);
      } catch (error) {
        return rejected(
          error instanceof BodyTooLarge ? 413 : 400,
          error instanceof BodyTooLarge ? "size_limit" : "malformed_input",
          "Invalid or oversized request body",
          null,
        );
      }
      const parsed = mutationV4Schema.safeParse(body);
      if (!parsed.success) return rejected(400, "malformed_input", "Invalid operation", null);
      try {
        const result = await env.SHOWS.getByName(mutation[1]!).operation(mutation[1]!, parsed.data, url.search === "?retry=1");
        if (!result.ok && result.code === "outcome_uncertain")
          return Response.json(
            {
              protocol_version: MANAGEMENT_PROTOCOL,
              operation_id: parsed.data.operation_id,
              acceptance: "uncertain",
              issues: [{ code: result.code, message: result.message, path: "", severity: "error" }],
            },
            { status: 409, headers: { "Cache-Control": "no-store" } },
          );
        if (!result.ok)
          return rejected(result.status, result.code, result.message, parsed.data.operation_id, "path" in result ? result.path : "");
        return success(result.data);
      } catch (error) {
        console.error(JSON.stringify({ event: "operation_failed", message: error instanceof Error ? error.message : "unknown" }));
        return issue(503, "dependency_unavailable", "Operation outcome is uncertain; retry the saved operation");
      }
    }
    const match = /^\/v1\/shows\/(s-[0-9abcdefghjkmnpqrstvwxyz]{8})\/snapshot$/.exec(url.pathname);
    if (request.method !== "GET" || !match || !showIdPattern.test(match[1]!)) return issue(404, "not_found", "Route not found");
    if ([...url.searchParams.keys()].some((key) => key !== "cursor") || url.searchParams.getAll("cursor").length > 1)
      return issue(400, "malformed_input", "Invalid query parameters");
    try {
      const result = await env.SHOWS.getByName(match[1]!).snapshot(match[1]!, url.searchParams.get("cursor") ?? undefined);
      if (!result.ok) return issue(result.status, result.code, result.message);
      return success(result.data);
    } catch (error) {
      console.error(JSON.stringify({ event: "snapshot_failed", message: error instanceof Error ? error.message : "unknown" }));
      return issue(503, "dependency_unavailable", "Snapshot unavailable");
    }
  },
};
