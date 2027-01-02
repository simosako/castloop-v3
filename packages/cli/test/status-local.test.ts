import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { MANAGEMENT_PROTOCOL, type MutationV4 } from "@podaerie/domain";
import { inspectInterruptedReidentification, inspectLocalShows, inspectLocalWorkspace, inspectPendingOperations } from "../src/status-local";
import { abandonPendingOperation, initWorkspace, newEpisode, newShow, savePendingOperation } from "../src/workspace";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

async function snapshotTree(root: string, prefix = ""): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(root, rel);
    if (entry.isDirectory()) {
      result[rel] = "dir";
      Object.assign(result, await snapshotTree(root, rel));
    } else if (entry.isSymbolicLink()) {
      result[rel] = "symlink";
    } else {
      result[rel] = `file:${sha256(await readFile(full))}`;
    }
  }
  return result;
}

test("inspectLocalShows classifies new, edited, missing, and unchanged TOML files", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-local-"));
  dirs.push(root);
  await initWorkspace(root);

  const showA = await newShow(root);
  const epUnchanged = await newEpisode(root, showA);
  const epEdited = await newEpisode(root, showA);
  const epMissing = await newEpisode(root, showA);
  const epNew = await newEpisode(root, showA);
  const epDeleted = await newEpisode(root, showA);
  const showDraft = await newShow(root);

  const showABytes = await readFile(join(root, showA, "show.toml"));
  const epUnchangedBytes = await readFile(join(root, showA, epUnchanged, "episode.toml"));
  const epEditedOriginal = await readFile(join(root, showA, epEdited, "episode.toml"));
  const epMissingBytes = await readFile(join(root, showA, epMissing, "episode.toml"));
  const epDeletedBytes = await readFile(join(root, showA, epDeleted, "episode.toml"));

  // Record a synced baseline where showA has local_sha256 matching current bytes,
  // epUnchanged matches sha256, epEdited will diverge, epMissing will be removed locally,
  // epDeleted is tombstoned remotely (so removing it locally must NOT flag as missing).
  await writeFile(
    join(root, ".podaerie", "state.json"),
    JSON.stringify({
      version: 1,
      shows: {
        [showA]: {
          revision: 3,
          files: {
            "show.toml": { sha256: "0".repeat(64), local_sha256: sha256(showABytes), deleted: false },
            [`${epUnchanged}/episode.toml`]: { sha256: sha256(epUnchangedBytes), deleted: false },
            [`${epEdited}/episode.toml`]: { sha256: sha256(epEditedOriginal), deleted: false },
            [`${epMissing}/episode.toml`]: { sha256: sha256(epMissingBytes), deleted: false },
            [`${epDeleted}/episode.toml`]: { sha256: sha256(epDeletedBytes), deleted: true },
          },
        },
      },
    }),
  );

  await writeFile(join(root, showA, epEdited, "episode.toml"), `${epEditedOriginal.toString("utf8")}\n# edited locally\n`);
  await unlink(join(root, showA, epMissing, "episode.toml"));
  await unlink(join(root, showA, epDeleted, "episode.toml"));

  const all = await inspectLocalShows(root);
  expect(all.baseline).toBe("available");
  expect(all.issues).toEqual([]);
  expect(Object.keys(all.shows).sort()).toEqual([showA, showDraft].sort());

  expect(all.shows[showA]).toEqual({
    present: true,
    baseline: "available",
    changes: {
      new: [`${showA}/${epNew}/episode.toml`],
      edited: [`${showA}/${epEdited}/episode.toml`],
      missing: [`${showA}/${epMissing}/episode.toml`],
      unchanged_count: 2,
    },
  });

  expect(all.shows[showDraft]).toEqual({
    present: true,
    baseline: "none",
    changes: {
      new: [`${showDraft}/show.toml`],
      edited: [],
      missing: [],
      unchanged_count: 0,
    },
  });

  // Filtering by --show restricts inspection to only that Show.
  const single = await inspectLocalShows(root, showA);
  expect(Object.keys(single.shows)).toEqual([showA]);
  expect(single.shows[showA]).toEqual(all.shows[showA]);
});

