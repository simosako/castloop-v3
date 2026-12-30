import { afterEach, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { canonicalToml, episodeSchema, parseToml, showSchema, stringifyToml } from "@castloop/domain";
import { setConfigValue, setSecret } from "../src/config";
import { createEpisodeWorkflow, createShowWorkflow, type PromptIO } from "../src/create";
import { initWorkspace } from "../src/workspace";
import { serveFetch } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));

const dirs: string[] = [];
afterEach(async () => {
  process.exitCode = 0;
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function makeValidCover(path: string, alpha = false) {
  const image = new PNG({ width: 1400, height: 1400 });
  image.data.fill(255);
  await writeFile(path, PNG.sync.write(image, { colorType: alpha ? 6 : 2 }));
}

async function createMockServer() {
  const r2Objects = new Map<string, { body: Buffer; etag: string; sha256: string }>();
  const shows = new Map<string, { revision: number; toml: string; sha256: string; hasCover: boolean }>();
  const episodes = new Map<string, { revision: number; toml: string; sha256: string; hasAudio: boolean; artwork?: string }>();
  const requests: string[] = [];

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      requests.push(`${req.method} ${url.pathname}`);
      // Mock R2 S3 PUT/HEAD
      if (url.pathname.startsWith("/test-mgmt/")) {
        const key = url.pathname.slice("/test-mgmt/".length);
        if (req.method === "PUT") {
          const body = Buffer.from(await req.arrayBuffer());
          const etag = `"${createHash("md5").update(body).digest("hex")}"`;
          const sha256 = req.headers.get("x-amz-meta-sha256") ?? createHash("sha256").update(body).digest("hex");
          r2Objects.set(key, { body, etag, sha256 });
          return new Response(null, { status: 200, headers: { ETag: etag } });
        }
        if (req.method === "HEAD") {
          const entry = r2Objects.get(key);
          if (!entry) return new Response(null, { status: 404 });
          return new Response(null, {
            status: 200,
            headers: {
              ETag: entry.etag,
              "Content-Length": String(entry.body.length),
              "x-amz-meta-sha256": entry.sha256,
            },
          });
        }
      }
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: 4 });
      const showDetailMatch = /^\/v1\/shows\/(s-[a-z0-9]{8})\/info$/.exec(url.pathname);
      if (showDetailMatch && req.method === "GET") {
        const showId = showDetailMatch[1]!;
        const entry = shows.get(showId);
        if (!entry) return Response.json({ issues: [{ code: "not_found", message: "Not found" }] }, { status: 404 });
        return Response.json({
          protocol_version: 4,
          show_id: showId,
          revision: entry.revision,
          publish: false,
          restore_hold: false,
          withdrawal: null,
          sha256: entry.sha256,
          toml: entry.toml,
          feed_url: null,
          issues: entry.hasCover ? [] : [{ code: "show_cover_missing", path: "show.artwork", message: "Missing cover", severity: "error" }],
          counts: { draft: 0, unpublished: 0, scheduled: 0, publishing: 0, published: 0, error: 0 },
          next_reservation: null,
        });
      }
      const epDetailMatch = /^\/v1\/shows\/(s-[a-z0-9]{8})\/episodes\/(e-[a-z0-9]{8})$/.exec(url.pathname);
      if (epDetailMatch && req.method === "GET") {
        const [, showId, epId] = epDetailMatch;
        const entry = episodes.get(`${showId}/${epId}`);
        if (!entry) return Response.json({ issues: [{ code: "not_found", message: "Not found" }] }, { status: 404 });
        return Response.json({
          protocol_version: 4,
          show_id: showId,
          episode_id: epId,
          revision: entry.revision,
          publish: false,
          restore_hold: false,
          withdrawal: null,
          status: "draft",
          title: "Ep",
          episode_number: null,
          published_at_ms: null,
          sha256: entry.sha256,
          toml: entry.toml,
          guid: "urn:uuid:12345678-1234-4234-8234-123456789abc",
          audio: entry.hasAudio ? { mime: "audio/mpeg", size: 1167, duration_ms: 1000 } : null,
          audio_url: null,
          feed_url: null,
          issues: [],
          author: { value: null, source: "show" },
          artwork: { value: entry.artwork ?? null, source: entry.artwork ? "episode" : "show" },
        });
      }
      const opMatch = /^\/v1\/shows\/(s-[a-z0-9]{8})\/operations$/.exec(url.pathname);
      if (opMatch && req.method === "POST") {
        const showId = opMatch[1]!;
        const op = await req.json() as Record<string, unknown>;
        if (op.action === "metadata.batch") {
          const payload = op.payload as { show?: { mode: string; toml: string }; episodes: { mode: string; episode_id: string; toml: string }[] };
          const targets: { episode_id: string | null; sha256: string }[] = [];
          const issues: { code: string; path: string; message: string; severity: "error" | "warning" }[] = [];
          let nextRev = (shows.get(showId)?.revision ?? 0) + 1;
          if (payload.show) {
            const parsed = showSchema.parse(parseToml(payload.show.toml));
            const canon = canonicalToml(parsed);
            const sha = createHash("sha256").update(canon).digest("hex");
            shows.set(showId, { revision: nextRev, toml: canon, sha256: sha, hasCover: false });
            targets.push({ episode_id: null, sha256: sha });
            issues.push({ code: "show_cover_missing", path: "show.artwork", message: "Cover required", severity: "error" });
          }
          for (const ep of payload.episodes) {
            const parsed = episodeSchema.parse(parseToml(ep.toml));
            const canon = canonicalToml(parsed);
            const sha = createHash("sha256").update(canon).digest("hex");
            episodes.set(`${showId}/${ep.episode_id}`, { revision: nextRev, toml: canon, sha256: sha, hasAudio: false });
            const show = shows.get(showId)!;
            show.revision = nextRev;
            targets.push({ episode_id: ep.episode_id, sha256: sha });
            issues.push({ code: "episode_audio_missing", path: `episodes.${ep.episode_id}.audio`, message: "Missing audio", severity: "error" });
            if (!parsed.published_at) {
              issues.push({ code: "required", path: `episodes.${ep.episode_id}.published_at`, message: "Required for publication", severity: "error" });
            }
          }
          return Response.json({
            protocol_version: 4,
            operation_id: op.operation_id,
            acceptance: "accepted",
            accepted_revision: nextRev,
            targets,
            validation_issues: issues,
            delivery: "applied",
          });
        }
        if (op.action === "cover.set") {
          const payload = op.payload as { episode_id?: string; logical_name: string };
          const show = shows.get(showId)!;
          show.revision += 1;
          if (!payload.episode_id) {
            show.hasCover = true;
            return Response.json({
              protocol_version: 4,
              operation_id: op.operation_id,
              acceptance: "accepted",
              accepted_revision: show.revision,
              targets: [{ episode_id: null, sha256: show.sha256 }],
              validation_issues: [],
              delivery: "applied",
            });
          }
          const ep = episodes.get(`${showId}/${payload.episode_id}`)!;
          const raw = parseToml(ep.toml);
          raw.artwork = payload.logical_name;
          const updated = stringifyToml(raw);
          const canon = canonicalToml(episodeSchema.parse(parseToml(updated)));
          ep.toml = canon;
          ep.sha256 = createHash("sha256").update(canon).digest("hex");
          ep.revision = show.revision;
          ep.artwork = payload.logical_name;
          return Response.json({
            protocol_version: 4,
            operation_id: op.operation_id,
            acceptance: "accepted",
            accepted_revision: show.revision,
            targets: [{ episode_id: payload.episode_id, sha256: ep.sha256 }],
            validation_issues: [{ code: "required", path: `episodes.${payload.episode_id}.published_at`, message: "Required for publication", severity: "error" }],
            delivery: "applied",
          });
        }
        if (op.action === "audio.set") {
          const payload = op.payload as { episode_id: string };
          const show = shows.get(showId)!;
          show.revision += 1;
          const ep = episodes.get(`${showId}/${payload.episode_id}`)!;
          ep.hasAudio = true;
          ep.revision = show.revision;
          return Response.json({
            protocol_version: 4,
            operation_id: op.operation_id,
            acceptance: "accepted",
            accepted_revision: show.revision,
            targets: [{ episode_id: payload.episode_id, sha256: ep.sha256 }],
            validation_issues: [{ code: "required", path: `episodes.${payload.episode_id}.published_at`, message: "Required for publication", severity: "error" }],
            delivery: "applied",
          });
        }
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return { server, r2Objects, shows, episodes, requests };
}

test("show create and episode create absorb intermediate exit-code-2 steps and stay unpublished", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-create-")); dirs.push(root);
  const xdg = join(root, "xdg");
  const coverPath = join(root, "show-cover.png");
  const epCoverPath = join(root, "ep-cover.png");
  const audioPath = resolve(TEST_DIR, "fixture.mp3");
  await makeValidCover(coverPath, false);
  await makeValidCover(epCoverPath, false);

  const mock = await createMockServer();
  const prevXdg = process.env.XDG_CONFIG_HOME;
  const prevToken = process.env.CASTLOOP_ADMIN_TOKEN;
  const prevKey = process.env.CASTLOOP_CLI_R2_ACCESS_KEY_ID;
  const prevSec = process.env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY;
  process.env.XDG_CONFIG_HOME = xdg;
  delete process.env.CASTLOOP_ADMIN_TOKEN;
  delete process.env.CASTLOOP_CLI_R2_ACCESS_KEY_ID;
  delete process.env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY;

  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", mock.server.url.origin);
    await setConfigValue(root, "r2_endpoint", mock.server.url.origin);
    await setConfigValue(root, "account_id", "a".repeat(32));
    await setConfigValue(root, "management_bucket", "test-mgmt");
    await setConfigValue(root, "delivery_bucket", "test-deliv");
    await setConfigValue(root, "delivery_base", "https://delivery.example");
    await setConfigValue(root, "profile", "test-prof");
    await setSecret(join(xdg, "castloop"), "admin_token", "tok-123", "test-prof");
    await setSecret(join(xdg, "castloop"), "r2_access_key_id", "ak-123", "test-prof");
    await setSecret(join(xdg, "castloop"), "r2_secret_access_key", "sk-123", "test-prof");

    // 1. Fail-fast on invalid alpha cover BEFORE creating local dir or calling server
    const badCover = join(root, "alpha.png");
    await makeValidCover(badCover, true);
    await createShowWorkflow(root, {
      title: "Bad Show",
      description: "Desc",
      website: "https://podcast.example",
      language: "ja",
      category: ["Technology"],
      timezone: "Asia/Tokyo",
      cover: badCover,
      json: true,
    }, null);
    expect(process.exitCode).toBe(2);
    const badOut = JSON.parse(logs.pop()!);
    expect(badOut.issues[0].message).toContain("magick");
    expect(mock.requests).toEqual([]);
    expect((await readdir(root)).filter(n => n.startsWith("s-"))).toEqual([]);

    // 2. One-shot show create succeeds with exit 0, publish = false, and feed_url
    process.exitCode = 0;
    await createShowWorkflow(root, {
      title: "My Show",
      description: "Show description",
      website: "https://podcast.example",
      language: "ja",
      author: "Host",
      category: ["Technology"],
      timezone: "Asia/Tokyo",
      cover: coverPath,
      json: true,
    }, null);
    expect(process.exitCode).toBe(0);
    const showOut = JSON.parse(logs.pop()!);
    expect(showOut.command).toBe("show.create");
    expect(showOut.data.publish).toBe(false);
    expect(showOut.data.revision).toBe(2);
    expect(showOut.data.feed_url).toBe(`https://delivery.example/${showOut.data.show_id}/feed.xml`);
    const showId = showOut.data.show_id as string;
    const savedShow = showSchema.parse(parseToml(await readFile(join(root, showId, "show.toml"), "utf8")));
    expect(savedShow.artwork).toBe("cover.png");
    expect(savedShow.publish).toBe(false);

    // 3. One-shot episode create omitting <show> (single-Show workspace!) with audio + optional cover
    process.exitCode = 0;
    await createEpisodeWorkflow(root, undefined, {
      title: "Episode 1",
      description: "First episode",
      audio: audioPath,
      cover: epCoverPath,
      json: true,
    }, null);
    expect(process.exitCode).toBe(0);
    const epOut = JSON.parse(logs.pop()!);
    expect(epOut.command).toBe("episode.create");
    expect(epOut.data.show_id).toBe(showId);
    expect(epOut.data.publish).toBe(false);
    expect(epOut.data.revision).toBe(5);
    expect(epOut.data.artwork).toBe("ep-cover.png");
    expect(epOut.issues).toEqual([]);
    const epToml = episodeSchema.parse(parseToml(await readFile(join(root, showId, epOut.data.episode_id, "episode.toml"), "utf8")));
    expect(epToml.artwork).toBe("ep-cover.png");
    expect(epToml.publish).toBe(false);

    // 4. Interactive show create prompts for missing fields
    const answers = ["Interactive Show", "Interactive desc", "https://interactive.example", "en", "Alice", "Arts:Design", "UTC", "false", "episodic", coverPath];
    let idx = 0;
    const fakePrompt: PromptIO = {
      async ask() { return answers[idx++] ?? ""; },
      close() {},
    };
    process.exitCode = 0;
    await createShowWorkflow(root, {}, fakePrompt);
    expect(process.exitCode).toBe(0);
    expect(logs.join("\n")).toContain("Created show ");
    expect(logs.join("\n")).toContain("Feed URL (once published): https://delivery.example/");
  } finally {
    console.log = origLog;
    await mock.server.stop(true);
    if (prevXdg !== undefined) process.env.XDG_CONFIG_HOME = prevXdg; else delete process.env.XDG_CONFIG_HOME;
    if (prevToken !== undefined) process.env.CASTLOOP_ADMIN_TOKEN = prevToken;
    if (prevKey !== undefined) process.env.CASTLOOP_CLI_R2_ACCESS_KEY_ID = prevKey;
    if (prevSec !== undefined) process.env.CASTLOOP_CLI_R2_SECRET_ACCESS_KEY = prevSec;
  }
});
