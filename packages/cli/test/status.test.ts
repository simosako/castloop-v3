import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { MANAGEMENT_PROTOCOL, type EpisodeSummary, type MutationV4 } from "@podaerie/domain";
import { setConfigValue } from "../src/config";
import { collectWorkspaceStatus, renderWorkspaceStatusText } from "../src/status";
import { initWorkspace, newEpisode, newShow, savePendingOperation } from "../src/workspace";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const cliBundle = resolve(TEST_DIR, "../../../dist/podaerie.mjs");

async function runCli(root: string, envOverrides: Record<string, string | undefined>, ...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  delete env.PODAERIE_ADMIN_TOKEN;
  delete env.PODAERIE_PROFILE;
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const { code, stdout, stderr } = await spawnCapture(process.execPath, [cliBundle, ...args], { cwd: root, env });
  return { code, stdout, stderr };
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
    } else {
      result[rel] = createHash("sha256").update(await readFile(full)).digest("hex");
    }
  }
  return result;
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function episodeId(index: number): string {
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  let n = index;
  let out = "";
  for (let i = 0; i < 8; i++) {
    out = alphabet[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return `e-${out}`;
}

function makeEpisode(
  index: number,
  status: EpisodeSummary["status"],
  published_at_ms: number | null = null,
): EpisodeSummary {
  return {
    episode_id: episodeId(index),
    title: `Episode ${index}`,
    episode_number: index + 1,
    status,
    published_at_ms,
    sha256: "a".repeat(64),
  };
}

test("collectWorkspaceStatus reports empty workspace with exit 0 when discovery and local workspace are empty", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-empty-"));
  dirs.push(root);
  await initWorkspace(root);

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (path === "/v1/shows") {
        return Response.json({ protocol_version: MANAGEMENT_PROTOCOL, shows: [], issues: [], incomplete: false, next_cursor: null });
      }
      return new Response(null, { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const report = await collectWorkspaceStatus(root, {}, { env: { PODAERIE_ADMIN_TOKEN: "test-token", XDG_CONFIG_HOME: join(root, "cfg") } });
    expect(report.exit_code).toBe(0);
    expect(report.issues).toEqual([]);
    expect(report.data?.empty).toBe(true);
    expect(report.data?.shows).toEqual([]);
    expect(report.data?.remote).toEqual({ state: "complete", discovery: "complete" });
    const text = renderWorkspaceStatusText(report);
    expect(text.stdout.join("\n")).toContain("Empty workspace");
    expect(text.stderr).toEqual([]);
  } finally {
    server.stop(true);
  }
});

test("collectWorkspaceStatus merges local-only and multiple remote Shows, paginates >100 Episodes using first observed_at_ms, and surfaces overdue, next release, errors, holds, and withdrawal", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-multi-"));
  dirs.push(root);
  await initWorkspace(root);

  const localDraft = await newShow(root);
  const showPaged = "s-01234567";
  const showStopped = "s-12345678";
  const showDeleted = "s-23456789";

  const observedPage1 = Date.parse("2030-01-02T12:00:00.000Z");
  const observedPage2 = Date.parse("2030-01-04T12:00:00.000Z"); // intentionally later to prove first observed_at_ms is used!
  const overdueTime = Date.parse("2030-01-02T11:00:00.000Z");
  const earliestFuture = Date.parse("2030-01-03T10:00:00.000Z"); // future vs page 1, past vs page 2!
  const laterFuture = Date.parse("2030-01-05T10:00:00.000Z");

  // Build 125 episodes across 2 pages (100 + 25)
  const pagedEpisodes: EpisodeSummary[] = [];
  for (let i = 0; i < 120; i++) pagedEpisodes.push(makeEpisode(i, "published", Date.parse("2029-12-01T00:00:00.000Z")));
  const epOverdue = makeEpisode(120, "scheduled", overdueTime);
  const epNext = makeEpisode(121, "scheduled", earliestFuture); // on page 2!
  const epLater = makeEpisode(122, "scheduled", laterFuture);
  const epError = makeEpisode(123, "error", null);
  const epDraft = makeEpisode(124, "draft", null);
  pagedEpisodes.push(epOverdue, epNext, epLater, epError, epDraft);

  const requestedPaths: string[] = [];
  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requestedPaths.push(url.pathname + url.search);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          shows: [
            { show_id: showPaged, revision: 12, deleted: false },
            { show_id: showStopped, revision: 4, deleted: false, restore_hold: true },
            { show_id: showDeleted, revision: 2, deleted: true },
          ],
          issues: [],
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showPaged}/episodes`) {
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          return Response.json({
            protocol_version: MANAGEMENT_PROTOCOL,
            show_id: showPaged,
            revision: 12,
            publish: true,
            restore_hold: false,
            withdrawal: null,
            observed_at_ms: observedPage1,
            episodes: pagedEpisodes.slice(0, 100),
            next_cursor: "page-2",
          });
        }
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showPaged,
          revision: 12,
          publish: true,
          restore_hold: false,
          withdrawal: null,
          observed_at_ms: observedPage2,
          episodes: pagedEpisodes.slice(100),
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showStopped}/episodes`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showStopped,
          revision: 4,
          publish: false,
          restore_hold: true,
          withdrawal: "failed",
          observed_at_ms: observedPage1,
          episodes: [makeEpisode(200, "unpublished", null)],
          next_cursor: null,
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const env = { PODAERIE_ADMIN_TOKEN: "test-token", XDG_CONFIG_HOME: join(root, "cfg") };
    const report = await collectWorkspaceStatus(root, {}, { env });

    // All requested sources succeeded -> exit 0 even with findings (overdue, error, stopped, hold, withdrawal).
    expect(report.exit_code).toBe(0);
    expect(report.data?.empty).toBe(false);
    expect(report.data?.remote).toEqual({ state: "complete", discovery: "complete" });
    expect(report.data?.shows.map(s => s.show_id)).toEqual([localDraft, showPaged, showStopped].sort());
    expect(report.data?.shows.some(s => s.show_id === showDeleted)).toBe(false);

    const pagedEntry = report.data!.shows.find(s => s.show_id === showPaged)!;
    expect(pagedEntry.remote).toMatchObject({
      state: "available",
      revision: 12,
      observed_at_ms: observedPage1,
      observed_at: "2030-01-02T12:00:00.000Z",
      publish: true,
      restore_hold: false,
      withdrawal: null,
      counts: { draft: 1, unpublished: 0, scheduled: 3, publishing: 0, published: 120, error: 1 },
      overdue_episode_ids: [epOverdue.episode_id],
      error_episode_ids: [epError.episode_id],
      next_release: {
        episode_id: epNext.episode_id,
        published_at_ms: earliestFuture,
        published_at: "2030-01-03T10:00:00.000Z",
        timezone: "UTC",
      },
    });

    const stoppedEntry = report.data!.shows.find(s => s.show_id === showStopped)!;
    expect(stoppedEntry.remote).toMatchObject({
      state: "available",
      publish: false,
      restore_hold: true,
      withdrawal: "failed",
      counts: { draft: 0, unpublished: 1, scheduled: 0, publishing: 0, published: 0, error: 0 },
      overdue_episode_ids: [],
      error_episode_ids: [],
      next_release: null,
    });

    const draftEntry = report.data!.shows.find(s => s.show_id === localDraft)!;
    expect(draftEntry.remote.state).toBe("local_only");
    expect(draftEntry.remote.counts).toBeNull();
    expect(draftEntry.local.changes?.new).toEqual([`${localDraft}/show.toml`]);

    // Filter with --show: must NOT query /v1/shows or unrelated Shows.
    requestedPaths.length = 0;
    const filtered = await collectWorkspaceStatus(root, { show: showStopped }, { env });
    expect(filtered.exit_code).toBe(0);
    expect(filtered.data?.shows.map(s => s.show_id)).toEqual([showStopped]);
    expect(requestedPaths.some(p => p === "/v1/shows")).toBe(false);
    expect(requestedPaths.some(p => p.includes(showPaged))).toBe(false);
    expect(requestedPaths.some(p => p.includes(showStopped))).toBe(true);
  } finally {
    server.stop(true);
  }
});