test("inspectLocalShows reports unavailable baselines without losing local Show discovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-nobase-"));
  dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);

  // Missing state.json points to podaerie pull without creating state.json
  await unlink(join(root, ".podaerie", "state.json"));
  const beforeMissing = await snapshotTree(root);
  const missing = await inspectLocalShows(root);
  expect(await snapshotTree(root)).toEqual(beforeMissing);
  expect(missing.baseline).toBe("unavailable");
  expect(missing.shows[showId]).toEqual({ present: true, baseline: "unavailable", changes: null });
  expect(missing.issues).toEqual([
    expect.objectContaining({
      code: "baseline_unavailable",
      severity: "error",
      path: ".podaerie/state.json",
      message: expect.stringContaining("missing"),
      next_action: "Run podaerie pull to initialize the local baseline.",
    }),
  ]);

  // Unreadable state.json (e.g. symlink) reports read failure with inspect guidance without leaking target
  const linkTarget = join(root, "link-secret.json");
  await writeFile(linkTarget, "SENTINEL_SYMLINK_STATE_SECRET");
  await symlink(linkTarget, join(root, ".podaerie", "state.json"));
  const unreadable = await inspectLocalShows(root);
  expect(unreadable.baseline).toBe("unavailable");
  expect(JSON.stringify(unreadable)).not.toContain("SENTINEL_SYMLINK_STATE_SECRET");
  expect(unreadable.issues).toEqual([
    expect.objectContaining({
      code: "baseline_unavailable",
      severity: "error",
      path: ".podaerie/state.json",
      next_action: expect.stringContaining("Inspect .podaerie/state.json"),
    }),
  ]);
  await unlink(join(root, ".podaerie", "state.json"));

  // Corrupt JSON in state.json (must not leak raw contents)
  const sentinel = "SENTINEL_CORRUPT_STATE_SECRET";
  await writeFile(join(root, ".podaerie", "state.json"), `{ "broken": "${sentinel}"`);
  const corrupt = await inspectLocalShows(root);
  expect(corrupt.baseline).toBe("unavailable");
  expect(corrupt.shows[showId]).toEqual({ present: true, baseline: "unavailable", changes: null });
  expect(JSON.stringify(corrupt)).not.toContain(sentinel);
  expect(corrupt.issues[0]?.code).toBe("baseline_unavailable");
  expect(corrupt.issues[0]?.next_action).toContain("Inspect .podaerie/state.json");

  // Schema-invalid state.json
  await writeFile(join(root, ".podaerie", "state.json"), JSON.stringify({ version: 99, shows: {} }));
  const invalid = await inspectLocalShows(root);
  expect(invalid.baseline).toBe("unavailable");
  expect(invalid.issues[0]?.code).toBe("baseline_unavailable");
});

