import { audioTypes } from "./audio";
import { hasInvalidXmlCharacters } from "./xml-characters";
import { z } from "zod";
import { episodeIdPattern, showIdPattern } from "./identity";

export const MANAGEMENT_PROTOCOL = 4;
const id = z.string().regex(episodeIdPattern);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const safeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const positive = safeInteger.refine(n => n > 0);
const nonempty = z.string().min(1);
export const objectRefSchema = z.strictObject({
  key: nonempty, etag: nonempty, size: safeInteger,
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});
export type ObjectRef = z.infer<typeof objectRefSchema>;
export const preparedRef = objectRefSchema.extend({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const showEdit = z.strictObject({ mode: z.enum(["create", "update"]), metadata: preparedRef });
const episodeEdit = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("create"), episode_id: id, metadata: preparedRef, guid: nonempty }),
  z.strictObject({ mode: z.literal("update"), episode_id: id, metadata: preparedRef }),
]);
const base = { protocol_version: z.literal(1), operation_id: uuid, expected_revision: safeInteger };

const image = z.strictObject({
  logical_name: nonempty, cover: preparedRef,
  facts: z.strictObject({ mime: z.enum(["image/jpeg", "image/png"]), width: positive, height: positive, color: z.literal("rgb"), alpha: z.literal(false) }),
});

function assetAndDeleteOperations<T extends 1 | typeof MANAGEMENT_PROTOCOL>(version: T) {
  const base = { protocol_version: z.literal(version), operation_id: uuid, expected_revision: safeInteger };
  return [
    z.strictObject({ ...base, import_only: z.literal(true).optional(), action: z.literal("audio.set"), payload: z.strictObject({
      episode_id: id, audio: preparedRef.extend({ size: positive }), facts: z.strictObject({ mime: z.enum(audioTypes), duration_ms: positive }),
    }) }),
    z.strictObject({ ...base, import_only: z.literal(true).optional(), action: z.literal("cover.set"), payload: image.extend({ episode_id: id.optional() }) }),
    z.strictObject({ ...base, action: z.literal("episode.delete"), payload: z.strictObject({ episode_id: id, confirmed: z.literal(true) }) }),
    z.strictObject({ ...base, action: z.literal("show.delete"), payload: z.strictObject({ confirmed: z.literal(true) }) }),
  ] as const;
}

export const operationSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("metadata.batch"), payload: z.strictObject({
    show: showEdit.optional(), episodes: z.array(episodeEdit).refine(items => new Set(items.map(x => x.episode_id)).size === items.length, "Episode IDs must be unique"), confirm_show_stop: z.literal(true).optional(),
  }) }),
  ...assetAndDeleteOperations(1),
  z.strictObject({ ...base, action: z.literal("delivery.set"), payload: z.strictObject({ target_base: nonempty, confirmed: z.literal(true) }) }),
]);
export type Operation = z.infer<typeof operationSchema>;
export const recoverRequestSchema = z.strictObject({ protocol_version: z.literal(MANAGEMENT_PROTOCOL), operation_id: uuid, expected_revision: safeInteger, episode_id: id.optional() });
export type RecoverRequest = z.infer<typeof recoverRequestSchema>;
const cleanupKeys = z.array(nonempty).min(1).max(100).refine(keys => new Set(keys).size === keys.length, "Duplicate keys");
export const cleanupClaimSchema = z.strictObject({ protocol_version: z.literal(MANAGEMENT_PROTOCOL), operation_id: uuid, older_than_days: positive,
  candidates: z.array(objectRefSchema).min(1).max(100).refine(refs => new Set(refs.map(ref => ref.key)).size === refs.length, "Duplicate keys") });
export const cleanupCompleteSchema = z.strictObject({ protocol_version: z.literal(MANAGEMENT_PROTOCOL), operation_id: uuid, keys: cleanupKeys });
export type CleanupClaim = z.infer<typeof cleanupClaimSchema>;
export type CleanupComplete = z.infer<typeof cleanupCompleteSchema>;
export const inventoryRegisterSchema = z.strictObject({ protocol_version: z.literal(MANAGEMENT_PROTOCOL), objects: z.array(objectRefSchema).min(1).max(100)
  .refine(refs => new Set(refs.map(ref => ref.key)).size === refs.length, "Duplicate keys") });