test("collectWorkspaceStatus rejects mixed revisions across Episode pages and preserves partial remote results", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-mixed-"));
  dirs.push(root);
  await initWorkspace(root);

  const showGood = "s-01234567";
  const showMixed = "s-12345678";
  const now = Date.parse("2030-01-02T12:00:00.000Z");

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          shows: [
            { show_id: showGood, revision: 3, deleted: false },
            { show_id: showMixed, revision: 5, deleted: false },
          ],
          issues: [],
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showGood}/episodes`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showGood,
          revision: 3,
          publish: true,
          restore_hold: false,
          withdrawal: null,
          observed_at_ms: now,
          episodes: [makeEpisode(1, "published", now - 1000)],
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showMixed}/episodes`) {
        const cursor = url.searchParams.get("cursor");
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showMixed,
          revision: cursor ? 6 : 5, // mixed revision on page 2!
          publish: true,
          restore_hold: false,
          withdrawal: null,
          observed_at_ms: now,
          episodes: [makeEpisode(cursor ? 2 : 1, "published", now - 1000)],
          next_cursor: cursor ? null : "next",
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const report = await collectWorkspaceStatus(root, {}, { env: { PODAERIE_ADMIN_TOKEN: "test-token", XDG_CONFIG_HOME: join(root, "cfg") } });

    expect(report.exit_code).toBe(1);
    expect(report.data?.remote).toEqual({ state: "partial", discovery: "complete" });
    const good = report.data!.shows.find(s => s.show_id === showGood)!;
    const mixed = report.data!.shows.find(s => s.show_id === showMixed)!;
    expect(good.remote.state).toBe("available");
    expect(good.remote.counts?.published).toBe(1);
    expect(mixed.remote.state).toBe("unavailable");
    expect(mixed.remote.counts).toBeNull();
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "mixed_revision", severity: "error", path: showMixed }),
      ]),
    );
  } finally {
    server.stop(true);
  }
});

