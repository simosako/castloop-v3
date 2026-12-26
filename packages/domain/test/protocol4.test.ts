import { expect, test } from "bun:test";
import { operationFingerprint, redirectRequestSchema, redirectStatusSchema, mutationV4Schema, checkV4Schema, MAX_REQUEST_BYTES, metadataV4Schema, previewV4Schema, rebuildV4Schema,
  restoreV4Schema, snapshotV4Schema, recoveryErrorV4Schema } from "../src";

const protocol_version = 4;
const toml = 'id="s-01234567"\nschema_version=1';
const payload = { show: { mode: "create", toml }, episodes: [] };
const request = { protocol_version, operation_id: crypto.randomUUID(), expected_revision: 0, action: "metadata.batch", payload };
test("preview and commit share inline guards and reject legacy references", () => {
  const preview = (show: unknown) => previewV4Schema.safeParse({ protocol_version, payload: { show, episodes: [] } }).success;
  expect(preview(payload.show)).toBe(true);
  expect(metadataV4Schema.safeParse(request).success).toBe(true);
  expect(metadataV4Schema.safeParse({ ...request, protocol_version: 1 }).success).toBe(false);
  expect(preview({ mode: "update", toml })).toBe(false);
  expect(preview({ mode: "update", toml, original_sha256: "a".repeat(64) })).toBe(true);
  expect(preview({ ...payload.show, metadata: {} })).toBe(false);
  const episodes = Array.from({ length: 4 }, (_, i) => ({ mode: "create", episode_id: "e-0000000" + i,
    guid: "urn:uuid:" + crypto.randomUUID(), toml: "あ".repeat(87381) }));
  expect(metadataV4Schema.safeParse({ ...request, payload: { episodes } }).success).toBe(false);
});
test("page budget includes escaped bytes, cursor and envelope", () => {
  const page = { protocol_version, revision: 1, show_id: "s-01234567", next_cursor: "次", probes: 50,
    incomplete: false, issues: [{ code: "missing", path: "", message: 'あ"\n', severity: "error" }] };
  page.issues[0].message += "x".repeat(MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(page)));
  expect(checkV4Schema.safeParse(page).success).toBe(true);
  page.issues[0].message += "x";
  expect(checkV4Schema.safeParse(page).success).toBe(false);
  expect(checkV4Schema.safeParse({ ...page, probes: 51, issues: [] }).success).toBe(false);
  const { revision, show_id, next_cursor } = page;
  expect(snapshotV4Schema.safeParse({ protocol_version, revision, show_id, next_cursor,
    entries: [{ episode_id: null, deleted: false, toml, sha256: "a".repeat(64) }] }).success).toBe(true);
});
test("PITR targets are exclusive and reset requires both consents and attempt identity", () => {
  const start = { protocol_version, action: "start", bookmark: "bookmark", confirmed: true };
  expect(restoreV4Schema.safeParse(start).success).toBe(true);
  expect(restoreV4Schema.safeParse({ ...start, time: "2026-01-01T00:00:00Z" }).success).toBe(false);
  const attempt = { protocol_version, hold_id: crypto.randomUUID(), attempt_id: crypto.randomUUID(), revision: 1, evaluation_time_ms: 0 };
  const reset = { ...attempt, action: "reset", confirm_publication: true, confirm_downtime: true };
  expect(rebuildV4Schema.safeParse(reset).success).toBe(true);
  for (const key of ["attempt_id", "hold_id", "confirm_publication", "confirm_downtime"])
    expect(rebuildV4Schema.safeParse({ ...reset, [key]: undefined }).success).toBe(false);
  for (const action of ["verify", "copy"]) expect(rebuildV4Schema.safeParse({ ...attempt, action, offset: 0 }).success).toBe(true);
  expect(recoveryErrorV4Schema.safeParse({ protocol_version, code: "stale_attempt", message: "Start again", next_action: "preview" }).success).toBe(true);
});