export type InventoryRegister = z.infer<typeof inventoryRegisterSchema>;

/** Canonical JSON for request identity. Reject values that JSON would silently change. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    const values: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) throw new Error("Sparse arrays are not JSON values");
      values.push(canonicalJson(value[i]));
    }
    return `[${values.join(",")}]`;
  }
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
  }
  throw new Error("Value is not JSON");
}

export async function operationFingerprint(showId: string, operation: Operation | MutationV4): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson({ ...operation, show_id: showId }));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
}

// Management v1 coexists with the MVP operation parser until the Worker enforces guards.
const protocol = { protocol_version: z.literal(1) };
const digest = preparedRef.shape.sha256;
const showId = z.string().regex(showIdPattern);
const issue = z.strictObject({ code: nonempty, path: z.string(), message: nonempty, severity: z.enum(["error", "warning"]) });
export const capabilitiesSchema = z.strictObject({ ...protocol, guarded_metadata: z.literal(1) });
export const episodeStatusSchema = z.enum(["draft", "unpublished", "scheduled", "publishing", "published", "error"]);
export type EpisodeStatus = z.infer<typeof episodeStatusSchema>;

const bound = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
export const episodeQuerySchema = z.strictObject({
  episode_id: id.optional(), episode_number: positive.optional(), status: episodeStatusSchema.optional(),
  search: nonempty.optional(), before: bound.optional(), after: bound.optional(),
  sort: z.enum(["newest", "oldest"]).optional(), limit: positive.optional(),
});
export type EpisodeQuery = z.infer<typeof episodeQuerySchema>;
export const episodePageRequestSchema = episodeQuerySchema.extend({ cursor: nonempty.optional(), limit: positive.max(100).optional() });
export const episodeCursorSchema = z.strictObject({
  version: z.literal(1), show_id: showId, query_hash: digest, observed_at_ms: safeInteger,
  revision: safeInteger, delivery_hash: digest, offset: safeInteger, last_id: id,
});
export const episodeSummarySchema = z.strictObject({
  episode_id: id, title: z.string().nullable(), episode_number: positive.nullable(),
  status: episodeStatusSchema, published_at_ms: safeInteger.nullable(), sha256: digest,
});
export type EpisodeSummary = z.infer<typeof episodeSummarySchema>;
const showState = {
  show_id: showId, revision: safeInteger, publish: z.boolean(), restore_hold: z.boolean(),
  withdrawal: z.enum(["pending", "blocked", "failed", "applied"]).nullable(),
};
export const episodePageSchema = z.strictObject({
  protocol_version: z.literal(MANAGEMENT_PROTOCOL), ...showState, observed_at_ms: safeInteger, episodes: z.array(episodeSummarySchema).max(100),
  next_cursor: nonempty.nullable(),
});
export const showInfoSchema = z.strictObject({
  protocol_version: z.literal(MANAGEMENT_PROTOCOL), ...showState, sha256: digest, toml: nonempty, feed_url: nonempty.nullable(),
  counts: z.record(episodeStatusSchema, safeInteger),
  next_reservation: episodeSummarySchema.extend({ status: z.literal("scheduled"), published_at_ms: safeInteger }).nullable(),
  issues: z.array(issue),
});
const effectiveField = z.strictObject({value:z.string().nullable(), source:z.enum(["show","episode"])});
export const episodeInfoSchema = z.strictObject({
  protocol_version: z.literal(MANAGEMENT_PROTOCOL), ...showState, ...episodeSummarySchema.shape, toml: nonempty, guid: nonempty,
  audio: z.strictObject({ mime: z.enum(audioTypes), size: positive, duration_ms: positive }).nullable(),
  author: effectiveField, artwork: effectiveField,
  audio_url: nonempty.nullable(), feed_url: nonempty.nullable(), issues: z.array(issue),
});

function guardedBatch<T extends z.ZodRawShape>(source: T) {
  const update = { ...source, mode: z.literal("update"), original_sha256: digest };
  const create = { ...source, mode: z.literal("create") };
  const episode = z.union([
    z.strictObject({ ...create, artwork: image.optional(), episode_id: id, guid: nonempty.refine(value => !!value.trim() && !hasInvalidXmlCharacters(value), "Invalid GUID"),
      imported: z.strictObject({ is_permalink: z.boolean() }).optional(),
    }),
    z.strictObject({ ...update, artwork: image.optional(), episode_id: id, intent: z.enum(["edit", "unpublish"]), proposed_at_ms: z.null() }),
    z.strictObject({ ...update, artwork: image.optional(), episode_id: id, intent: z.literal("publish"), proposed_at_ms: safeInteger }),
    z.strictObject({ ...update, artwork: image.optional(), episode_id: id, intent: z.literal("schedule"), proposed_at_ms: safeInteger,
      confirm_withdrawal: z.literal(true).optional() }),
  ]);
  return z.strictObject({
    show: z.union([z.strictObject(create), z.strictObject(update)]).optional(),
    episodes: z.array(episode), confirm_show_stop: z.literal(true).optional(),
  });
}

function validTargets(batch: { show?: { mode: string }; episodes: { episode_id: string }[]; confirm_show_stop?: boolean }): boolean {
  return (!!batch.show || batch.episodes.length > 0) &&
    (!batch.confirm_show_stop || batch.show?.mode === "update") &&
    new Set(batch.episodes.map(item => item.episode_id)).size === batch.episodes.length;
}

export const guardedOperationSchema = z.strictObject({
  ...base, action: z.literal("metadata.batch"), payload: guardedBatch({ metadata: preparedRef }).refine(validTargets),
});
export type GuardedOperation = z.infer<typeof guardedOperationSchema>;
export const MAX_TOML_BYTES = 256 * 1024;
export const MAX_REQUEST_BYTES = 1024 * 1024;
export const oversizedToml = (toml: string) => new TextEncoder().encode(toml).length > MAX_TOML_BYTES;

export const previewRequestSchema = z.strictObject({
  ...protocol, payload: guardedBatch({ toml: nonempty.refine(value => !oversizedToml(value)) }).refine(validTargets),
});
const effect = z.enum(["none", "write", "remove"]);
const largePublication = z.strictObject({ episodes: z.array(id), copies: positive });
export const previewResponseSchema = z.strictObject({
  protocol_version: z.literal(MANAGEMENT_PROTOCOL), observed_at_ms: safeInteger, rebuild: largePublication.optional(), changes: z.array(z.strictObject({
    episode_id: id.nullable(), fields: z.array(nonempty), feed: effect, audio: effect, artwork: effect.optional(),
    consent: z.enum(["none", "yes", "force"]),
  })), validation_issues: z.array(issue).optional(),
});
export const guardedResponseSchema = z.discriminatedUnion("acceptance", [
  z.strictObject({ ...protocol, operation_id: uuid, acceptance: z.enum(["accepted", "already_accepted"]),
    accepted_revision: positive, validation_issues: z.array(issue),
    delivery: z.enum(["applied", "scheduled", "pending", "blocked", "failed"]) }),
  z.strictObject({ ...protocol, operation_id: uuid, acceptance: z.literal("unchanged"), revision: safeInteger }),
  z.strictObject({ ...protocol, operation_id: uuid.nullable(), acceptance: z.literal("rejected"), issues: z.array(issue).min(1) }),
  z.strictObject({ ...protocol, operation_id: uuid, acceptance: z.literal("uncertain"), issues: z.array(issue).min(1) }),
]);

/** Parse either representation without dropping the fields bound to a guarded fingerprint. */
export const compatibleOperationSchema = z.union([guardedOperationSchema, operationSchema]);