test("inspectLocalWorkspace separates pending receipts and interrupted ID recovery, ignores abandoned receipts, handles corrupt receipts without leakage, and does not mutate workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-receipts-"));
  dirs.push(root);
  await initWorkspace(root);

  const showA = await newShow(root);
  const showB = await newShow(root);
  const epA = await newEpisode(root, showA);

  const secretPayload = "SENTINEL_RECEIPT_BODY_SECRET_999";
  const secretCorrupt = "SENTINEL_CORRUPT_RECEIPT_SECRET_888";
  const secretReidentify = "SENTINEL_REIDENTIFY_TOML_SECRET_777";
  const secretToml = "SENTINEL_LOCAL_TOML_SECRET_666";

  await writeFile(join(root, showA, "show.toml"), `schema_version = 1\nid = "${showA}"\ntitle = "${secretToml}"\n`);

  const opValidA: MutationV4 = {
    protocol_version: MANAGEMENT_PROTOCOL,
    operation_id: "11111111-1111-4111-8111-111111111111",
    expected_revision: 1,
    action: "metadata.batch",
    payload: {
      show: { mode: "create", toml: `schema_version = 1\nid = "${showA}"\ndescription = "${secretPayload}"\n` },
      episodes: [],
    },
  };
  const opValidB: MutationV4 = {
    protocol_version: MANAGEMENT_PROTOCOL,
    operation_id: "22222222-2222-4222-8222-222222222222",
    expected_revision: 1,
    action: "show.delete",
    payload: { confirmed: true },
  };
  const opAbandoned: MutationV4 = {
    protocol_version: MANAGEMENT_PROTOCOL,
    operation_id: "33333333-3333-4333-8333-333333333333",
    expected_revision: 1,
    action: "show.delete",
    payload: { confirmed: true },
  };

  await savePendingOperation(root, showA, opValidA);
  await savePendingOperation(root, showB, opValidB);
  await savePendingOperation(root, showA, opAbandoned);
  await abandonPendingOperation(root, opAbandoned.operation_id);

  // Add a corrupt receipt alongside the valid ones and a symlink receipt.
  const corruptId = "44444444-4444-4444-8444-444444444444";
  await writeFile(join(root, ".podaerie", "pending", `${corruptId}.json`), `{"not_valid": "${secretCorrupt}"`);
  await symlink(join(root, showA, "show.toml"), join(root, ".podaerie", "pending", "55555555-5555-4555-8555-555555555555.json"));

  // Add an interrupted episode ID-change recovery record containing sensitive base64 TOML.
  const newEp = "e-zzzzzzzz";
  const journal = {
    version: 1,
    kind: "episode",
    showId: showA,
    oldId: epA,
    newId: newEp,
    files: [
      {
        relative: "episode.toml",
        original: Buffer.from(`title = "${secretReidentify}"\n`).toString("base64"),
        replacement: Buffer.from(`title = "${secretReidentify}"\n`).toString("base64"),
      },
    ],
  };
  await writeFile(join(root, ".podaerie", "reidentify.json"), JSON.stringify(journal));

  const before = await snapshotTree(root);
  const inspected = await inspectLocalWorkspace(root);
  const after = await snapshotTree(root);

  // Read-only guarantee: workspace tree is byte-for-byte unchanged.
  expect(after).toEqual(before);

  // Active valid receipts are retained; abandoned receipt is excluded.
  expect(inspected.pending_operations).toEqual([
    {
      operation_id: opValidA.operation_id,
      show_id: showA,
      action: "metadata.batch",
      next_action: `podaerie operation retry ${opValidA.operation_id}`,
    },
    {
      operation_id: opValidB.operation_id,
      show_id: showB,
      action: "show.delete",
      next_action: `podaerie operation retry ${opValidB.operation_id}`,
    },
  ]);

  // Interrupted ID recovery is reported separately from pending operations.
  expect(inspected.local_recovery).toEqual({
    required: true,
    readable: true,
    kind: "episode",
    show_id: showA,
    old_id: epA,
    new_id: newEp,
    next_action: "podaerie operation recover-local",
  });

  // Corrupt and symlink receipts produce error issues without hiding valid receipts.
  const errorCodes = inspected.issues.filter(i => i.severity === "error").map(i => i.code);
  expect(errorCodes).toEqual(["pending_receipt_unreadable", "pending_receipt_unreadable"]);
  expect(inspected.issues.some(i => i.code === "local_recovery_required" && i.severity === "warning")).toBe(true);

  // Zero payload/secret leakage in serialized output.
  const serialized = JSON.stringify(inspected);
  for (const sentinel of [secretPayload, secretCorrupt, secretReidentify, secretToml]) {
    expect(serialized).not.toContain(sentinel);
  }

  // Filtering by showB includes only showB's pending op, keeps unreadable receipt errors,
  // and does not leak showA's IDs in local_recovery.
  const filteredB = await inspectLocalWorkspace(root, showB);
  expect(filteredB.pending_operations.map(p => p.operation_id)).toEqual([opValidB.operation_id]);
  expect(filteredB.local_recovery).toEqual({
    required: true,
    readable: true,
    next_action: "podaerie operation recover-local",
  });
  expect(JSON.stringify(filteredB)).not.toContain(showA);
  expect(JSON.stringify(filteredB)).not.toContain(epA);
  expect(filteredB.issues.filter(i => i.code === "pending_receipt_unreadable")).toHaveLength(2);
});

test("inspectPendingOperations handles valid cleanup receipts and corrupt reidentify.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-cleanup-"));
  dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  await mkdir(join(root, ".podaerie", "pending"), { recursive: true });

  const cleanupId = "66666666-6666-4666-8666-666666666666";
  await writeFile(
    join(root, ".podaerie", "pending", `cleanup-${cleanupId}.json`),
    JSON.stringify({
      version: 1,
      show_id: showId,
      request: {
        protocol_version: MANAGEMENT_PROTOCOL,
        operation_id: cleanupId,
        older_than_days: 7,
        candidates: [{ key: `${showId}/e-01234567/_versions/v1/audio.mp3`, etag: '"e"', size: 100, sha256: "a".repeat(64) }],
      },
    }),
  );

  const pendingResult = await inspectPendingOperations(root);
  expect(pendingResult.issues).toEqual([]);
  expect(pendingResult.pending).toEqual([
    {
      operation_id: cleanupId,
      show_id: showId,
      action: "cleanup.claim",
      next_action: `podaerie cleanup --show ${showId} --older-than 7`,
    },
  ]);

  const secret = "SENTINEL_BAD_REIDENTIFY";
  await writeFile(join(root, ".podaerie", "reidentify.json"), `{"corrupt": "${secret}"`);
  const recoveryResult = await inspectInterruptedReidentification(root);
  expect(recoveryResult.recovery).toMatchObject({ required: true, readable: false });
  expect(recoveryResult.issues).toEqual([
    expect.objectContaining({ code: "local_recovery_unreadable", severity: "error", path: ".podaerie/reidentify.json" }),
  ]);
  expect(JSON.stringify(recoveryResult)).not.toContain(secret);
});
