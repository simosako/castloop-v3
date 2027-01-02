import { expect, test } from "vitest";
import { chmod, mkdir, stat, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceGuide } from "../src/agents";
import { workspaceGitignore } from "../src/gitignore";
import { initWorkspace, newEpisode, newShow, savePendingOperation } from "../src/workspace";
import { setConfigValue, setSecret } from "../src/config";
import { recordAcceptedOperation } from "../src/metadata";
import type { MutationV4 as Operation } from "@podaerie/domain";
import { PNG } from "pngjs";
import { serveFetch, spawnCapture, spawnLive } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));

function hashes(input:unknown) {
  const op=input as Extract<Operation,{action:"metadata.batch"}>;
  const hash=(toml:string)=>createHash("sha256").update(toml).digest("hex");
  return [...(op.payload.show?[{episode_id:null,sha256:hash(op.payload.show.toml)}]:[]),
    ...op.payload.episodes.map(e=>({episode_id:e.episode_id,sha256:hash(e.toml)}))];
}

function info(show_id:string,revision:number,episode_id?:string,toml="source",invalid=false) {
  const base={protocol_version:4,show_id,revision,publish:false,restore_hold:false,withdrawal:null,toml,
    sha256:createHash("sha256").update(toml).digest("hex"),feed_url:null,issues:invalid?[{code:"publication_invalid",path:"show.title",message:"Required",severity:"error"}]:[]};
  return Response.json(episode_id?{...base,episode_id,title:null,episode_number:null,published_at_ms:null,status:"draft",guid:"opaque",audio:null,author:{value:null,source:"show"}, artwork:{value:null,source:"show"}, audio_url: null}:
    {...base,next_reservation:null,counts:{draft:0,unpublished:0,scheduled:0,publishing:0,published:0,error:0}});
}

const cliBundle = resolve(TEST_DIR, "../../../dist/podaerie.mjs");
const adminEnv = { PODAERIE_ADMIN_TOKEN: "admin-test" };
const uploadEnv = { ...adminEnv, PODAERIE_CLI_R2_ACCESS_KEY_ID: "test", PODAERIE_CLI_R2_SECRET_ACCESS_KEY: "test" };

async function runCli(root: string, credentials: Record<string, string>, ...args: string[]) {
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ...credentials };
  const { code, stdout: output, stderr: error } = await spawnCapture(process.execPath, [cliBundle, ...args], { cwd: root, env });
  return { code, output, error };
}

function cliCommand(root: string, credentials: Record<string, string>, ...command: string[]) {
  return (...args: string[]) => runCli(root, credentials, ...command, ...args);
}