export function hasMetadataGuards(operation: Operation): boolean {
  return operation.action === "metadata.batch" &&
    (operation.payload.show?.mode === "update" || operation.payload.episodes.some(item => item.mode === "update")) &&
    guardedOperationSchema.safeParse(operation).success;
}

// Protocol 4 exchanges inline TOML. Only media operations carry private R2 refs.

export const MAX_MEDIA_PROBES = 50;
const currentProtocol = { protocol_version: z.literal(MANAGEMENT_PROTOCOL) };
export const capabilitiesV4Schema = z.strictObject(currentProtocol);
const inlineToml = nonempty.refine(text => !oversizedToml(text), "TOML exceeds 256 KiB");
const inlineBatch = guardedBatch({ toml: inlineToml })
  .refine(validTargets, "Invalid or duplicate targets")
  .refine(batch => batch.episodes.every(item => item.mode !== "create" || item.imported ||
    /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(item.guid)),
    "New episode GUID must be a UUIDv4 URN");
const fitsEnvelope = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).length <= MAX_REQUEST_BYTES;
function ordinaryBatch(payload: z.infer<typeof inlineBatch>) {
  return payload.episodes.every(item => !item.artwork && (item.mode !== "create" || !item.imported));
}
const importGuardMessage = "Imported identities require import_only=true";
export const previewV4Schema = z.strictObject({ ...currentProtocol, payload: inlineBatch })
  .refine(data => ordinaryBatch(data.payload), importGuardMessage)
  .refine(fitsEnvelope, "Preview exceeds 1 MiB");