test("collectWorkspaceStatus distinguishes incomplete discovery from local-only drafts", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-status-incomplete-"));
  dirs.push(root);
  await initWorkspace(root);
  const localShow = await newShow(root);

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          shows: [],
          issues: [{ code: "dependency_unavailable", path: "s-99999999", message: "Secret leak test", severity: "error" }],
          incomplete: true,
          next_cursor: null,
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const report = await collectWorkspaceStatus(root, {}, { env: { PODAERIE_ADMIN_TOKEN: "test-token", XDG_CONFIG_HOME: join(root, "cfg") } });

    expect(report.exit_code).toBe(1);
    expect(report.data?.remote).toEqual({ state: "failed", discovery: "incomplete" });
    expect(report.data?.empty).toBe(false);
    // Because discovery was incomplete, localShow must NOT be assumed local_only — its remote state is unavailable.
    expect(report.data?.shows[0]?.remote.state).toBe("unavailable");
    expect(report.data?.shows[0]?.remote.counts).toBeNull();
    expect(JSON.stringify(report)).not.toContain("Secret leak test");
  } finally {
    server.stop(true);
  }
});

test("CLI status --local skips network and credentials, allows read-only access during ID recovery, and leaves write guards unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cli-status-local-"));
  dirs.push(root);
  await initWorkspace(root);

  const showId = await newShow(root);
  const epId = await newEpisode(root, showId);
  const showTomlPath = join(root, showId, "show.toml");
  const showBytes = await readFile(showTomlPath);
  const sentinelCred = "SENTINEL_CORRUPT_CRED_SECRET_111";
  const sentinelEnvToken = "SENTINEL_ENV_ADMIN_TOKEN_222";
  const sentinelReceipt = "SENTINEL_PENDING_TOML_SECRET_333";

  // Put a synced baseline for show.toml then edit it, leave episode.toml as new.
  await writeFile(
    join(root, ".podaerie", "state.json"),
    JSON.stringify({
      version: 1,
      shows: {
        [showId]: {
          revision: 1,
          files: { "show.toml": { sha256: createHash("sha256").update(showBytes).digest("hex"), deleted: false } },
        },
      },
    }),
  );
  await writeFile(showTomlPath, `${showBytes.toString("utf8")}\n# modified locally\n`);

  const op: MutationV4 = {
    protocol_version: MANAGEMENT_PROTOCOL,
    operation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expected_revision: 1,
    action: "metadata.batch",
    payload: {
      show: { mode: "create", toml: `schema_version = 1\nid = "${showId}"\ndescription = "${sentinelReceipt}"\n` },
      episodes: [],
    },
  };
  await savePendingOperation(root, showId, op);

  // Interrupted ID recovery record
  await writeFile(
    join(root, ".podaerie", "reidentify.json"),
    JSON.stringify({
      version: 1,
      kind: "episode",
      showId,
      oldId: epId,
      newId: "e-zzzzzzzz",
      files: [{ relative: "episode.toml", original: Buffer.from("a").toString("base64"), replacement: Buffer.from("b").toString("base64") }],
    }),
  );

  // Deliberately corrupt credentials.toml — --local MUST NOT read it.
  await mkdir(join(root, "config", "podaerie"), { recursive: true });
  await writeFile(join(root, "config", "podaerie", "credentials.toml"), `admin_token = "${sentinelCred}"\nbroken = [`);

  let networkRequests = 0;
  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      networkRequests++;
      return new Response("should not be called", { status: 500 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const before = await snapshotTree(root);

    const textRes = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelEnvToken }, "status", "--local");
    const jsonRes = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelEnvToken }, "status", "--local", "--json");
    const after = await snapshotTree(root);

    expect(after).toEqual(before);
    expect(networkRequests).toBe(0);
    expect(textRes.code).toBe(0);
    expect(textRes.stderr).toBe("");
    expect(textRes.stdout).toContain("remote inspection skipped");
    expect(textRes.stdout).toContain(`${showId}/show.toml`);
    expect(textRes.stdout).toContain(`${showId}/${epId}/episode.toml`);
    expect(textRes.stdout).toContain(op.operation_id);
    expect(textRes.stdout).toContain("podaerie operation recover-local");
    expect(textRes.stdout).toContain("does not prove whether the server accepted or rejected");

    expect(jsonRes.code).toBe(0);
    expect(jsonRes.stderr).toBe("");
    const parsed = JSON.parse(jsonRes.stdout);
    expect(parsed).toMatchObject({
      version: 1,
      command: "status",
      exit_code: 0,
      data: {
        mode: "local",
        remote: { state: "skipped", discovery: "skipped" },
        local: {
          baseline: "available",
          pending_operations: [{ operation_id: op.operation_id, show_id: showId, action: "metadata.batch" }],
          local_recovery: { required: true, readable: true, kind: "episode", show_id: showId, old_id: epId, new_id: "e-zzzzzzzz" },
        },
      },
    });

    for (const stream of [textRes.stdout, textRes.stderr, jsonRes.stdout, jsonRes.stderr]) {
      expect(stream).not.toContain(sentinelCred);
      expect(stream).not.toContain(sentinelEnvToken);
      expect(stream).not.toContain(sentinelReceipt);
    }

    // Write commands MUST remain blocked by the interrupted-ID guard!
    const blockedNew = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelEnvToken }, "show", "new");
    expect(blockedNew.code).toBe(1);
    expect(blockedNew.stderr).toContain("recover-local");
    const blockedUpdate = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelEnvToken }, "show", "update", showId, "--title", "Blocked", "--json");
    expect(blockedUpdate.code).toBe(1);
    expect(JSON.parse(blockedUpdate.stdout)).toMatchObject({
      exit_code: 1,
      issues: [expect.objectContaining({ code: "local_recovery_required" })],
    });
  } finally {
    server.stop(true);
  }
}, 30000);