test("CLI reports usage errors and refuses to overwrite workspace configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-usage-"));
  const run = cliCommand(root, {});
  try {
    expect((await run("--help")).code).toBe(0);
    const expectedVersion = (JSON.parse(await readFile(resolve(TEST_DIR, "../../../package.json"), "utf8")) as { version: string }).version;
    expect(await run("--version")).toMatchObject({ code: 0, output: `${expectedVersion}\n` });
    const missing = await run("episode", "info");
    expect(missing.code).toBe(2);
    expect(missing.error.match(/missing required argument/g)).toHaveLength(1);
    const missingShow = await run("episode", "new");
    expect(missingShow.code).toBe(2);
    expect(missingShow.error).toContain("No Show found in workspace");
    expect((await run("no-such-command")).code).toBe(2);
    expect(await run("init")).toEqual({ code: 0, output: "Initialized workspace.\n", error: "" });
    const guide = join(root, "AGENTS.md");
    const ignore = join(root, ".gitignore");
    expect(await readFile(guide, "utf8")).toBe(workspaceGuide);
    expect(await readFile(ignore, "utf8")).toBe(workspaceGitignore);
    await rm(guide);
    await rm(ignore);
    const config = join(root, ".podaerie/config.toml");
    await writeFile(config, "# user configuration");
    expect((await run("init")).code).not.toBe(0);
    expect(await readdir(root)).not.toContain("AGENTS.md");
    expect(await readdir(root)).not.toContain(".gitignore");
    const existing = await mkdtemp(join(root, "existing-"));
    await writeFile(join(existing, "AGENTS.md"), "custom");
    await writeFile(join(existing, ".gitignore"), "custom-ignore\n");
    expect((await runCli(existing, {}, "init")).code).toBe(0);
    expect(await readFile(join(existing, "AGENTS.md"), "utf8")).toBe("custom");
    expect(await readFile(join(existing, ".gitignore"), "utf8")).toBe("custom-ignore\n");
    expect(await readFile(config, "utf8")).toBe("# user configuration");
    expect((await run("config", "set", "account_id", "invalid")).code).toBe(2);
    expect((await run("episode", "new", "bad")).code).toBe(2);
    expect((await run("cleanup", "--older-than", "invalid")).code).toBe(2);
    for (const args of [["pull", "--show", "bad"], ["push", "--show", "bad"], ["check", "--show", "bad"], ["inventory", "--show", "bad"], ["recover", "bad"], ["episode", "delete", "bad", "bad", "--yes"], ["operation", "retry", "bad"]]) {
      const result = await run(...args, "--json");
      expect({ code: result.code, reported: JSON.parse(result.output).exit_code }).toEqual({ code: 2, reported: 2 });
    }
    for (const args of [["pull", "--show", ""], ["push", "--show", ""], ["check", "--show", ""], ["inventory", "--show", ""], ["cleanup", "--show", "", "--older-than", "1", "--apply", "--yes"]]) {
      const result = await run(...args, "--json");
      expect({ code: result.code, reported: JSON.parse(result.output).exit_code }).toEqual({ code: 2, reported: 2 });
    }
    const truncated = join(root, "truncated.mp3");
    await writeFile(truncated, (await readFile(join(TEST_DIR, "fixture.mp3"))).subarray(0, 800));
    const shortAudio = await run("episode", "upload-audio", "s-01234567", "e-01234567", truncated, "--json");
    expect({ code: shortAudio.code, body: JSON.parse(shortAudio.output) }).toMatchObject({ code: 2, body: { exit_code: 2, acceptance: "not_submitted", error: { message: expect.stringContaining("MP3 is truncated") } } });
    const absent = await run("episode", "upload-audio", "s-01234567", "e-01234567", join(root, "missing.mp3"), "--json");
    expect({ code: absent.code, reported: JSON.parse(absent.output).exit_code }).toEqual({ code: 1, reported: 1 });
    expect((await run("check", "--show", "s-01234567")).code).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("push rejects any malformed TOML before uploading or normalizing another Show", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-push-preflight-"));
  let requests = 0;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch() { requests++; return new Response(null, { status: 500 }); } });
  try {
    await initWorkspace(root);
    const first = await newShow(root), second = await newShow(root);
    const episode = await newEpisode(root, second), file = join(root, second, episode, "episode.toml");
    const firstShow = join(root, first, "show.toml"), initial = await readFile(firstShow, "utf8");
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const push = cliCommand(root, uploadEnv, "push");
    for (const [invalid, args] of [["title = [", []], ['publish = "true"', ["--json"]]] as const) {
      const body = `schema_version = 1\nid = "${episode}"\nshow_id = "${second}"\n${invalid}\n`;
      await writeFile(file, body);
      const { code, output, error } = await push(...args);
      expect(code).toBe(2);
      if (args.length) {
        expect(error).toBe("");
        expect(JSON.parse(output)).toMatchObject({ version: 1, shows: [], exit_code: 2, error: { message: expect.stringContaining("episode.toml") } });
      } else {
        expect(error).toContain("episode.toml");
      }
      expect(requests).toBe(0);
      expect(await readFile(file, "utf8")).toBe(body);
      expect(await readFile(firstShow, "utf8")).toBe(initial);
    }
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("standalone push retains and replays the exact intent after an uncertain response", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-push-command-"));
  let stored: Uint8Array<ArrayBuffer> | undefined;
  let sha = "";
  const requests: unknown[] = [];
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    const url = new URL(request.url);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as { operation_id: string; expected_revision: number };
      requests.push(operation);
      if (requests.length === 1) return Response.json({ error: "uncertain" }, { status: 503 });
      if (requests.length === 2) return Response.json({ protocol_version: 4, operation_id: operation.operation_id,
        acceptance: "uncertain", issues: [{ code: "outcome_uncertain", message: "Receipt displaced", path: "", severity: "error" }] }, { status: 409 });
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:hashes(operation),accepted_revision: operation.expected_revision + 1, acceptance: "already_accepted", validation_issues: [], delivery: "failed" });
    }
    if (request.method === "PUT") {
      if (stored || request.headers.get("if-none-match") !== "*") return new Response(null, { status: 412 });
      stored = new Uint8Array(await request.arrayBuffer());
      sha = request.headers.get("x-amz-meta-sha256") ?? "";
      return new Response(null, { headers: { etag: '"etag"' } });
    }
    if (request.method === "HEAD" && stored) return new Response(null, { headers: { etag: '"etag"', "content-length": String(stored.length), "x-amz-meta-sha256": sha } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const showId = await newShow(root);
    await setConfigValue(root, "management_url", server.url.origin);
    await setConfigValue(root, "r2_endpoint", server.url.origin);
    await setConfigValue(root, "account_id", "a".repeat(32));
    await setConfigValue(root, "management_bucket", "test-bucket");
    const run = cliCommand(root, uploadEnv);
    const first = await run("push", "--show", showId, "--json");
    expect(first.code).toBe(1);
    expect(first.error).toBe("");
    const [receipt] = await readdir(join(root, ".podaerie", "pending"));
    expect(receipt).toMatch(/\.json$/);
    const id = receipt!.slice(0, -5);
    expect(JSON.parse(first.output)).toMatchObject({ version: 1, exit_code: 1, shows: [{ show_id: showId, operation_id: id, acceptance: "unknown", receipt_retained: true }] });
    const repeatedPush = await run("push", "--show", showId, "--json");
    expect(repeatedPush.code).toBe(1);
    expect(JSON.parse(repeatedPush.output).error.message).toContain(`operation retry ${id}`);
    expect(requests).toHaveLength(1);
    const uncertain = await run("operation", "retry", id, "--json");
    expect(uncertain.code).toBe(1);
    expect(uncertain.error).toBe("");
    expect(JSON.parse(uncertain.output)).toMatchObject({ version: 1, show_id: showId, operation_id: id, acceptance: "unknown", receipt_retained: true, exit_code: 1 });
    expect(JSON.parse(uncertain.output).error.message).toContain("pull");
    expect(await readdir(join(root, ".podaerie", "pending"))).toContain(receipt!);
    const retry = await run("operation", "retry", id, "--json");
    expect(retry.code).toBe(1);
    expect(retry.error).toBe("");
    expect(JSON.parse(retry.output)).toMatchObject({ version: 1, show_id: showId, result: { operation_id: id, accepted_revision: 1,
      acceptance: "already_accepted", validation_issues: [], delivery: "failed" }, exit_code: 1 });
    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual(requests[0]);
    expect((await readdir(join(root, ".podaerie", "pending"))).length).toBe(0);
    expect(JSON.parse(await readFile(join(root, ".podaerie", "state.json"), "utf8")).shows[showId].revision).toBe(1);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("abandoning an uncertain operation requires confirmation and retains its local record", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-abandon-command-"));
  try {
    await initWorkspace(root);
    const showId = await newShow(root), operationId = "12345678-1234-4234-8234-123456789abc";
    await savePendingOperation(root, showId, { protocol_version: 4, operation_id: operationId, expected_revision: 0, action: "show.delete", payload: { confirmed: true } });
    async function run(...args: string[]) {
      const { code, output } = await runCli(root, {}, "operation", "abandon", operationId, ...args);
      return { code, body: JSON.parse(output) };
    }
    expect(await run("--json")).toMatchObject({ code: 4, body: { abandoned: false } });
    expect(await readFile(join(root, ".podaerie", "pending", `${operationId}.json`))).toBeDefined();
    expect(await run("--json", "--yes")).toMatchObject({ code: 0, body: { operation_id: operationId, show_id: showId, abandoned: true } });
    expect(JSON.parse(await readFile(join(root, ".podaerie", "abandoned", `${operationId}.json`), "utf8"))).toMatchObject({ show_id: showId, operation: { operation_id: operationId } });
    await expect(readFile(join(root, ".podaerie", "pending", `${operationId}.json`))).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("retry reports accepted but pending withdrawal as incomplete", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-retry-pending-"));
  const showId = "s-01234567", operationId = "12345678-1234-4234-8234-123456789abc";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const operation = await request.json() as { operation_id: string };
    return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:[],accepted_revision: 2, acceptance: "already_accepted", validation_issues: [], delivery: "pending" });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    await savePendingOperation(root, showId, { protocol_version: 4, operation_id: operationId, expected_revision: 1, action: "show.delete", payload: { confirmed: true } });
    const { code, output, error } = await runCli(root, adminEnv, "operation", "retry", operationId, "--json");
    expect({ code, error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(output)).toMatchObject({ show_id: showId, next_action: `podaerie check --show ${showId} --delivery`, result: { acceptance: "already_accepted", delivery: "pending" }, exit_code: 1 });
    expect(await readdir(join(root, ".podaerie", "pending"))).toEqual([]);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("preserves a known rejection when removing its local receipt fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-rejected-receipt-"));
  const pending = join(root, ".podaerie", "pending"), objects = new Map<string, { size: number; digest: string }>();
  let blockRemoval = true;
  let targetId = "";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info")) return info(targetId,1);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as { operation_id: string };
      if (blockRemoval) await chmod(pending, 0o500);
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, acceptance: "rejected", issues: [{ code: "revision_conflict", path: "revision", message: "Stale revision", severity: "error" }] }, { status: 409 });
    }
    if (request.method === "PUT") { const bytes = await request.arrayBuffer(); objects.set(url.pathname, { size: bytes.byteLength, digest: request.headers.get("x-amz-meta-sha256") ?? "" }); return new Response(null, { headers: { etag: '"etag"' } }); }
    const object = objects.get(url.pathname);
    if (request.method === "HEAD" && object) return new Response(null, { headers: { etag: '"etag"', "content-length": String(object.size), "x-amz-meta-sha256": object.digest } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const showId = await newShow(root); targetId = showId;
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const run = cliCommand(root, uploadEnv, "push", "--show", showId);
    const failed = await run("--json");
    expect({ code: failed.code, error: failed.error, body: JSON.parse(failed.output) }).toMatchObject({ code: 1, error: "", body: { shows: [{ acceptance: "rejected", receipt_retained: true, error: { code: "revision_conflict", status: 409, message: expect.stringContaining("could not remove its local receipt") } }] } });
    await chmod(pending, 0o700);
    expect((await readdir(pending)).filter(file => file.endsWith(".json"))).toHaveLength(1);
    blockRemoval = false;
    const rejected = await run("--json");
    expect({ code: rejected.code, error: rejected.error, body: JSON.parse(rejected.output) }).toMatchObject({ code: 1, error: "", body: { error: { message: expect.stringContaining("unresolved operation") } } });
    const [receipt] = (await readdir(pending)).filter(file => file.endsWith(".json"));
    const { code: retryCode, output: retryOutput, error: retryError } = await runCli(root, adminEnv, "operation", "retry", receipt!.slice(0, -5), "--json");
    expect({ code: retryCode, error: retryError, body: JSON.parse(retryOutput) }).toMatchObject({ code: 3, error: "", body: { acceptance: "rejected", receipt_retained: false, error: { code: "revision_conflict", status: 409 } } });
    expect((await readdir(pending)).filter(file => file.endsWith(".json"))).toHaveLength(0);
    blockRemoval = true;
    const { code, output, error } = await runCli(root, adminEnv, "show", "delete", showId, "--yes", "--json");
    expect({ code, error, body: JSON.parse(output) }).toMatchObject({ code: 1, error: "", body: { acceptance: "rejected", receipt_retained: true, error: { code: "revision_conflict", status: 409 } } });
  } finally { await chmod(pending, 0o700).catch(() => {}); server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("reports accepted metadata when a subsequent local baseline update fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-accepted-local-failure-"));
  const statePath = join(root, ".podaerie", "state.json");
  let stored: Uint8Array<ArrayBuffer> | undefined, digest = "", requests = 0;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    if (new URL(request.url).pathname.endsWith("/operations")) {
      const operation = await request.json() as { operation_id: string; expected_revision: number };
      requests++;
      if (requests === 1) await writeFile(statePath, "invalid local state");
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:hashes(operation),accepted_revision: operation.expected_revision + 1, acceptance: requests === 1 ? "accepted" : "already_accepted", validation_issues: [{ code: "publication_invalid", path: "show.title", message: "Required for publication", severity: "error" }], delivery: "applied" });
    }
    if (request.method === "PUT") { stored = new Uint8Array(await request.arrayBuffer()); digest = request.headers.get("x-amz-meta-sha256") ?? ""; return new Response(null, { headers: { etag: '"etag"' } }); }
    if (request.method === "HEAD" && stored) return new Response(null, { headers: { etag: '"etag"', "content-length": String(stored.length), "x-amz-meta-sha256": digest } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const showId = await newShow(root), originalState = await readFile(statePath, "utf8");
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const run = cliCommand(root, uploadEnv);
    const first = await run("push", "--show", showId);
    expect(first.code).toBe(1);
    const [receipt] = await readdir(join(root, ".podaerie", "pending"));
    const id = receipt!.slice(0, -5);
    expect(first.error).toContain(`Operation ${id} was accepted at revision 1; delivery: applied`);
    expect(first.error).toContain("show.title: Required for publication");
    expect(first.error).toContain(`podaerie operation retry ${id}`);
    const retryFailure = await run("operation", "retry", id);
    expect(retryFailure.code).toBe(1);
    expect(retryFailure.error).toContain(`Operation ${id} was accepted at revision 1; delivery: applied`);
    expect(retryFailure.error).toContain(`podaerie operation retry ${id}`);
    const retryJson = await run("operation", "retry", id, "--json");
    expect({ code: retryJson.code, body: JSON.parse(retryJson.output) }).toMatchObject({ code: 1, body: { acceptance: "already_accepted", receipt_retained: true, result: { accepted_revision: 1, delivery: "applied" } } });
    await writeFile(statePath, originalState);
    const retry = await run("operation", "retry", id, "--json");
    expect({ code: retry.code, body: JSON.parse(retry.output) }).toMatchObject({ code: 2, body: { result: { acceptance: "already_accepted", accepted_revision: 1 }, baseline_updated: true } });
    expect((await readdir(join(root, ".podaerie", "pending"))).length).toBe(0);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("standalone pull reads inline TOML without accessing S3", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-pull-command-"));
  const showId = "s-01234567";
  const source = `schema_version = 1\nid = "${showId}"\npublish = false\n`;
  const sha256 = createHash("sha256").update(source).digest("hex");
  const key = `${showId}/_versions/12345678-1234-4234-8234-123456789abc/show.toml`;
  let s3Requests = 0;
  let snapshotFailure = false;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname === `/v1/shows/${showId}/snapshot`) {
      if (request.headers.get("authorization") !== "Bearer admin-test") return new Response(null, { status: 401 });
      if (snapshotFailure) return Response.json({ message: "Show changed during pull" }, { status: 409 });
      return Response.json({ protocol_version: 4, show_id: showId, revision: 1,
        entries:[{episode_id:null,toml:source,sha256,deleted:false}], next_cursor:null });
    }
    if (url.pathname === `/test-bucket/${key}`) {
      s3Requests++;
      if (request.headers.get("if-match") !== '"etag"') return new Response(null, { status: 412 });
      return new Response(source, { headers: { etag: '"etag"', "content-length": String(Buffer.byteLength(source)) } });
    }
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    await setConfigValue(root, "r2_endpoint", server.url.origin);
    await setConfigValue(root, "account_id", "a".repeat(32));
    await setConfigValue(root, "management_bucket", "test-bucket");
    const { code, output, error } = await runCli(root, uploadEnv, "pull", "--show", showId);
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(output).toContain(`Pulled ${showId}`);
    expect(await readFile(join(root, showId, "show.toml"), "utf8")).toBe(source);
    expect(s3Requests).toBe(0);
    async function runJson() {
      const { code, output, error } = await runCli(root, uploadEnv, "pull", "--show", showId, "--json");
      return { code, result: JSON.parse(output), error };
    }
    expect(await runJson()).toEqual({ code: 0, error: "", result: { version: 1, shows: [{ show_id: showId, revision: 1, backups: [], tombstones: [] }], exit_code: 0 } });
    snapshotFailure = true;
    const failed = await runJson();
    expect(failed).toMatchObject({ code: 1, error: "", result: { version: 1, shows: [{ show_id: showId, error: { message: expect.any(String) } }], exit_code: 1 } });
    expect(await readFile(join(root, showId, "show.toml"), "utf8")).toBe(source);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("standalone push normalizes a new episode and sends a single metadata batch", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-episode-push-"));
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; sha256: string }>();
  let accepted: { payload: { episodes: { episode_id: string; guid: string; toml:string }[] } } | undefined;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    const url = new URL(request.url);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as { operation_id: string; expected_revision: number; payload: { episodes: { episode_id: string; guid: string; toml:string }[] } };
      accepted = operation;
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:hashes(operation),accepted_revision: operation.expected_revision + 1, acceptance: "accepted", validation_issues: [], delivery: "pending" });
    }
    if (request.method === "PUT") {
      if (objects.has(url.pathname)) return new Response(null, { status: 412 });
      objects.set(url.pathname, { bytes: new Uint8Array(await request.arrayBuffer()), sha256: request.headers.get("x-amz-meta-sha256") ?? "" });
      return new Response(null, { headers: { etag: '"etag"' } });
    }
    const object = objects.get(url.pathname);
    if (request.method === "HEAD" && object) return new Response(null, { headers: { etag: '"etag"', "content-length": String(object.bytes.length), "x-amz-meta-sha256": object.sha256 } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const showId = await newShow(root);
    const showBody = await readFile(join(root, showId, "show.toml"));
    const ref = { key: `${showId}/_versions/example/show.toml`, etag: '"etag"', size: showBody.length, sha256: createHash("sha256").update(showBody).digest("hex") };
    const showOp: Operation = { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 0, action: "metadata.batch", payload: { show: { mode: "create", toml:showBody.toString() }, episodes: [] } };
    await recordAcceptedOperation(root, showId, showOp, 1,hashes(showOp));
    const episodeId = await newEpisode(root, showId);
    const episodePath = join(root, showId, episodeId, "episode.toml");
    const original = await readFile(episodePath, "utf8");
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const { code, error, output } = await runCli(root, uploadEnv, "push", "--show", showId, "--json");
    expect({ code, error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(output)).toMatchObject({ version: 1, exit_code: 1, shows: [{ show_id: showId, next_action: `podaerie check --show ${showId} --delivery`, result: { acceptance: "accepted", accepted_revision: 2, delivery: "pending" } }],
      normalizations: [{ path: episodePath, timezone: "Asia/Tokyo", backup: `${episodePath}.bak` }] });
    expect(accepted?.payload.episodes).toHaveLength(1);
    expect(accepted?.payload.episodes[0]?.episode_id).toBe(episodeId);
    expect(accepted?.payload.episodes[0]?.guid).toMatch(/^urn:uuid:/);
    expect(await readFile(`${episodePath}.bak`, "utf8")).toBe(original);
    expect(await readFile(episodePath, "utf8")).toContain('timezone = "Asia/Tokyo"');
    expect(objects.size).toBe(0);
    expect(accepted?.payload.episodes[0]?.toml).toContain('timezone = "Asia/Tokyo"');
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("push regenerates only a confirmed new Episode collision and preserves local files", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-episode-collision-"));
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; sha256: string }>();
  const sent: { operation_id: string; expected_revision: number; payload: { episodes: { episode_id: string; guid: string }[] } }[] = [];
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    const url = new URL(request.url);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as typeof sent[number]; sent.push(operation);
      if (sent.length === 1) return Response.json({ protocol_version: 4, operation_id: operation.operation_id, acceptance: "rejected", issues: [{ code: "identity_conflict", path: `episodes.${operation.payload.episodes[0]!.episode_id}.id`, message: "in use", severity: "error" }] }, { status: 409 });
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:hashes(operation),accepted_revision: operation.expected_revision + 1, acceptance: "accepted", validation_issues: [], delivery: "applied" });
    }
    if (request.method === "PUT") {
      objects.set(url.pathname, { bytes: new Uint8Array(await request.arrayBuffer()), sha256: request.headers.get("x-amz-meta-sha256") ?? "" });
      return new Response(null, { headers: { etag: '"etag"' } });
    }
    const object = objects.get(url.pathname);
    if (request.method === "HEAD" && object) return new Response(null, { headers: { etag: '"etag"', "content-length": String(object.bytes.length), "x-amz-meta-sha256": object.sha256 } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const show = await newShow(root), showBody = await readFile(join(root, show, "show.toml"));
    const ref = { key: `${show}/_versions/example/show.toml`, etag: '"etag"', size: showBody.length, sha256: createHash("sha256").update(showBody).digest("hex") };
    await recordAcceptedOperation(root, show, { protocol_version: 4, operation_id: "12345678-1234-4234-8234-123456789abc", expected_revision: 0, action: "metadata.batch", payload: { show: { mode: "create", toml:showBody.toString() }, episodes: [] } }, 1,[{episode_id:null,sha256:ref.sha256}]);
    const episode = await newEpisode(root, show);
    await writeFile(join(root, show, episode, "audio.mp3"), "audio retained");
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const { code, output, error } = await runCli(root, uploadEnv, "push", "--show", show, "--json");
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.payload.episodes[0]!.episode_id).toBe(episode);
    const next = sent[1]!.payload.episodes[0]!.episode_id;
    expect(next).not.toBe(episode);
    expect(sent[1]!.operation_id).not.toBe(sent[0]!.operation_id);
    expect(JSON.parse(output)).toMatchObject({ id_changes: [{ show_id: show, old_episode_id: episode, new_episode_id: next }], exit_code: 0 });
    expect(await readFile(join(root, show, next, "audio.mp3"), "utf8")).toBe("audio retained");
    expect(await readFile(join(root, show, next, "episode.toml.bak.1"), "utf8")).toContain(episode);
    expect(await readFile(join(root, show, next, "episode.toml"), "utf8")).toContain(next);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("push recovers an interrupted Episode ID change before reading metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-interrupted-id-"));
  try {
    await initWorkspace(root);
    const show = await newShow(root), episode = await newEpisode(root, show), next = "e-01234567";
    const original = await readFile(join(root, show, episode, "episode.toml"));
    const replacement = Buffer.from(original.toString().replace(episode, next));
    await writeFile(join(root, ".podaerie", "reidentify.json"), JSON.stringify({ version: 1, kind: "episode", showId: show, oldId: episode, newId: next,
      files: [{ relative: "episode.toml", original: original.toString("base64"), replacement: replacement.toString("base64") }] }));
    await rename(join(root, show, episode), join(root, show, next));
    await writeFile(join(root, show, next, "episode.toml"), replacement);
    const { code: blockedCode, output: blockedOutput } = await runCli(root, {}, "episode", "upload-audio", show, episode, "unused.mp3", "--json");
    expect(blockedCode).toBe(1);
    expect(JSON.parse(blockedOutput).error.message).toContain("operation recover-local");
    for (const args of [["episode", "update", show, episode, "--title", "Test"], ["show", "new"], ["show", "info", show]]) {
      const blocked = await runCli(root, {}, ...args, "--json");
      expect(blocked.code).toBe(1);
      expect(JSON.parse(blocked.output)).toEqual({ version: 1, command: args.slice(0, 2).join("."), data: null,
        issues: [{ code: "local_recovery_required", message: expect.any(String), severity: "error", path: "" }],
        next_action: "podaerie operation recover-local", exit_code: 1 });
    }
    expect(await readFile(join(root, show, next, "episode.toml"))).toEqual(replacement);
    const { code, output } = await runCli(root, {}, "push", "--show", show, "--json");
    expect(code).toBe(1); // No remote credentials are configured.
    expect(JSON.parse(output).error.message).toContain("management URL and token");
    expect(await readFile(join(root, show, episode, "episode.toml"))).toEqual(original);
    await expect(readFile(join(root, ".podaerie", "reidentify.json"))).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("recover-local restores an interrupted move without contacting a server", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-local-recovery-command-"));
  try {
    await initWorkspace(root);
    const show = await newShow(root), episode = await newEpisode(root, show), next = "e-01234567";
    const original = await readFile(join(root, show, episode, "episode.toml"));
    const replacement = Buffer.from(original.toString().replace(episode, next));
    await writeFile(join(root, ".podaerie", "reidentify.json"), JSON.stringify({ version: 1, kind: "episode", showId: show, oldId: episode, newId: next,
      files: [{ relative: "episode.toml", original: original.toString("base64"), replacement: replacement.toString("base64") }] }));
    await rename(join(root, show, episode), join(root, show, next));
    await writeFile(join(root, show, next, "episode.toml"), replacement);
    const { code, output } = await runCli(root, {}, "operation", "recover-local", "--json");
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ recovered: { oldId: episode, newId: next }, exit_code: 0 });
    expect(await readFile(join(root, show, episode, "episode.toml"))).toEqual(original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("push verifies an occupied Show ID and retries with a new ID and updated Episode", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-show-collision-"));
  const objects = new Map<string, { size: number; sha256: string }>();
  const sent: { show: string; operation_id: string; expected_revision: number; payload: { episodes: { episode_id: string }[] } }[] = [];
  let oldShow = "";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info")) return info(oldShow,2);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as Omit<typeof sent[number], "show">;
      sent.push({ ...operation, show: url.pathname.split("/")[3]! });
      if (sent.length === 1) return Response.json({ protocol_version: 4, operation_id: operation.operation_id, acceptance: "rejected", issues: [{ code: "revision_conflict", path: "", message: "changed", severity: "error" }] }, { status: 409 });
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:hashes(operation),accepted_revision: 1, acceptance: "accepted", validation_issues: [], delivery: "applied" });
    }
    if (request.method === "PUT") { const bytes = await request.arrayBuffer(); objects.set(url.pathname, { size: bytes.byteLength, sha256: request.headers.get("x-amz-meta-sha256") ?? "" }); return new Response(null, { headers: { etag: '"etag"' } }); }
    const object = objects.get(url.pathname);
    if (request.method === "HEAD" && object) return new Response(null, { headers: { etag: '"etag"', "content-length": String(object.size), "x-amz-meta-sha256": object.sha256 } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    oldShow = await newShow(root);
    const episode = await newEpisode(root, oldShow);
    await writeFile(join(root, oldShow, episode, "local.mp3"), "audio");
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const { code, output, error } = await runCli(root, uploadEnv, "push", "--show", oldShow, "--json");
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(sent).toHaveLength(2);
    const next = sent[1]!.show;
    expect(next).not.toBe(oldShow);
    expect(sent[1]!.operation_id).not.toBe(sent[0]!.operation_id);
    expect(JSON.parse(output)).toMatchObject({ show_id_changes: [{ old_show_id: oldShow, new_show_id: next }], exit_code: 0 });
    expect(await readFile(join(root, next, episode, "local.mp3"), "utf8")).toBe("audio");
    expect(await readFile(join(root, next, episode, "episode.toml"), "utf8")).toContain(`show_id = "${next}"`);
    expect(await readFile(join(root, next, "show.toml.bak"), "utf8")).toContain(oldShow);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("deletion requires confirmation and reports pending withdrawal", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-delete-command-"));
  const showId = "s-01234567";
  const episodeId = "e-01234567";
  const ref = { key: "key", etag: '"etag"', size: 5, sha256: "a".repeat(64) };
  let revision = 1;
  let uncertain = false;
  const sent: { operation_id: string; action: string; payload: { confirmed: boolean } }[] = [];
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    if (request.method==="GET") return info(showId,revision,new URL(request.url).pathname.includes("/episodes/")?episodeId:undefined);
    const operation = await request.json() as { operation_id: string; action: string; payload: { confirmed: boolean } };
    sent.push(operation); revision++;
    if (uncertain) return Response.json({ error: "unknown" }, { status: 503 });
    return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:[],accepted_revision: revision, acceptance: "accepted", validation_issues: [], delivery: "pending" });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const run = cliCommand(root, adminEnv);
    expect((await run("episode", "delete", showId, episodeId)).code).toBe(4);
    const noConfirmation = await run("episode", "delete", showId, episodeId, "--json");
    expect(noConfirmation.code).toBe(4);
    expect(noConfirmation.error).toBe("");
    expect(JSON.parse(noConfirmation.output)).toMatchObject({ acceptance: "not_submitted", exit_code: 4 });
    expect(sent).toHaveLength(0);
    const result = await run("episode", "delete", showId, episodeId, "--yes", "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ show_id: showId, episode_id: episodeId, exit_code: 1, result: { acceptance: "accepted", delivery: "pending", accepted_revision: 2 } });
    expect(sent[0]).toMatchObject({ action: "episode.delete", payload: { episode_id: episodeId, confirmed: true } });
    const showResult = await run("show", "delete", showId, "--yes");
    expect(showResult.code).toBe(1);
    expect(showResult.output).toContain(`podaerie check --show ${showId} --delivery`);
    expect(showResult.output).toContain(`podaerie recover ${showId}`);
    expect(sent[1]).toMatchObject({ action: "show.delete", payload: { confirmed: true } });
    uncertain = true;
    const lost = await run("show", "delete", showId, "--yes", "--json");
    expect(lost.code).toBe(1);
    expect(lost.error).toBe("");
    expect(JSON.parse(lost.output)).toMatchObject({ show_id: showId, acceptance: "unknown", receipt_retained: true, operation_id: sent[2]!.operation_id });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("standalone cover upload validates and selects the accepted logical filename", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cover-command-"));
  const showId = "s-01234567";
  const showBody = `schema_version = 1\nid = "${showId}"\nartwork = "cover.png"\n`;
  const showRef = { key: `${showId}/_versions/12345678-1234-4234-8234-123456789abc/show.toml`, etag: '"show-etag"', size: Buffer.byteLength(showBody), sha256: createHash("sha256").update(showBody).digest("hex") };
  let cover: Uint8Array<ArrayBuffer> | undefined;
  let coverDigest = "";
  let submitted: { operation_id: string; action: string; payload: { logical_name: string; cover: { key: string } } } | undefined;
  let uncertain = false;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info")) return info(showId,1,undefined,showBody);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as { operation_id: string; action: string; payload: { logical_name: string; cover: { key: string } } };
      submitted = operation;
      if (uncertain) return Response.json({ error: "unknown" }, { status: 503 });
      return Response.json({ protocol_version: 4, operation_id: operation.operation_id, targets:[],accepted_revision: 2, acceptance: "accepted", validation_issues: [], delivery: "pending" });
    }
    if (url.pathname.endsWith("/show.toml")) return new Response(showBody, { headers: { etag: showRef.etag, "content-length": String(showRef.size) } });
    if (request.method === "PUT") {
      cover = new Uint8Array(await request.arrayBuffer());
      coverDigest = request.headers.get("x-amz-meta-sha256") ?? "";
      return new Response(null, { headers: { etag: '"cover-etag"' } });
    }
    if (request.method === "HEAD" && cover) return new Response(null, { headers: { etag: '"cover-etag"', "content-length": String(cover.length), "x-amz-meta-sha256": coverDigest } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    const image = new PNG({ width: 1400, height: 1400 });
    image.data.fill(255);
    const path = join(root, "my-image.png");
    await writeFile(path, PNG.sync.write(image, { colorType: 2 }));
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const { code, output, error } = await runCli(root, uploadEnv, "show", "upload-cover", showId, path, "--json");
    expect({ code, error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(output)).toMatchObject({ version: 1, show_id: showId, exit_code: 1, result: { acceptance: "accepted", accepted_revision: 2, delivery: "pending" } });
    expect(submitted).toMatchObject({ action: "cover.set", payload: { logical_name: "cover.png" } });
    expect(submitted?.payload.cover.key).toMatch(/\/cover\.png$/);
    uncertain = true;
    const { code: retryCode, output: retryOut, error: retryErr } = await runCli(root, uploadEnv, "show", "upload-cover", showId, path, "--json");
    expect(retryCode).toBe(1);
    expect(retryErr).toBe("");
    expect(JSON.parse(retryOut)).toMatchObject({ acceptance: "unknown", receipt_retained: true, operation_id: submitted?.operation_id });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("delivery migration and rollback require confirmation and send revision-bound requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-delivery-command-"));
  const showId = "s-01234567";
  let submitted: { action: string; expected_revision: number; payload: { target_base: string; confirmed: boolean }; operation_id: string } | undefined;
  let pending: string | null = null;
  let deliveryResult = "applied";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const path = new URL(request.url).pathname;
    if (path.endsWith("/check")) return Response.json({ protocol_version: 4, probes:0, incomplete:false, next_cursor:null, show_id: showId, revision: 4, issues: [], outcomes: [], cleanup_claims: [],
      delivery_base: "https://old.example.com", previous_delivery_base: "https://previous.example.com", pending_delivery_base: pending, delivery_paths: [] });
    if (path.endsWith("/operations")) {
      submitted = await request.json() as typeof submitted;
      return Response.json({ protocol_version: 4, operation_id: submitted!.operation_id, targets:[],accepted_revision: 5, acceptance: "accepted", validation_issues: [], delivery: deliveryResult });
    }
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const run = cliCommand(root, adminEnv, "delivery");
    expect((await run("migrate", showId, "--to", "https://new.example.com")).code).toBe(4);
    expect(submitted).toBeUndefined();
    const unconfirmed = await run("migrate", showId, "--to", "https://new.example.com", "--json");
    expect(unconfirmed.code).toBe(4);
    expect(JSON.parse(unconfirmed.output)).toMatchObject({ acceptance: "not_submitted", exit_code: 4 });
    deliveryResult = "pending";
    const migration = await run("migrate", showId, "--to", "https://new.example.com", "--yes", "--json");
    expect(migration.code).toBe(1);
    expect(JSON.parse(migration.output)).toMatchObject({ show_id: showId, result: { acceptance: "accepted", delivery: "pending" }, exit_code: 1 });
    expect(submitted).toMatchObject({ action: "delivery.set", expected_revision: 4, payload: { target_base: "https://new.example.com", confirmed: true } });
    deliveryResult = "applied";
    expect((await run("rollback", showId, "--yes")).code).toBe(0);
    expect(submitted?.payload.target_base).toBe("https://previous.example.com");
    pending = "https://new.example.com";
    expect((await run("rollback", showId, "--yes")).code).toBe(0);
    expect(submitted?.payload.target_base).toBe("https://old.example.com");
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("check displays the publication reason and notification failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-check-notification-"));
  const showId = "s-01234567";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    return Response.json({ protocol_version: 4, probes:0, incomplete:false, next_cursor:null, show_id: showId, revision: 1, issues: [],
      outcomes: [{ target: "feed", state: "failed", error: { code: "delivery_failed", message: "Feed publication did not complete" }, notification: "failed" }],
      cleanup_claims: [], delivery_base: "https://example.test", delivery_paths: [] });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const { code, output, error } = await runCli(root, adminEnv, "check", "--show", showId);
    expect(code).toBe(1);
    expect(output).toContain("notification: failed");
    expect(error).toContain("Feed publication did not complete");
    const { code: jsonCode, output: jsonOutput, error: jsonError } = await runCli(root, adminEnv, "check", "--show", showId, "--json");
    expect(jsonCode).toBe(1);
    expect(jsonError).toBe("");
    expect(JSON.parse(jsonOutput)).toMatchObject({ version: 1, exit_code: 1, checks: [{ show_id: showId, result: { revision: 1,
      outcomes: [{ target: "feed", state: "failed", error: { code: "delivery_failed", message: "Feed publication did not complete" }, notification: "failed" }] } }] });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("standalone audio upload validates show and sends checksum-bound media directly before acceptance", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-audio-command-"));
  const showId = "s-01234567", episodeId = "e-01234567";
  const ref = { key: "key", etag: '"etag"', size: 5, sha256: "a".repeat(64) };
  let audio: Uint8Array | undefined;
  let audioSha = "";
  let submitted: { action: string; payload: { episode_id: string; audio: { key: string; sha256: string }; facts: { duration_ms: number } } } | undefined;
  let invalidShow = true;
  let origin = "";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info") || url.pathname.includes("/episodes/")) return info(showId,1,url.pathname.endsWith("/info")?undefined:episodeId,undefined,invalidShow);
    if (url.pathname.endsWith("/operations")) {
      const operation = await request.json() as typeof submitted & { operation_id: string };
      submitted = operation;
      return Response.json({ protocol_version: 4, operation_id: operation!.operation_id, targets:[],accepted_revision: 2, acceptance: "accepted", validation_issues: [], delivery: "pending" });
    }
    if (request.method === "PUT") {
      audio = new Uint8Array(await request.arrayBuffer());
      audioSha = request.headers.get("x-amz-meta-sha256") ?? "";
      if (request.headers.get("if-none-match") !== "*" || createHash("sha256").update(audio).digest("base64") !== request.headers.get("x-amz-checksum-sha256")) return new Response(null, { status: 400 });
      return new Response(null, { headers: { etag: '"audio-etag"' } });
    }
    if (request.method === "HEAD" && audio) return new Response(null, { headers: { etag: '"audio-etag"', "content-length": String(audio.length), "x-amz-meta-sha256": audioSha } });
    return new Response(null, { status: 404 });
  } });
  origin = server.url.origin;
  try {
    await initWorkspace(root);
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const file = resolve(TEST_DIR, "fixture.mp3");
    const run = cliCommand(root, uploadEnv, "episode", "upload-audio", showId, episodeId, file);
    expect((await run()).error).toContain("Show is invalid");
    expect(audio).toBeUndefined();
    invalidShow = false;
    const result = await run("--json");
    expect({ code: result.code, error: result.error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(result.output)).toMatchObject({ version: 1, show_id: showId, episode_id: episodeId, exit_code: 1, result: { acceptance: "accepted", accepted_revision: 2, delivery: "pending" } });
    expect(submitted).toMatchObject({ action: "audio.set", payload: { episode_id: episodeId, audio: { sha256: audioSha }, facts: { mime: "audio/mpeg" } } });
    expect(submitted!.payload.audio.key).toMatch(new RegExp(`^${showId}/${episodeId}/_versions/.+/audio\\.mp3$`));
    expect(submitted!.payload.facts.duration_ms).toBeGreaterThan(0);
    expect(audio).toEqual(new Uint8Array(await readFile(file)));
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === "win32")("standalone audio upload reports SIGINT without selecting the interrupted audio", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-audio-signal-"));
  const show = "s-01234567", episode = "e-01234567";
  const ref = { key: "key", etag: '"etag"', size: 5, sha256: "a".repeat(64) };
  let sendSignal: (() => void) | undefined, signalled = false, accepted = 0, copies = 0, origin = "";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info") || url.pathname.includes("/episodes/")) return info(show,1,url.pathname.endsWith("/info")?undefined:episode);
    if (url.pathname.endsWith("/check")) return Response.json({ protocol_version: 4, show_id: show, revision: 1, issues: [], outcomes: [], cleanup_claims: [], delivery_base: origin, delivery_paths: [] });
    if (url.pathname.endsWith("/operations")) { accepted++; return new Response(null, { status: 500 }); }
    if (request.method === "POST" && url.searchParams.has("uploads")) return new Response('<InitiateMultipartUploadResult><UploadId>signal-upload</UploadId></InitiateMultipartUploadResult>', { headers: { "content-type": "application/xml" } });
    if (request.method === "PUT" && url.searchParams.has("partNumber")) {
      if (!signalled) { signalled = true; sendSignal?.(); }
      return new Response(null, { headers: { etag: '"part"' } });
    }
    if (request.method === "PUT" && request.headers.has("x-amz-copy-source")) copies++;
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    return new Response(null, { status: 500 });
  } });
  origin = server.url.origin;
  try {
    await initWorkspace(root);
    for (const [key, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, key!, value!);
    const fixture = await readFile(resolve(TEST_DIR, "fixture.mp3"));
    const bytes = Buffer.alloc(17 * 1024 * 1024); fixture.copy(bytes);
    const path = join(root, "audio.mp3"); await writeFile(path, bytes);
    const { child, exited } = spawnLive(process.execPath, [cliBundle, "episode", "upload-audio", show, episode, path, "--json"], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ...uploadEnv } });
    sendSignal = () => { child.kill("SIGINT"); };
    const { code, stdout: output, stderr: error } = await exited;
    expect(signalled).toBe(true);
    expect({ code, error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(output)).toMatchObject({ acceptance: "not_submitted", error: { message: expect.stringContaining("incomplete multipart parts") }, exit_code: 1 });
    expect(accepted).toBe(0);
    expect(copies).toBe(0);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
}, 20_000);