export const metadataV4Schema = z.strictObject({
  ...base, ...currentProtocol, rebuild: largePublication.optional(), import_only: z.literal(true).optional(), action: z.literal("metadata.batch"), payload: inlineBatch,
}).refine(data => data.import_only ? data.payload.episodes.length <= 20 : ordinaryBatch(data.payload), importGuardMessage)
  .refine(fitsEnvelope, "Mutation exceeds 1 MiB");
export type MetadataV4 = z.infer<typeof metadataV4Schema>;

export const mutationV4Schema = z.union([metadataV4Schema, ...assetAndDeleteOperations(MANAGEMENT_PROTOCOL),
  z.strictObject({...base,...currentProtocol,action:z.literal("delivery.set"),payload:z.strictObject({target_base:nonempty,confirmed:z.literal(true)})})]);
export type MutationV4 = z.infer<typeof mutationV4Schema>;

const targetHash = z.strictObject({ episode_id: id.nullable(), sha256: digest });
export const metadataResultV4Schema = z.strictObject({
  ...currentProtocol, operation_id: uuid, acceptance: z.enum(["accepted", "already_accepted", "unchanged"]),
  accepted_revision: positive, targets: z.array(targetHash), validation_issues: z.array(issue),
  delivery: z.enum(["applied", "scheduled", "pending", "blocked", "failed"]),
});
const pageV4 = { ...currentProtocol, show_id: showId, revision: positive, next_cursor: nonempty.nullable() };
export const snapshotV4Schema = z.strictObject({
  ...pageV4, entries: z.array(z.discriminatedUnion("deleted", [
    targetHash.extend({ deleted: z.literal(false), toml: inlineToml,
      guid: nonempty.optional(), is_permalink: z.boolean().optional(),
      artwork: image.pick({logical_name:true, facts:true}).extend({ ref: objectRefSchema, kind: z.literal("cover") }).nullish(),
      media: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("audio"), ref: objectRefSchema, facts: assetAndDeleteOperations(MANAGEMENT_PROTOCOL)[0].shape.payload.shape.facts }),
        z.strictObject({ kind: z.literal("cover"), ref: objectRefSchema, logical_name: nonempty, facts: assetAndDeleteOperations(MANAGEMENT_PROTOCOL)[1].shape.payload.shape.facts }),
      ]).nullish() }),
    z.strictObject({ episode_id: id.nullable(), deleted: z.literal(true) }),
  ])),
}).refine(fitsEnvelope, "Snapshot exceeds 1 MiB");
export const checkV4Schema = z.strictObject({
  delivery_base: nonempty.optional(), previous_delivery_base: nonempty.nullable().optional(),
  pending_delivery_base: nonempty.nullable().optional(), delivery_paths: z.array(nonempty).optional(),
  outcomes: z.array(z.looseObject({ target: nonempty, state: z.enum(["pending","applied","blocked","failed"]),
    notification: z.enum(["unconfigured","pending","accepted","failed"]).nullish(),
    error: z.looseObject({ code: nonempty, message: z.string() }).nullish() })).optional(),
  cleanup_claims: z.array(z.strictObject({ object_key: nonempty, claim_operation_id: nonempty.nullable() })).optional(),
  ...pageV4, issues: z.array(issue), probes: safeInteger.max(MAX_MEDIA_PROBES), incomplete: z.boolean(),
}).refine(fitsEnvelope, "Diagnostics exceed 1 MiB");

