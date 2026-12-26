import { expect, test } from "bun:test";
import { canonicalJson, operationFingerprint, operationSchema, guardedOperationSchema, guardedResponseSchema,
  previewRequestSchema, previewResponseSchema, episodePageRequestSchema, episodePageSchema, capabilitiesSchema, showInfoSchema, episodeInfoSchema } from "../src";

const base = { protocol_version: 1 as const, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 1 };
const ref = { key: "s-01234567/_versions/x/show.toml", etag: "opaque", size: 5, sha256: "a".repeat(64) };

test("accepts all six actions and rejects malformed or ambiguous updates", () => {
  const actions = [
    { action: "metadata.batch", payload: { show: { mode: "update", metadata: ref }, episodes: [] } },
    { action: "audio.set", payload: { episode_id: "e-01234567", audio: ref, facts: { mime: "audio/mpeg", duration_ms: 100 } } },
    { action: "cover.set", payload: { logical_name: "cover.jpg", cover: ref, facts: { mime: "image/jpeg", width: 1400, height: 1400, color: "rgb", alpha: false } } },
    { action: "episode.delete", payload: { episode_id: "e-01234567", confirmed: true } },
    { action: "show.delete", payload: { confirmed: true } },
    { action: "delivery.set", payload: { target_base: "https://example.com", confirmed: true } },
  ];
  for (const action of actions) expect(operationSchema.safeParse({ ...base, ...action }).success).toBe(true);
  expect(operationSchema.safeParse({ ...base, action: "show.delete", payload: { confirmed: false } }).success).toBe(false);
  expect(operationSchema.safeParse({ ...base, action: "show.delete", payload: { confirmed: true, extra: 1 } }).success).toBe(false);
  expect(operationSchema.safeParse({ ...base, action: "metadata.batch", payload: { episodes: [{ mode: "update", episode_id: "e-01234567", metadata: { ...ref, sha256: null } }] } }).success).toBe(false);
});

test("fingerprints canonical object order but preserves array order", async () => {
  const a = operationSchema.parse({ ...base, action: "show.delete", payload: { confirmed: true } });
  const b = operationSchema.parse({ action: "show.delete", payload: { confirmed: true }, expected_revision: 1, operation_id: base.operation_id, protocol_version: 1 });
  expect(await operationFingerprint("s-01234567", a)).toBe(await operationFingerprint("s-01234567", b));
  expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  for (const bad of [undefined, NaN, Infinity, [undefined], { a: undefined }, new Date()]) expect(() => canonicalJson(bad)).toThrow();
});

const episode = { episode_id: "e-01234567", mode: "update", metadata: ref, intent: "schedule",
  original_sha256: "b".repeat(64), proposed_at_ms: 1234 };
const batch = { ...base, action: "metadata.batch", payload: { episodes: [episode] } };

test("guarded operations fingerprint consent and require distinct, guarded targets", async () => {
  const submit = (item: unknown) => ({ ...batch, payload: { episodes: [item] } });
  const original = guardedOperationSchema.parse(batch);
  const forced = guardedOperationSchema.parse(submit({ ...episode, confirm_withdrawal: true }));
  expect(await operationFingerprint("s-01234567", original)).not.toBe(await operationFingerprint("s-01234567", forced));
  for (const change of [{ original_sha256: undefined }, { original_sha256: "x".repeat(64) },
    { guid: "changed" }, { intent: "edit" }, { proposed_at_ms: null }, { intent: "publish", confirm_withdrawal: true }]) {
    expect(guardedOperationSchema.safeParse(submit({ ...episode, ...change })).success).toBe(false);
  }
  for (const payload of [{ episodes: [] }, { episodes: [episode, episode] },
    { episodes: [episode], confirm_show_stop: true }, { episodes: [], show: { mode: "update", metadata: ref } }]) {
    expect(guardedOperationSchema.safeParse({ ...batch, payload }).success).toBe(false);
  }
  const create = { mode: "create", metadata: ref, episode_id: episode.episode_id, guid: "urn:uuid:" + base.operation_id };
  expect(guardedOperationSchema.safeParse(submit(create)).success).toBe(true);
  expect(guardedOperationSchema.safeParse(submit({ ...create, original_sha256: ref.sha256 })).success).toBe(false);
});

test("preview uses inline TOML and the same guards, without staged references", () => {
  const { metadata, ...update } = episode;
  const preview = (toml: string) => ({ protocol_version: 1, payload: { episodes: [{ ...update, toml }] } });
  expect(previewRequestSchema.safeParse(preview("publish = true")).success).toBe(true);
  expect(previewRequestSchema.safeParse(preview("あ".repeat(90000))).success).toBe(false);
  expect(previewRequestSchema.safeParse({ protocol_version: 1, payload: batch.payload }).success).toBe(false);
  expect(previewResponseSchema.safeParse({ protocol_version: 4, observed_at_ms: 1, changes: [
    { episode_id: episode.episode_id, fields: ["published_at"], feed: "remove", audio: "remove", consent: "force" },
  ] }).success).toBe(true);
  const unchanged = { protocol_version: 1, operation_id: base.operation_id, acceptance: "unchanged", revision: 2 };
  expect(guardedResponseSchema.safeParse(unchanged).success).toBe(true);
  expect(guardedResponseSchema.safeParse({ ...unchanged, accepted_revision: 3 }).success).toBe(false);
});

test("management reads require explicit state and enforce page bounds", () => {
  const state = { protocol_version: 4, show_id: "s-01234567", revision: 3, publish: false, restore_hold: false, withdrawal: "failed" };
  const page = { ...state, observed_at_ms: 123, episodes: [], next_cursor: null };
  expect(episodePageSchema.safeParse(page).success).toBe(true);
  expect(episodePageSchema.safeParse({ ...page, withdrawal: undefined }).success).toBe(false);
  expect(capabilitiesSchema.safeParse({ protocol_version: 1, guarded_metadata: 1 }).success).toBe(true);
  for (const query of [{ limit: 101 }, { episode_number: 0 }, { before: "2026-02-30" }, { after: "2026-01-02T00:00" },
    { sort: "random" }, { episode_id: state.show_id }, { status: "unknown" }]) {
    expect(episodePageRequestSchema.safeParse(query).success).toBe(false);
  }
  expect(episodePageRequestSchema.safeParse({ status: "publishing", limit: 100, before: "2026-03-02T19:00:00+09:00" }).success).toBe(true);
  const common = { ...state, toml: "publish = false", issues: [], sha256: ref.sha256, feed_url: null };
  const counts = { draft: 1, unpublished: 0, scheduled: 0, publishing: 0, published: 0, error: 0 };
  expect(showInfoSchema.safeParse({ ...common, counts, next_reservation: null }).success).toBe(true);
  expect(episodeInfoSchema.safeParse({ ...common, episode_id: episode.episode_id, status: "draft", guid: "test",
    title: null, episode_number: null, published_at_ms: null, audio: null, author:{value:null,source:"show"}, artwork:{value:null,source:"show"}, audio_url: null }).success).toBe(true);
});