test("CLI status online makes only GET requests, handles partial failures, missing/corrupt credentials, invalid IDs, and prevents sentinel secret leakage", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cli-status-online-"));
  dirs.push(root);
  await initWorkspace(root);

  const localShow = await newShow(root);
  const showOk = "s-01234567";
  const showFail = "s-12345678";
  const sentinelToken = "SENTINEL_ONLINE_TOKEN_444";
  const sentinelServerBody = "SENTINEL_REMOTE_ERROR_BODY_555";
  const sentinelCorruptCred = "SENTINEL_CORRUPT_CRED_FILE_666";

  const methods: string[] = [];
  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      methods.push(request.method);
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          shows: [
            { show_id: showOk, revision: 2, deleted: false },
            { show_id: showFail, revision: 2, deleted: false },
          ],
          issues: [],
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showOk}/episodes`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showOk,
          revision: 2,
          publish: true,
          restore_hold: false,
          withdrawal: null,
          observed_at_ms: Date.parse("2030-01-02T12:00:00.000Z"),
          episodes: [makeEpisode(1, "scheduled", Date.parse("2030-01-03T10:00:00.000Z"))],
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showFail}/episodes`) {
        return Response.json(
          { issues: [{ code: "internal", message: `${sentinelServerBody} token=${sentinelToken}` }] },
          { status: 500 },
        );
      }
      return new Response(null, { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);

    // 1. Partial remote failure (one Show succeeds, one fails with secret in error body)
    const partialJson = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelToken }, "status", "--json");
    const partialText = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelToken }, "status");
    expect(methods.every(m => m === "GET")).toBe(true);
    expect(partialJson.code).toBe(1);
    expect(partialJson.stderr).toBe("");
    const parsedPartial = JSON.parse(partialJson.stdout);
    expect(parsedPartial).toMatchObject({
      version: 1,
      command: "status",
      exit_code: 1,
      data: {
        mode: "online",
        remote: { state: "partial", discovery: "complete" },
      },
    });
    const okEntry = parsedPartial.data.shows.find((s: { show_id: string }) => s.show_id === showOk);
    const failEntry = parsedPartial.data.shows.find((s: { show_id: string }) => s.show_id === showFail);
    const localEntry = parsedPartial.data.shows.find((s: { show_id: string }) => s.show_id === localShow);
    expect(okEntry.remote.counts.scheduled).toBe(1);
    expect(okEntry.remote.next_release.published_at).toBe("2030-01-03T10:00:00.000Z");
    expect(failEntry.remote.state).toBe("unavailable");
    expect(failEntry.remote.counts).toBeNull();
    expect(localEntry.remote.state).toBe("local_only");
    expect(localEntry.local.changes.new).toEqual([`${localShow}/show.toml`]);

    expect(partialText.code).toBe(1);
    expect(partialText.stdout).toContain("Recorded publication status does not verify live delivery");
    expect(partialText.stdout).toContain("check --show <show> --delivery");
    expect(partialText.stdout).toContain("2030-01-03T10:00:00.000Z (UTC)");
    expect(partialText.stdout).toContain("unknown (remote status unavailable)");
    expect(partialText.stderr).toContain("remote_request_failed");
    for (const stream of [partialJson.stdout, partialJson.stderr, partialText.stdout, partialText.stderr]) {
      expect(stream).not.toContain(sentinelToken);
      expect(stream).not.toContain(sentinelServerBody);
    }

    // 2. Missing credentials preserve local results and exit 1
    const missingCreds = await runCli(root, {}, "status", "--json");
    expect(missingCreds.code).toBe(1);
    expect(missingCreds.stderr).toBe("");
    const parsedMissing = JSON.parse(missingCreds.stdout);
    expect(parsedMissing).toMatchObject({
      version: 1,
      command: "status",
      exit_code: 1,
      data: {
        shows: [expect.objectContaining({ show_id: localShow, remote: expect.objectContaining({ state: "unavailable", counts: null }) })],
      },
      issues: expect.arrayContaining([expect.objectContaining({ code: "credentials_missing", severity: "error" })]),
    });

    // 3. Corrupt credentials.toml does not leak secrets on stdout or stderr
    await mkdir(join(root, "config", "podaerie"), { recursive: true });
    await writeFile(join(root, "config", "podaerie", "credentials.toml"), `admin_token = "${sentinelCorruptCred}"\ninvalid = [`);
    const corruptCredJson = await runCli(root, {}, "status", "--json");
    const corruptCredText = await runCli(root, {}, "status");
    expect(corruptCredJson.code).toBe(1);
    expect(corruptCredText.code).toBe(1);
    for (const stream of [corruptCredJson.stdout, corruptCredJson.stderr, corruptCredText.stdout, corruptCredText.stderr]) {
      expect(stream).not.toContain(sentinelCorruptCred);
    }

    // 4. Invalid --show exits 2 without querying any Show
    const callsBeforeInvalid = methods.length;
    for (const bad of ["bad", ""]) {
      const invalidJson = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelToken }, "status", "--show", bad, "--json");
      const invalidText = await runCli(root, { PODAERIE_ADMIN_TOKEN: sentinelToken }, "status", "--show", bad);
      expect(invalidJson.code).toBe(2);
      expect(invalidJson.stderr).toBe("");
      expect(JSON.parse(invalidJson.stdout)).toMatchObject({
        version: 1,
        command: "status",
        data: null,
        exit_code: 2,
        issues: [expect.objectContaining({ code: "invalid_show_id", severity: "error" })],
      });
      expect(invalidText.code).toBe(2);
      expect(invalidText.stdout).toBe("");
      expect(invalidText.stderr).toContain("Invalid show ID");
    }
    expect(methods.length).toBe(callsBeforeInvalid);
  } finally {
    server.stop(true);
  }
}, 30000);

