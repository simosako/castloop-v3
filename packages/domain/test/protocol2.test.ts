import { expect, test } from "bun:test";
import { checkV2Schema, MAX_REQUEST_BYTES, metadataV2Schema, previewV2Schema, rebuildV2Schema,
  restoreV2Schema, snapshotV2Schema, recoveryErrorV2Schema } from "../src";

const protocol_version = 2;
const toml = 'id="s-01234567"\nschema_version=1';
const payload = { show: { mode: "create", toml }, episodes: [] };
const request = { protocol_version, operation_id: crypto.randomUUID(), expected_revision: 0, action: "metadata.batch", payload };
test("preview and commit share inline guards and reject legacy references", () => {
  const preview = (show: unknown) => previewV2Schema.safeParse({ protocol_version, payload: { show, episodes: [] } }).success;
  expect(preview(payload.show)).toBe(true);
  expect(metadataV2Schema.safeParse(request).success).toBe(true);
  expect(metadataV2Schema.safeParse({ ...request, protocol_version: 1 }).success).toBe(false);
  expect(preview({ mode: "update", toml })).toBe(false);
  expect(preview({ mode: "update", toml, original_sha256: "a".repeat(64) })).toBe(true);
  expect(preview({ ...payload.show, metadata: {} })).toBe(false);
  const episodes = Array.from({ length: 4 }, (_, i) => ({ mode: "create", episode_id: "e-0000000" + i,
    guid: crypto.randomUUID(), toml: "あ".repeat(87381) }));
  expect(metadataV2Schema.safeParse({ ...request, payload: { episodes } }).success).toBe(false);
});
test("page budget includes escaped bytes, cursor and envelope", () => {
  const page = { protocol_version, revision: 1, show_id: "s-01234567", next_cursor: "次", probes: 50,
    incomplete: false, issues: [{ code: "missing", path: "", message: 'あ"\n', severity: "error" }] };
  page.issues[0].message += "x".repeat(MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(page)));
  expect(checkV2Schema.safeParse(page).success).toBe(true);
  page.issues[0].message += "x";
  expect(checkV2Schema.safeParse(page).success).toBe(false);
  expect(checkV2Schema.safeParse({ ...page, probes: 51, issues: [] }).success).toBe(false);
  const { revision, show_id, next_cursor } = page;
  expect(snapshotV2Schema.safeParse({ protocol_version, revision, show_id, next_cursor,
    entries: [{ episode_id: null, deleted: false, toml, sha256: "a".repeat(64) }] }).success).toBe(true);
});
test("PITR targets are exclusive and reset requires both consents and attempt identity", () => {
  const start = { protocol_version, action: "start", bookmark: "bookmark", confirmed: true };
  expect(restoreV2Schema.safeParse(start).success).toBe(true);
  expect(restoreV2Schema.safeParse({ ...start, time: "2026-01-01T00:00:00Z" }).success).toBe(false);
  const attempt = { protocol_version, hold_id: crypto.randomUUID(), attempt_id: crypto.randomUUID(), revision: 1, evaluation_time_ms: 0 };
  const reset = { ...attempt, action: "reset", confirm_publication: true, confirm_downtime: true };
  expect(rebuildV2Schema.safeParse(reset).success).toBe(true);
  for (const key of ["attempt_id", "hold_id", "confirm_publication", "confirm_downtime"])
    expect(rebuildV2Schema.safeParse({ ...reset, [key]: undefined }).success).toBe(false);
  for (const action of ["verify", "copy"]) expect(rebuildV2Schema.safeParse({ ...attempt, action, offset: 0 }).success).toBe(true);
  expect(recoveryErrorV2Schema.safeParse({ protocol_version, code: "stale_attempt", message: "Start again", next_action: "preview" }).success).toBe(true);
});