const hold = { ...currentProtocol, hold_id: uuid };
const start = { ...currentProtocol, action: z.literal("start"), confirmed: z.literal(true) };
export const restoreV4Schema = z.union([
  z.strictObject({ ...start, bookmark: nonempty }),
  z.strictObject({ ...start, time: z.iso.datetime({ offset: true }) }),
  z.strictObject({ ...currentProtocol, action: z.literal("status") }),
  z.strictObject({ ...hold, action: z.enum(["undo", "cancel"]), confirmed: z.literal(true) }),
]);
const attempt = { ...hold, attempt_id: uuid, revision: positive, evaluation_time_ms: safeInteger };
export const rebuildV4Schema = z.discriminatedUnion("action", [
  z.strictObject({ ...hold, action: z.literal("preview") }),
  z.strictObject({ ...attempt, action: z.enum(["verify", "copy"]), offset: safeInteger }),
  z.strictObject({ ...attempt, action: z.literal("reset"), confirm_publication: z.literal(true), confirm_downtime: z.literal(true) }),
  z.strictObject({ ...attempt, action: z.literal("finalize") }),
]);
const recoveryAction = z.enum(["start", "status", "undo", "cancel", "preview", "verify", "reset", "copy", "finalize"]);
export const holdV4Schema = z.strictObject({
  ...hold, mode: z.enum(["pitr", "current"]), undo_available: z.boolean(),
  outcome: z.enum(["restart_pending", "unapplied", "applied", "unknown", "current"]),
  allowed_actions: z.array(recoveryAction),
});
export const recoveryErrorV4Schema = z.strictObject({
  ...currentProtocol, code: z.enum(["restart_pending", "unknown_outcome", "undo_unavailable", "stale_attempt", "verification_incomplete", "consent_required"]),
  message: nonempty, next_action: recoveryAction,
});

const transfer = { ...currentProtocol, show_id: showId };
const transition = { ...transfer, step: z.enum(["begin","release","complete"]).optional(), expected_revision: positive, operation_id: uuid };
export const redirectRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...transition, action: z.literal("start"), destination: z.url({ protocol: /^https?$/ }) }),
  z.strictObject({ ...transfer, action: z.literal("status") }),
  z.strictObject({ ...transition, action: z.literal("cancel") }),
  z.strictObject({ ...transition, action: z.literal("finish"), confirmed: z.literal(true) }),
]);
export const redirectStatusSchema = z.strictObject({
  published: z.boolean().optional(), workers_base: nonempty.optional(), delivery_base: nonempty.optional(), drafts: safeInteger.optional(),
  media_paths: z.array(nonempty).optional(), released: z.boolean().optional(), expected_revision: positive.optional(),
  ...transfer, revision: positive, state: z.enum(["normal", "forwarding", "finishing", "stopped"]),
  pending: z.enum(["start", "cancel", "finish"]).nullable(),
  operation_id: uuid.nullable(), destination: nonempty.nullable(), rule_ref: nonempty.nullable(),
  withdrawal: z.enum(["pending", "applied", "failed"]).nullable(), next_action: nonempty.nullable(),
});