test("standalone inventory discovers, registers and displays source records and cleanup claims", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-inventory-command-"));
  const showId = "s-01234567", operationId = "12345678-1234-4234-8234-123456789abc";
  const key = `${showId}/_versions/${operationId}/cover.png`, sha256 = "a".repeat(64);
  const ref = { key, etag: '"etag"', size: 7, sha256 };
  let registered = false;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname==="/v1/shows") return Response.json({protocol_version:4,shows:[{show_id:showId,revision:1,deleted:false}],incomplete:false,issues:[],next_cursor:null});
    if (url.pathname.endsWith("/inventory") && request.method === "POST") {
      const body = await request.json() as { objects: unknown[] };
      if (JSON.stringify(body.objects) !== JSON.stringify([ref])) return new Response(null, { status: 400 });
      registered = true;
      return Response.json({ protocol_version: 4, show_id: showId, registered: [ref], skipped: [] });
    }
    if (url.pathname.endsWith("/inventory") && request.method === "GET") return Response.json({ protocol_version: 4, show_id: showId,
      records: registered ? [{ record_version: 1, ref, state: "delete_claimed", claim_operation_id: operationId, stored_at: 1, kind: "cover", episode_id: null }] : [], next_cursor: null });
    if (request.method === "HEAD" && url.pathname.endsWith(`/test-bucket/${key}`)) return new Response(null, { headers: { etag: ref.etag, "content-length": "7", "x-amz-meta-sha256": sha256 } });
    if (url.pathname === "/test-bucket/" && url.searchParams.get("prefix") === `${showId}/`) return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${showId}/</Key></Contents><Contents><Key>${showId}/_maintenance/restore.json</Key></Contents><Contents><Key>${key}</Key><Size>7</Size><ETag>&quot;etag&quot;</ETag></Contents></ListBucketResult>`, { headers: { "content-type": "application/xml" } });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    for (const [name, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, name!, value!);
    const { code, output, error } = await runCli(root, uploadEnv, "inventory", "--show", showId);
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(registered).toBe(true);
    expect(output).toContain(`delete_claimed 7 cover ${key} claim=${operationId}`);
    const { code: jsonCode, output: jsonOutput, error: jsonError } = await runCli(root, uploadEnv, "inventory", "--show", showId, "--json");
    expect({ code: jsonCode, error: jsonError }).toEqual({ code: 0, error: "" });
    expect(JSON.parse(jsonOutput)).toMatchObject({ version: 1, exit_code: 0, shows: [{ show_id: showId, issues: [], records: [{ ref, state: "delete_claimed", claim_operation_id: operationId }] }] });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("show list follows pages, filters deleted shows and reports partial failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-show-list-"));
  let partial = false;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname !== "/v1/shows" || request.headers.get("authorization") !== "Bearer admin-test") return new Response(null, { status: 401 });
    if (!url.searchParams.has("cursor")) return Response.json({ protocol_version: 4, shows: [{ show_id: "s-01234567", revision: 1, deleted: false }], incomplete: false, issues: [], next_cursor: "next" });
    return Response.json({ protocol_version: 4, shows: [{ show_id: "s-76543210", revision: 2, deleted: true }], incomplete: partial,
      issues: partial ? [{ code: "dependency_unavailable", path: "s-12345678", message: "Unavailable", severity: "error" }] : [], next_cursor: null });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const run = cliCommand(root, adminEnv, "show", "list");
    const normal = await run();
    expect(normal.code).toBe(0);
    expect(normal.output).toContain("s-01234567 revision=1");
    expect(normal.output).not.toContain("s-76543210");
    const json = await run("--json");
    expect({ code: json.code, error: json.error, result: JSON.parse(json.output) }).toEqual({ code: 0, error: "", result: { version: 1, shows: [{ show_id: "s-01234567", revision: 1, deleted: false }], issues: [], incomplete: false, exit_code: 0 } });
    partial = true;
    const all = await run("--include-deleted");
    expect(all.code).toBe(1);
    expect(all.output).toContain("s-76543210 revision=2 deleted");
    expect(all.error).toContain("Show listing is incomplete");
    const incomplete = await run("--json", "--include-deleted");
    expect({ code: incomplete.code, error: incomplete.error }).toEqual({ code: 1, error: "" });
    expect(JSON.parse(incomplete.output)).toMatchObject({ version: 1, incomplete: true, exit_code: 1, shows: [{ show_id: "s-01234567" }, { show_id: "s-76543210", deleted: true }], issues: [{ path: "s-12345678", message: "Unavailable" }] });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("cleanup previews, requires confirmation, and resumes an uncertain claimed deletion", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cleanup-command-"));
  const showId = "s-01234567", sourceOp = "12345678-1234-4234-8234-123456789abc";
  const key = `${showId}/_versions/${sourceOp}/cover.png`, sha256 = "a".repeat(64);
  const ref = { key, etag: '"etag"', size: 7, sha256 };
  let exists = true, claimId: string | null = null, state = "present", failCompletion = true, deletes = 0, claims = 0;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/inventory")) return Response.json({ protocol_version: 4, show_id: showId, records: [{ record_version: 1, ref, state,
      claim_operation_id: claimId, stored_at: 1, kind: "cover", episode_id: null }], next_cursor: null });
    if (url.pathname.endsWith("/cleanup/claim")) {
      const body = await request.json() as { operation_id: string; candidates: typeof ref[] };
      claims++;
      if (state === "present") { state = "delete_claimed"; claimId = body.operation_id; }
      return Response.json({ protocol_version: 4, show_id: showId, operation_id: body.operation_id, cutoff_at: Date.now(),
        claimed: claimId === body.operation_id && state === "delete_claimed" ? [ref] : [], skipped: claimId === body.operation_id && state === "delete_claimed" ? [] : [{ key, issues: ["already retired"] }] });
    }
    if (url.pathname.endsWith("/cleanup/complete")) {
      const body = await request.json() as { operation_id: string };
      if (failCompletion) { failCompletion = false; return new Response("unavailable", { status: 503 }); }
      if (!exists && body.operation_id === claimId) { state = "deleted"; return Response.json({ protocol_version: 4, show_id: showId, operation_id: body.operation_id, deleted: [key], unresolved: [] }); }
      return Response.json({ protocol_version: 4, show_id: showId, operation_id: body.operation_id, deleted: [], unresolved: [{ key, issues: ["present"] }] });
    }
    if (url.pathname.endsWith(`/test-bucket/${key}`) && request.method === "HEAD") return exists ? new Response(null, { headers: { etag: ref.etag, "content-length": "7", "x-amz-meta-sha256": sha256 } }) : new Response(null, { status: 404 });
    if (url.pathname.endsWith(`/test-bucket/${key}`) && request.method === "DELETE") { deletes++; exists = false; return new Response(null, { status: 204 }); }
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    for (const [name, value] of [["management_url", server.url.origin], ["r2_endpoint", server.url.origin], ["account_id", "a".repeat(32)], ["management_bucket", "test-bucket"]]) await setConfigValue(root, name!, value!);
    const run = cliCommand(root, uploadEnv, "cleanup", "--show", showId, "--older-than", "2");
    expect((await run()).output).toContain("Preview only");
    expect((await run("--apply")).code).toBe(4);
    const preview = await run("--json");
    expect({ code: preview.code, error: preview.error }).toEqual({ code: 0, error: "" });
    expect(JSON.parse(preview.output)).toMatchObject({ apply_requested: false, previews: [{ show_id: showId, candidates: [{ ref }], claims: [] }], exit_code: 0 });
    const unconfirmed = await run("--apply", "--json");
    expect(unconfirmed.code).toBe(4);
    expect(JSON.parse(unconfirmed.output)).toMatchObject({ error: { message: expect.stringContaining("--yes") }, exit_code: 4 });
    expect(claims).toBe(0);
    const uncertain = await run("--apply", "--yes", "--json");
    expect(uncertain.code).toBe(1);
    expect(JSON.parse(uncertain.output)).toMatchObject({ apply_requested: true, events: [{ type: "claim_prepared", show_id: showId, operation_id: expect.any(String) }], exit_code: 1 });
    expect(deletes).toBe(1);
    expect((await readdir(join(root, ".podaerie", "pending"))).some(name => name.startsWith("cleanup-"))).toBe(true);
    const resumed = await run("--apply", "--yes", "--json");
    expect({ code: resumed.code, error: resumed.error }).toEqual({ code: 0, error: "" });
    expect(JSON.parse(resumed.output)).toMatchObject({ events: [{ type: "pending", show_id: showId }, { type: "deleted", show_id: showId, key }], exit_code: 0 });
    expect(deletes).toBe(1);
    expect(state).toBe("deleted");
    expect((await readdir(join(root, ".podaerie", "pending"))).filter(name => name.startsWith("cleanup-"))).toHaveLength(0);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("check reports issues and optionally probes delivery without forwarding management credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-check-command-"));
  const showId = "s-01234567";
  const feedPath = `/${showId}/feed.xml`;
  const audioPath = `/${showId}/e-01234567/audio.mp3`;
  const probes: { path: string; method: string; auth: string | null; range: string | null }[] = [];
  let origin = "";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/check")) return Response.json({ protocol_version: 4, probes:0, incomplete:false, next_cursor:null, show_id: showId, revision: 3, issues: [], outcomes: [], cleanup_claims: [], delivery_base: origin, delivery_paths: [feedPath, audioPath] });
    probes.push({ path: url.pathname, method: request.method, auth: request.headers.get("authorization"), range: request.headers.get("range") });
    if (request.method === "HEAD") return new Response(null, { status: 200 });
    return new Response("x", { status: 206, headers: { "content-range": "bytes 0-0/10" } });
  } });
  origin = server.url.origin;
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", origin);
    const { code, output, error } = await runCli(root, adminEnv, "check", "--show", showId, "--delivery");
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(output).toContain("Delivery range");
    expect(probes).toHaveLength(3);
    expect(probes.every(probe => probe.auth === null)).toBe(true);
    expect(probes[2]).toMatchObject({ path: audioPath, method: "GET", range: "bytes=0-0" });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("recover submits the latest snapshot revision and reports the observed result", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-recover-command-"));
  const showId = "s-01234567";
  const ref = { key: "key", etag: '"etag"', size: 5, sha256: "a".repeat(64) };
  let received: { expected_revision: number; episode_id?: string } | undefined;
  let conflict = false;
  let delivery = "applied";
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    if (request.method==="GET") return info(showId,5);
    const input = await request.json() as { operation_id: string; expected_revision: number; episode_id?: string };
    received = input;
    if (conflict) return Response.json({ protocol_version: 4, issues: [{ code: "revision_conflict", message: "Show changed" }] }, { status: 409 });
    return Response.json({ protocol_version: 4, operation_id: input.operation_id, observed_revision: input.expected_revision, issues: [], delivery });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const { code, output, error } = await runCli(root, adminEnv, "recover", showId, "--json");
    expect({ code, error }).toEqual({ code: 0, error: "" });
    expect(JSON.parse(output)).toMatchObject({ version: 1, show_id: showId, result: { observed_revision: 5, delivery: "applied", issues: [] }, exit_code: 0 });
    expect(received?.expected_revision).toBe(5);
    expect(received?.episode_id).toBeUndefined();
    delivery = "pending";
    const { code: pendingCode, output: pendingOutput, error: pendingError } = await runCli(root, adminEnv, "recover", showId, "--json");
    expect({ pendingCode, pendingError }).toEqual({ pendingCode: 1, pendingError: "" });
    expect(JSON.parse(pendingOutput)).toMatchObject({ result: { observed_revision: 5, delivery: "pending" }, exit_code: 1 });
    conflict = true;
    const { code: staleCode, output: staleOutput, error: staleError } = await runCli(root, adminEnv, "recover", showId, "--json");
    expect(staleCode).toBe(3);
    expect(staleError).toBe("");
    expect(JSON.parse(staleOutput)).toMatchObject({ exit_code: 3, error: { code: "revision_conflict", status: 409 } });
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("edits check Worker support before detail or preview and distinguish authentication failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-capabilities-"));
  const requests: string[] = [];
  let status = 404;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    requests.push(new URL(request.url).pathname);
    if (status === 404) return new Response("Not Found", { status });
    if (status === 401) return Response.json({ issues: [{ code: "unauthorized", message: "Invalid token" }] }, { status });
    return Response.json({ protocol_version: 1 });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const edit = cliCommand(root, adminEnv, "show", "update", "s-01234567", "--title", "New");
    for (status of [404, 200, 401]) {
      const result = await edit("--dry-run", "--json");
      expect(result.code).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({ exit_code: 1, issues: [{ code: status === 401 ? "unauthorized" : "unsupported_worker" }] });
    }
    status = 404;
    expect((await edit()).error).toContain("matching PodAerie CLI and management Worker");
    expect(requests).toEqual(Array(4).fill("/v1/capabilities"));
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("management CLI reads without a local copy, rejects dirty files and previews without staging", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-direct-"));
  const show = "s-01234567", episode = "e-01234567", sha256 = "a".repeat(64);
  const state = { protocol_version: 4, show_id: show, revision: 3, publish: true, restore_hold: false, withdrawal: null };
  const row = { status: "scheduled", episode_id: episode, title: "日本語", episode_number: 2, published_at_ms: 1900000000000, sha256 };
  let preview = 0;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/capabilities") return Response.json({ protocol_version: 4 });
    if (path.endsWith("/episodes")) return Response.json({ ...state, observed_at_ms: 1, episodes: [row], next_cursor: null });
    if (path.endsWith("/" + episode)) return Response.json({ ...state, ...row, guid: "guid", audio: null, issues: [],
      author:{value:null,source:"show"}, artwork:{value:null,source:"show"}, audio_url: null, feed_url: null, toml: `schema_version=1\nid="${episode}"\nshow_id="${show}"\ntimezone="UTC"\ntitle="日本語"\n` });
    if (path.endsWith("/preview")) {
      preview++;
      return Response.json({ protocol_version: 4, observed_at_ms: 1, changes: [
        { episode_id: episode, fields: ["description"], feed: "none", audio: "none", consent: "none" }] });
    }
    throw new Error("Unexpected upload");
  } });
  const episodeCommand = cliCommand(root, adminEnv, "episode");
  const run = async (...args: string[]) => {
    const { code, output } = await episodeCommand(...args, "--json");
    const response = JSON.parse(output);
    expect(response.exit_code).toBe(code);
    return response;
  };
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    expect((await run("list", show, "--limit", "1")).data.episodes).toEqual([{ ...row, published_at: new Date(row.published_at_ms).toISOString() }]);
    expect((await run("list", show, "--unknown")).exit_code).toBe(2);
    expect((await run("update", show, episode, "--title", "test", "--if-hash", "b".repeat(64))).exit_code).toBe(3);
    const result = await run("update", show, episode, "--description", "A\nB", "--dry-run");
    expect(result.exit_code).toBe(0);
    expect(result.data.toml).toContain("description");
    const file = join(root, ".podaerie", "description.txt");
    await writeFile(file, "音".repeat(90000));
    expect(await run("update", show, episode, "--description-file", file, "--dry-run")).toMatchObject({
      exit_code: 2, issues: [{ code: "preview_too_large", message: expect.stringContaining("256 KiB") }] });
    expect(await readdir(root)).toEqual([".podaerie"]);
    await newShow(root, () => show);
    await newEpisode(root, show, () => episode);
    expect((await run("update", show, episode, "--title", "blocked")).exit_code).toBe(3);
    expect(preview).toBe(1);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

async function directEditFixture() {
  const root = await mkdtemp(join(tmpdir(), "podaerie-edit-"));
  await initWorkspace(root);
  const show = await newShow(root), path = join(root, show, "show.toml");
  const statePath = join(root, ".podaerie", "state.json"), pending = join(root, ".podaerie", "pending");
  const original = await readFile(path, "utf8");
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  let remote = original, uploaded = "", revision = 7;
  const requests: string[] = [];
  const hooks = { unchanged: false, delivery: "applied", supersede: () => { remote = original; revision++; }, afterSubmit: async () => {} };
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/info")) return Response.json({ protocol_version: 4, show_id: show, revision, publish: false,
      restore_hold: false, withdrawal: null, sha256: hash(remote), toml: remote, feed_url: null, next_reservation: null, issues: [],
      counts: { draft: 0, unpublished: 0, scheduled: 0, publishing: 0, published: 0, error: 0 } });
    if (url.pathname.endsWith("/capabilities")) return Response.json({ protocol_version: 4 });
    if (url.pathname.endsWith("/preview")) return Response.json({ protocol_version: 4, observed_at_ms: 1, changes: [
      { episode_id: null, fields: ["title"], feed: "none", audio: "none", consent: "none" }] });
    if (url.pathname.endsWith("/operations")) {
      const body = await request.text();
      requests.push(body);
      const { operation_id } = JSON.parse(body);
      uploaded=JSON.parse(body).payload.show.toml;
      const retry = url.search === "?retry=1";
      if(hooks.unchanged) return Response.json({protocol_version:4,operation_id,accepted_revision:revision,acceptance:"unchanged",validation_issues:[],delivery:"applied",targets:[{episode_id:null,sha256:hash(remote)}]});
      if (!retry) { remote = uploaded; revision = 9; await hooks.afterSubmit(); }
      return Response.json({ protocol_version: 4, operation_id, targets:[{episode_id:null,sha256:hash(uploaded)}],accepted_revision: revision, acceptance: retry ? "already_accepted" : "accepted",
        validation_issues: [], delivery: hooks.delivery });
    }
    return new Response(null, { status: 404 });
  } });
  await setConfigValue(root,"management_url",server.url.origin);
  const run = cliCommand(root,adminEnv);
  return { show, path, statePath, pending, original, hooks, requests, run,
    edit: (...args: string[]) => run("show", "update", show, "--title", "Edited", ...args),
    async close() {
      server.stop(true);
      await chmod(pending, 0o700).catch(() => {});
      await rm(root, { recursive: true, force: true });
    } };
}

test("direct no-ops return IDs without advancing the local revision or leaving pending requests", async () => {
  const f = await directEditFixture();
  try {
    const before = await readFile(f.statePath, "utf8");
    const local = await f.run("show", "update", f.show, "--title", "", "--json");
    expect(JSON.parse(local.output)).toMatchObject({ exit_code: 0, data: { acceptance: "unchanged", operation_id: expect.any(String), revision: 7 } });
    expect(f.requests).toHaveLength(0);
    f.hooks.unchanged = true;
    const server = await f.edit("--json");
    expect(server.code).toBe(0);
    expect(JSON.parse(server.output)).toMatchObject({ exit_code: 0, issues: [], next_action: null,
      data: { acceptance: "unchanged", operation_id: JSON.parse(f.requests[0]!).operation_id, revision: 7 } });
    expect(await readdir(f.pending)).toEqual([]);
    expect(await readFile(f.statePath, "utf8")).toBe(before);
    expect(await readFile(f.path, "utf8")).toBe(f.original);
  } finally { await f.close(); }
});

test("direct edit retries after TOML replacement but before baseline persistence without rewriting installed bytes", async () => {
  const f = await directEditFixture();
  try {
    const before = await readFile(f.statePath, "utf8");
    f.hooks.afterSubmit = async () => { await writeFile(f.statePath, "broken"); };
    const failed = await f.edit("--json");
    const id = JSON.parse(f.requests[0]!).operation_id;
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.output)).toMatchObject({ exit_code: 1, next_action: "podaerie operation retry " + id,
      data: { acceptance: "accepted", accepted_revision: 9, delivery: "applied", local_refresh: "failed", receipt_retained: true },
      issues: [{ code: "local_refresh_failed" }] });
    const installed = await readFile(f.path, "utf8"), inode = (await stat(f.path)).ino;
    expect(installed).toContain("Edited");
    await writeFile(f.statePath, before);
    const replay = await f.run("operation", "retry", id, "--json");
    expect(JSON.parse(replay.output)).toMatchObject({ exit_code: 0, local_refresh: "updated", baseline_updated: true,
      result: { acceptance: "already_accepted" } });
    expect(f.requests[1]).toBe(f.requests[0]);
    expect((await stat(f.path)).ino).toBe(inode);
    const baseline = JSON.parse(await readFile(f.statePath, "utf8")).shows[f.show];
    expect(baseline.files["show.toml"].sha256).toBe(createHash("sha256").update(installed).digest("hex"));
    expect(baseline.revision).not.toBe(9);
    expect(await readdir(f.pending)).toEqual([]);
  } finally { await f.close(); }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("cleanup failures keep accepted results visible to humans and agents", async () => {
  const f = await directEditFixture();
  try {
    f.hooks.afterSubmit = async () => { await chmod(f.pending, 0o500); };
    const first = await f.edit("--json");
    const id = JSON.parse(f.requests[0]!).operation_id;
    expect(first.code).toBe(1);
    expect(first.error).toBe("");
    expect(JSON.parse(first.output)).toMatchObject({ exit_code: 1, next_action: "podaerie operation retry " + id,
      data: { acceptance: "accepted", accepted_revision: 9, delivery: "applied", local_refresh: "updated", receipt_retained: true },
      issues: [{ code: "local_cleanup_failed" }] });
    const retry = await f.run("operation", "retry", id);
    expect(retry.code).toBe(1);
    expect(retry.output).toContain("Local refresh: updated");
    expect(retry.error).toContain("accepted at revision 9");
    expect(retry.error).toContain("Do not repeat the edit");
    await chmod(f.pending, 0o700);
    await writeFile(f.path, "new local edit");
    const last = await f.run("operation", "retry", id, "--json");
    expect(JSON.parse(last.output)).toMatchObject({ exit_code: 0, local_refresh: "skipped", next_action: "podaerie pull --show " + f.show });
    expect(await readFile(f.path, "utf8")).toBe("new local edit");
    expect(await readdir(f.pending)).toEqual([]);
  } finally { await f.close(); }
});

test("direct edits leave an absent target absent and preserve superseded local state", async () => {
  for (const missing of [true, false]) {
    const f = await directEditFixture();
    try {
      if (missing) await rm(f.path);
      else f.hooks.afterSubmit = async () => f.hooks.supersede();
      const before = await readFile(f.statePath, "utf8");
      const result = await f.edit("--json");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.output)).toMatchObject({ exit_code: 0, next_action: missing ? null : "podaerie pull --show " + f.show,
        data: { acceptance: "accepted", local_refresh: missing ? "absent" : "skipped", receipt_retained: false } });
      if (missing) await expect(stat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
      else expect(await readFile(f.path, "utf8")).toBe(f.original);
      expect(await readFile(f.statePath, "utf8")).toBe(before);
      expect(await readdir(f.pending)).toEqual([]);
    } finally { await f.close(); }
  }
});

test("pending direct edits recommend a delivery probe in text and JSON", async () => {
  for (const json of [true, false]) {
    const f = await directEditFixture();
    try {
      f.hooks.delivery = "pending";
      const result = await f.edit(...(json ? ["--json"] : []));
      const command = `podaerie check --show ${f.show} --delivery`;
      expect(result.code).toBe(1);
      if (json) expect(JSON.parse(result.output)).toMatchObject({ next_action: command, data: { delivery: "pending" } });
      else expect(result.error).toContain(command);
    } finally { await f.close(); }
  }
});

test("Episode text and JSON keep the same order and limit across pages and only label overdue reservations", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-pages-")), show = "s-01234567";
  const state = { protocol_version: 4, show_id: show, revision: 7, publish: true, restore_hold: false, withdrawal: null };
  const rows = ["scheduled", "publishing", "published", "scheduled", "scheduled"].map((status, i) => ({
    episode_id: "e-0123456" + i, title: "Test " + i, status, published_at_ms: 1000 + i, episode_number: i + 1, sha256: "a".repeat(64),
  }));
  const calls: string[] = [];
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname==="/v1/capabilities") return Response.json({protocol_version:4});
    const url = new URL(request.url);
    if (url.pathname.endsWith("/episodes")) {
      const cursor = url.searchParams.get("cursor");
      calls.push([cursor, url.searchParams.get("limit"), url.searchParams.get("sort"), url.searchParams.get("search")].join("/"));
      return Response.json({ ...state, observed_at_ms: 1002, episodes: cursor ? rows.slice(2, 4) : rows.slice(0, 2),
        next_cursor: cursor ? "third" : "second" });
    }
    const row = rows.find(item => url.pathname.endsWith("/" + item.episode_id));
    if (row) return Response.json({ ...state, ...row, audio: null, guid: "guid", issues: [], author:{value:null,source:"show"}, artwork:{value:null,source:"show"}, audio_url: null, feed_url: null, toml: "schema_version=1" });
    return new Response(null, { status: 404 });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const run = cliCommand(root, adminEnv, "episode");
    const args = ["list", show, "--limit", "4", "--sort", "oldest", "--search", "Test"];
    const text = await run(...args), json = await run(...args, "--json");
    expect([text.code, json.code]).toEqual([0, 0]);
    const pages = ["/4/oldest/Test", "second/2/oldest/Test"];
    expect(calls).toEqual([...pages, ...pages]);
    const ids = JSON.parse(json.output).data.episodes.map((item: { episode_id: string }) => item.episode_id);
    expect(ids).toEqual(rows.slice(0, 4).map(item => item.episode_id));
    expect(text.output.match(/e-\d{8}/g)).toEqual(ids);
    expect(text.output.match(/\(overdue\)/g)).toHaveLength(1);
    expect(text.output).toContain("(overdue) " + ids[0]);
    expect(json.output).not.toContain("(overdue)");
    expect((await run("info", show, ids[0])).output).toContain("(overdue)");
    expect((await run("info", show, ids[1])).output).not.toContain("(overdue)");
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("old Worker stops media staging and keeps a pending retry intact",async()=>{
  const root=await mkdtemp(join(tmpdir(),"podaerie-protocol-"));
  const calls:string[]=[];
  const server=await serveFetch({hostname:"127.0.0.1",port:0,fetch(request){
    calls.push(new URL(request.url).pathname);
    return Response.json({protocol_version:2});
  }});
  try {
    await initWorkspace(root);
    for(const [key,value] of Object.entries({management_url:server.url.origin,r2_endpoint:server.url.origin,
      account_id:"a".repeat(32),management_bucket:"test-bucket"})) await setConfigValue(root,key,value);
    for (const file of ["fixture.mp3", "fixture.aac"]) {
      const upload=await runCli(root,uploadEnv,"episode","upload-audio","s-01234567","e-01234567",join(TEST_DIR,file),"--json");
      expect(JSON.parse(upload.output)).toMatchObject({acceptance:"rejected",error:{code:"unsupported_worker"}});
    }
    const id=crypto.randomUUID();
    await savePendingOperation(root,"s-01234567",{protocol_version:4,operation_id:id,expected_revision:1,action:"show.delete",payload:{confirmed:true}});
    const retry=await runCli(root,adminEnv,"operation","retry",id,"--json");
    expect(JSON.parse(retry.output).receipt_retained).toBe(true);
    expect(await readdir(join(root,".podaerie/pending"))).toContain(id+".json");
    expect(calls).toEqual(Array(3).fill("/v1/capabilities"));
  } finally {server.stop(true);await rm(root,{recursive:true,force:true});}
});

test("offline import dispatch and local check reject invalid options without configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-import-cli-"));
  const run = cliCommand(root, {});
  try {
    expect((await run("import", "--help")).output).toContain("--max-download-bytes");
    for (const args of [["import", "upload"], ["import","https://example.org", "--timezone","Invalid/City"],
      ["check","--local","--delivery"], ["check","--local"]]) {
      const result = await run(...args, "--json");
      expect(result.code).toBe(2);
      expect(JSON.parse(result.output).exit_code).toBe(2);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed retirement reports the persisted transition without repeating the write", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-retirement-"));
  const show = "s-01234567";
  const actions: string[] = [];
  let operation: string | null = null;
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({protocol_version:4});
    const input = await request.json() as {action:string, operation_id:string};
    actions.push(input.action);
    if (input.action === "finish") {
      operation = input.operation_id;
      return Response.json({message:"Withdrawal failed"}, {status:409});
    }
    return Response.json({
      protocol_version:4, show_id:show, workers_base:"https://old.example.org", delivery_base:"https://old.example.org",
      state:operation ? "finishing" : "forwarding", revision:operation ? 3 : 2, pending:operation ? "finish" : null,
      operation_id:operation, destination:"https://new.example.org/feed.xml", rule_ref:null,
      withdrawal:operation ? "failed" : null, next_action:operation ? "Repeat show redirect-finish" : null,
    });
  } });
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    const {code,output} = await runCli(root,adminEnv,"show","redirect-finish",show,"--yes","--json");
    expect(actions).toEqual(["status","finish","status"]);
    expect(code).toBe(3);
    expect(JSON.parse(output)).toMatchObject({data:{pending:"finish",operation_id:operation,withdrawal:"failed"},next_action:"Repeat show redirect-finish"});
  } finally { server.stop(true); await rm(root, {recursive:true,force:true}); }
});

test("cancel during start requires consent and submits a fresh operation at the current revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-cancel-start-"));
  const show = "s-01234567";
  const start = crypto.randomUUID();
  const writes: {action:string,operation_id:string,expected_revision:number}[] = [];
  const server = await serveFetch({hostname:"127.0.0.1",port:0,async fetch(request) {
    if (new URL(request.url).pathname === "/v1/capabilities") return Response.json({protocol_version:4});
    const input = await request.json() as typeof writes[number];
    if (input.action !== "status") {
      writes.push(input);
      return Response.json({issues:[{code:"transfer_conflict",message:"Simulated conflict"}]}, {status:409});
    }
    return Response.json({
      protocol_version:4,show_id:show,workers_base:"https://old.example.org",delivery_base:"https://old.example.org",
      state:"normal",revision:7,expected_revision:6,pending:"start",operation_id:start,drafts:2,
      destination:"https://unreachable.invalid/feed.xml",rule_ref:null,withdrawal:null,next_action:"Retry start or cancel",
    });
  }});
  try {
    await initWorkspace(root);
    await setConfigValue(root,"management_url",server.url.origin);
    const cancel = (...args:string[]) => runCli(root,adminEnv,"show","redirect-cancel",show,"--json",...args);
    const declined = await cancel();
    expect(declined.code).toBe(4);
    expect(JSON.parse(declined.output).issues[0].message).toContain("2 draft or unpublished Episodes");
    expect(writes).toHaveLength(0);
    expect((await cancel("--yes")).code).toBe(3);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({action:"cancel",expected_revision:7});
    expect(writes[0]!.operation_id).not.toBe(start);
  } finally { server.stop(true); await rm(root,{recursive:true,force:true}); }
});

test("import upload reports unsupported_worker before writing to an old installation", async () => {
  const { prepareImport } = await import("../src/import");
  const root = await mkdtemp(join(tmpdir(), "podaerie-import-protocol-"));
  const calls: string[] = [];
  const server = await serveFetch({ hostname: "127.0.0.1", port: 0, fetch(request) {
    calls.push(new URL(request.url).pathname);
    return Response.json({ protocol_version: 2 });
  }});
  try {
    const rss = `<rss><channel><title>Demo</title><description>Notes</description><link>https://example.org/</link>
      <itunes:category text="Technology"/><itunes:explicit>false</itunes:explicit><language>ja</language>
      <itunes:image href="https://example.org/pic"/>
      <item><title>One</title><guid>original</guid><description>Text</description>
      <pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
      <enclosure url="https://example.org/audio"/></item></channel></rss>`;
    const source = "https://example.org/rss";
    const input = await prepareImport(root, source, { timezone: "UTC" }, async url => {
      if (url === source) return new Response(rss);
      if (url.endsWith("/pic")) return new Response(new Uint8Array(PNG.sync.write(new PNG({width:1400,height:1400}),{colorType:2})));
      return new Response(await readFile(join(TEST_DIR, "fixture.aac")));
    });
    expect(input.exit_code).toBe(0);
    await initWorkspace(root);
    for (const [key, value] of Object.entries({management_url:server.url.origin, r2_endpoint:server.url.origin,
      account_id:"a".repeat(32), management_bucket:"test-bucket", delivery_bucket:"test-delivery"}))
      await setConfigValue(root, key, value);
    const result = await runCli(root, uploadEnv, "import", "upload", "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ completed:0, unresolved:1,
      issues:[{severity:"error", path:input.plan.show_id, code:"unsupported_worker"}] });
    expect(calls).toEqual(["/v1/capabilities"]);
  } finally {
    server.stop(true);
    await rm(root, {recursive:true, force:true});
  }
});

test("phase 2 CLI UX: profiles, auth list, feed URLs, single-Show omission, and import verify", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-phase2-cli-"));
  const xdg = join(root, "xdg");
  const credDir = join(xdg, "podaerie");
  const showId = "s-01234567";
  const epId = "e-01234567";
  const showToml = `schema_version = 1\nid = "${showId}"\npublish = true\ntitle = "Demo"\ndescription = "About"\nwebsite = "https://example.org"\nlanguage = "ja"\nartwork = "cover.jpg"\ncategories = [{ name = "Technology" }]\nexplicit = false\ntimezone = "UTC"\ntype = "episodic"\n`;
  const showSha = createHash("sha256").update(showToml).digest("hex");
  const epToml = `schema_version = 1\nid = "${epId}"\nshow_id = "${showId}"\npublish = true\ntitle = "Ep 1"\ndescription = "Body"\ntimezone = "UTC"\npublished_at = 2020-03-24T22:00:00\nepisode_type = "full"\n`;
  const epSha = createHash("sha256").update(epToml).digest("hex");
  const audioBytes = Buffer.alloc(512, 7);

  let serverOrigin = "";
  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === `/${showId}/feed.xml`) {
        const xml = `<rss version="2.0"><channel><title>Demo</title>
          <item><title>Ep 1</title><guid isPermaLink="false">g-ep1</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
            <enclosure url="${serverOrigin}/${showId}/${epId}/audio.mp3" length="${audioBytes.length}" type="audio/mpeg"/></item>
        </channel></rss>`;
        return new Response(xml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
      }
      if (url.pathname === `/${showId}/${epId}/audio.mp3`) {
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers: { "Content-Length": String(audioBytes.length), "Content-Type": "audio/mpeg" } });
        }
        if (req.headers.get("range") === "bytes=0-0") {
          return new Response(audioBytes.subarray(0, 1), {
            status: 206,
            headers: { "Content-Range": `bytes 0-0/${audioBytes.length}`, "Content-Length": "1" },
          });
        }
        return new Response(audioBytes, { status: 200 });
      }
      if (req.headers.get("authorization") !== "Bearer prod-secret-token") {
        return Response.json({ issues: [{ code: "unauthorized", message: "Unauthorized" }] }, { status: 401 });
      }
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
      if (url.pathname === "/v1/shows") {
        return Response.json({ protocol_version: 4, shows: [{ show_id: showId, revision: 2, deleted: false }], issues: [], incomplete: false, next_cursor: null });
      }
      if (url.pathname === `/v1/shows/${showId}/info`) {
        return Response.json({
          protocol_version: 4, show_id: showId, revision: 2, publish: true, restore_hold: false, withdrawal: null,
          sha256: showSha, toml: showToml, feed_url: null,
          counts: { draft: 0, unpublished: 0, scheduled: 0, publishing: 0, published: 1, error: 0 },
          next_reservation: null, issues: [],
        });
      }
      if (url.pathname === `/v1/shows/${showId}/episodes`) {
        return Response.json({
          protocol_version: 4, show_id: showId, revision: 2, publish: true, restore_hold: false, withdrawal: null,
          observed_at_ms: Date.now(), next_cursor: null,
          episodes: [{ episode_id: epId, title: "Ep 1", episode_number: 1, status: "published", published_at_ms: Date.UTC(2020, 2, 24, 22, 0, 0), sha256: epSha }],
        });
      }
      if (url.pathname === `/v1/shows/${showId}/episodes/${epId}`) {
        return Response.json({
          protocol_version: 4, show_id: showId, revision: 2, publish: true, restore_hold: false, withdrawal: null,
          episode_id: epId, title: "Ep 1", episode_number: 1, status: "published", published_at_ms: Date.UTC(2020, 2, 24, 22, 0, 0),
          sha256: epSha, toml: epToml, guid: "g-ep1",
          audio: { mime: "audio/mpeg", size: audioBytes.length, duration_ms: 1000 },
          author: { value: null, source: "show" }, artwork: { value: null, source: "show" },
          audio_url: `${serverOrigin}/${showId}/${epId}/audio.mp3`, feed_url: `${serverOrigin}/${showId}/feed.xml`, issues: [],
        });
      }
      if (url.pathname === `/v1/shows/${showId}/check`) {
        return Response.json({
          protocol_version: 4, show_id: showId, revision: 2, incomplete: false, next_cursor: null, probes: 0,
          delivery_base: serverOrigin, delivery_paths: [`/${showId}/feed.xml`],
          issues: [], outcomes: [], cleanup_claims: [],
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  serverOrigin = server.url.origin;

  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", serverOrigin);
    await setConfigValue(root, "delivery_base", serverOrigin);
    await setConfigValue(root, "profile", "prod");
    await setSecret(credDir, "admin_token", "legacy-secret-token");
    await setSecret(credDir, "admin_token", "prod-secret-token", "prod");
    await setSecret(credDir, "r2_access_key_id", "prod-key", "prod");
    await mkdir(join(root, showId), { recursive: true });
    await writeFile(join(root, showId, "show.toml"), showToml);

    const env = { XDG_CONFIG_HOME: xdg };

    // 1. auth list shows active profile and keys without leaking secret values
    const authRes = await runCli(root, env, "auth", "list", "--json");
    expect(authRes.code).toBe(0);
    expect(authRes.output).not.toContain("prod-secret-token");
    expect(authRes.output).not.toContain("legacy-secret-token");
    expect(JSON.parse(authRes.output)).toMatchObject({
      active_profile: "prod",
      legacy: ["admin_token"],
      profiles: [{ name: "prod", keys: ["admin_token", "r2_access_key_id"] }],
    });

    // 2. show list uses profile token and displays ready-to-subscribe feed_url
    const listRes = await runCli(root, env, "show", "list", "--json");
    expect(listRes.code).toBe(0);
    expect(JSON.parse(listRes.output).shows[0].feed_url).toBe(`${serverOrigin}/${showId}/feed.xml`);

    // 3. Single-Show omission works for show info, episode list, episode info, and episode new
    const infoRes = await runCli(root, env, "show", "info");
    expect(infoRes.code).toBe(0);
    expect(infoRes.output).toContain(`Feed URL: ${serverOrigin}/${showId}/feed.xml`);

    const epListRes = await runCli(root, env, "episode", "list", "--json");
    expect(epListRes.code).toBe(0);
    expect(JSON.parse(epListRes.output).data.episodes[0].episode_id).toBe(epId);

    const epInfoRes = await runCli(root, env, "episode", "info", epId, "--json");
    expect(epInfoRes.code).toBe(0);
    expect(JSON.parse(epInfoRes.output).data.show_id).toBe(showId);

    const checkRes = await runCli(root, env, "check");
    expect(checkRes.code).toBe(0);
    expect(checkRes.output).toContain(`Feed URL: ${serverOrigin}/${showId}/feed.xml`);

    // 4. import verify --json via compiled CLI
    const oldXml = join(root, "old-source.xml");
    await writeFile(oldXml, `<rss version="2.0"><channel><title>Demo</title>
      <item><title>Ep 1</title><guid isPermaLink="false">g-ep1</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
        <enclosure url="https://old.example/ep1.mp3" length="${audioBytes.length}" type="audio/mpeg"/></item>
    </channel></rss>`);
    const verifyRes = await runCli(root, env, "import", "verify", "--old", oldXml, "--json");
    expect(verifyRes.code).toBe(0);
    expect(JSON.parse(verifyRes.output)).toMatchObject({
      stage: "import.verify",
      show_id: showId,
      passed: true,
      counts: { old: 1, new: 1, matched: true },
      range_probes: [{ guid: "g-ep1", range_status: 206, ok: true }],
    });
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("fresh clone without state.json blocks write commands until pull hydrates baseline and refuses corrupt state", async () => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-clone-hydrate-"));
  const showMatch = "s-11111111";
  const showDiverge = "s-22222222";
  const matchToml = `schema_version = 1\nid = "${showMatch}"\ntitle = "Matching Show"\n`;
  const remoteDivergeToml = `schema_version = 1\nid = "${showDiverge}"\ntitle = "Remote Show"\n`;
  const localDivergeToml = `schema_version = 1\nid = "${showDiverge}"\ntitle = "Local Show"\n`;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  let remoteShows: string[] = [showMatch, showDiverge];
  let mutationRequests = 0;

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "GET") mutationRequests++;
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
      if (url.pathname === "/v1/shows") {
        return Response.json({
          protocol_version: 4,
          shows: remoteShows.map(show_id => ({ show_id, revision: 2, deleted: false, restore_hold: false })),
          issues: [],
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showMatch}/info`) return info(showMatch, 2, undefined, matchToml);
      if (url.pathname === `/v1/shows/${showMatch}/snapshot`) {
        return Response.json({
          protocol_version: 4,
          show_id: showMatch,
          revision: 2,
          entries: [{ episode_id: null, deleted: false, toml: matchToml, sha256: sha(matchToml) }],
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showDiverge}/snapshot`) {
        return Response.json({
          protocol_version: 4,
          show_id: showDiverge,
          revision: 2,
          entries: [{ episode_id: null, deleted: false, toml: remoteDivergeToml, sha256: sha(remoteDivergeToml) }],
          next_cursor: null,
        });
      }
      return new Response("not found", { status: 404 });
    },
  });

  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", server.url.origin);
    await mkdir(join(root, showMatch), { recursive: true });
    await writeFile(join(root, showMatch, "show.toml"), matchToml);
    await mkdir(join(root, showDiverge), { recursive: true });
    await writeFile(join(root, showDiverge, "show.toml"), localDivergeToml);

    const statePath = join(root, ".podaerie", "state.json");
    await rm(statePath);

    // Push, draft creation, and direct mutations must abort before sending remote mutations.
    const pushBefore = await runCli(root, adminEnv, "push", "--json");
    expect(pushBefore.code).toBe(1);
    expect(JSON.parse(pushBefore.output).error.message).toContain("podaerie pull");

    const showNewBefore = await runCli(root, adminEnv, "show", "new");
    expect(showNewBefore.code).toBe(1);
    expect(showNewBefore.error).toContain("podaerie pull");

    const epNewBefore = await runCli(root, adminEnv, "episode", "new", showMatch);
    expect(epNewBefore.code).toBe(1);
    expect(epNewBefore.error).toContain("podaerie pull");

    const directUpdateBefore = await runCli(root, adminEnv, "show", "update", showMatch, "--title", "Changed", "--json");
    expect(directUpdateBefore.code).toBe(1);
    expect(JSON.parse(directUpdateBefore.output).issues[0].message).toContain("podaerie pull");

    const deleteBefore = await runCli(root, adminEnv, "show", "delete", showMatch, "--yes", "--json");
    expect(deleteBefore.code).toBe(1);
    expect(JSON.parse(deleteBefore.output).error.message).toContain("podaerie pull");

    expect(mutationRequests).toBe(0);

    // Full pull hydrates state.json, keeps matching TOML without .bak, and backs up divergent TOML.
    const pullRes = await runCli(root, adminEnv, "pull", "--json");
    expect(pullRes.code).toBe(0);
    expect(JSON.parse(pullRes.output)).toMatchObject({
      version: 1,
      exit_code: 0,
      shows: [
        { show_id: showMatch, revision: 2, backups: [] },
        { show_id: showDiverge, revision: 2, backups: [join(root, showDiverge, "show.toml.bak")] },
      ],
    });
    expect(await readdir(join(root, showMatch))).toEqual(["show.toml"]);
    expect(await readFile(join(root, showDiverge, "show.toml"), "utf8")).toBe(remoteDivergeToml);
    expect(await readFile(join(root, showDiverge, "show.toml.bak"), "utf8")).toBe(localDivergeToml);
    const hydrated = JSON.parse(await readFile(statePath, "utf8"));
    expect(Object.keys(hydrated.shows).sort()).toEqual([showMatch, showDiverge]);

    // After hydration, push detects no changes.
    const pushAfter = await runCli(root, adminEnv, "push");
    expect(pushAfter.code).toBe(0);
    expect(pushAfter.output).toContain("No changed metadata.");

    // Zero remote Shows on a fresh clone initializes an empty baseline.
    remoteShows = [];
    await rm(statePath);
    const emptyPull = await runCli(root, adminEnv, "pull");
    expect(emptyPull.code).toBe(0);
    expect(emptyPull.output).toContain("No Shows found.");
    expect(JSON.parse(await readFile(statePath, "utf8"))).toEqual({ version: 1, shows: {} });

    // Corrupt state.json must fail without being overwritten on both 0-Show and non-empty pulls.
    const corrupt = "{corrupt-state-json";
    await writeFile(statePath, corrupt);
    const corruptEmptyPull = await runCli(root, adminEnv, "pull", "--json");
    expect(corruptEmptyPull.code).toBe(1);
    expect(await readFile(statePath, "utf8")).toBe(corrupt);

    remoteShows = [showMatch];
    const corruptNonEmptyPull = await runCli(root, adminEnv, "pull", "--json");
    expect(corruptNonEmptyPull.code).toBe(1);
    expect(await readFile(statePath, "utf8")).toBe(corrupt);
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