test("only imported creates accept opaque identities and fingerprint the permalink flag", async () => {
  const item = { mode: "create", episode_id: "e-00000000", toml, guid: "00001" };
  const op = (entry: object) => ({ ...request, payload: { episodes: [entry] } });
  const identity = (is_permalink: boolean) => op({ ...item, imported: { is_permalink } });
  const imported = (flag: boolean) => metadataV4Schema.parse({ ...identity(flag), import_only: true });
  expect(mutationV4Schema.safeParse(identity(false)).success).toBe(false);
  expect(previewV4Schema.safeParse({ protocol_version, payload: identity(true).payload }).success).toBe(false);
  expect(metadataV4Schema.safeParse(op(item)).success).toBe(false);
  expect(metadataV4Schema.safeParse({ ...request, protocol_version: 2 }).success).toBe(false);
  expect(await operationFingerprint("s-01234567", imported(true)))
    .not.toBe(await operationFingerprint("s-01234567", imported(false)));
  for (const guid of ["", "  ", "bad\u0000"])
    expect(metadataV4Schema.safeParse({ ...op({ ...item, guid, imported: { is_permalink: false } }), import_only: true }).success).toBe(false);
  const update = { mode: "update", episode_id: item.episode_id, toml, intent: "edit", proposed_at_ms: null, original_sha256: "a".repeat(64) };
  expect(metadataV4Schema.safeParse(op(update)).success).toBe(true);
  for (const change of [{ guid: item.guid }, { imported: { is_permalink: true } }])
    expect(metadataV4Schema.safeParse(op({ ...update, ...change })).success).toBe(false);
});

test("audio registration requires supported facts and nonempty media", () => {
  const valid = (mime: string, size = 12, duration_ms = 100) => mutationV4Schema.safeParse({
    ...request, action: "audio.set", payload: { episode_id: "e-01234567",
      audio: { key: "key", etag: "tag", size, sha256: "a".repeat(64) }, facts: { mime, duration_ms } },
  }).success;
  for (const mime of ["audio/mpeg", "audio/mp4", "audio/aac"]) expect(valid(mime)).toBe(true);
  expect(valid("audio/flac")).toBe(false);
  expect(valid("audio/mp4", 0)).toBe(false);
  expect(valid("audio/aac", 10, 0)).toBe(false);
});

test("forwarding contracts separate read-only status from revision-bound transitions", () => {
  const show = { protocol_version, show_id: "s-01234567" };
  const transition = { ...show, expected_revision: 1, operation_id: request.operation_id };
  const destination = "https://example.org/podcast.xml";
  const valid = (input: object) => redirectRequestSchema.safeParse(input).success;
  expect(valid({ ...show, action: "status" })).toBe(true);
  expect(valid({ ...transition, action: "start", destination })).toBe(true);
  expect(valid({ ...transition, action: "start", destination: "file:///feed" })).toBe(false);
  expect(valid({ ...transition, action: "cancel" })).toBe(true);
  expect(valid({ ...transition, action: "finish" })).toBe(false);
  expect(valid({ ...transition, action: "finish", confirmed: true })).toBe(true);
  expect(redirectStatusSchema.safeParse({ ...show, revision: 1, state: "forwarding", pending: null,
    operation_id: request.operation_id, destination, rule_ref: null, withdrawal: null, next_action: null }).success).toBe(true);
});

test("only private imports can attach staged artwork to metadata and the digest participates in replay", async () => {
  const artwork = {logical_name:"photo.jpg", cover:{key:"x",etag:"etag",size:12,sha256:"a".repeat(64)},
    facts:{mime:"image/jpeg",width:1500,height:1500,color:"rgb",alpha:false}};
  const item = {mode:"create",episode_id:"e-01234567",guid:"urn:uuid:"+crypto.randomUUID(),toml,artwork};
  const op = {...request,payload:{episodes:[item]}};
  expect(metadataV4Schema.safeParse(op).success).toBe(false);
  const batch = {...op,import_only:true};
  expect(metadataV4Schema.safeParse({...batch,protocol_version:3}).success).toBe(false);
  const digest = () => operationFingerprint("s-01234567",metadataV4Schema.parse(batch));
  const original = await digest();
  artwork.cover.sha256 = "b".repeat(64);
  expect(await digest()).not.toBe(original);
});