test("CLI status and status --local stay read-only on a fresh clone without state.json and guide to podaerie pull", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cli-status-fresh-clone-"));
  dirs.push(root);
  await initWorkspace(root);
  const showId = await newShow(root);
  await rm(join(root, ".podaerie", "state.json"));

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
      if (url.pathname === "/v1/shows") {
        return Response.json({ protocol_version: 4, shows: [], issues: [], incomplete: false, next_cursor: null });
      }
      return new Response("not found", { status: 404 });
    },
  });

  try {
    await setConfigValue(root, "management_url", server.url.origin);
    const before = await snapshotTree(root);

    const localJson = await runCli(root, {}, "status", "--local", "--json");
    const localText = await runCli(root, {}, "status", "--local");
    const onlineJson = await runCli(root, { PODAERIE_ADMIN_TOKEN: "test-token" }, "status", "--json");
    const onlineText = await runCli(root, { PODAERIE_ADMIN_TOKEN: "test-token" }, "status");

    // Read-only guarantee: state.json must NOT be created.
    expect(await snapshotTree(root)).toEqual(before);

    for (const res of [localJson, onlineJson]) {
      expect(res.code).toBe(1);
      expect(res.stderr).toBe("");
      const parsed = JSON.parse(res.stdout);
      expect(parsed).toMatchObject({
        version: 1,
        command: "status",
        exit_code: 1,
        data: {
          local: { baseline: "unavailable" },
          shows: [expect.objectContaining({ show_id: showId })],
        },
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: "baseline_unavailable",
            severity: "error",
            path: ".podaerie/state.json",
            next_action: "Run podaerie pull to initialize the local baseline.",
          }),
        ]),
      });
    }

    for (const res of [localText, onlineText]) {
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("baseline_unavailable");
      expect(res.stderr).toContain("Run podaerie pull to initialize the local baseline.");
    }
  } finally {
    server.stop(true);
  }
}, 20000);
