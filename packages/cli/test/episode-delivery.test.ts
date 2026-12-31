import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MANAGEMENT_PROTOCOL, renderFeed, type AudioMime, type FeedInput } from "@podaerie/domain";
import type { CheckResult } from "../src/api";
import { setConfigValue } from "../src/config";
import {
  probeTargetedEpisodeDelivery,
  RANGE_PROBE_LIMIT_NOTE,
  resolveCheckTarget,
  type EpisodeDetailLike,
} from "../src/episode-delivery";
import { UsageError } from "../src/errors";
import { initWorkspace } from "../src/workspace";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(TEST_DIR, "../../../dist/podaerie.mjs");
const dirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "podaerie-episode-delivery-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

function runCli(cwd: string, envOverrides: Record<string, string | undefined>, ...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(cwd, "xdg") };
  delete env.PODAERIE_PROFILE;
  delete env.PODAERIE_ADMIN_TOKEN;
  delete env.PODAERIE_CLI_R2_ACCESS_KEY_ID;
  delete env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return spawnCapture(process.execPath, [CLI_ENTRY, ...args], { cwd, env });
}

async function addLocalShow(root: string, showId: string): Promise<void> {
  await mkdir(join(root, showId), { recursive: true });
  await writeFile(join(root, showId, "show.toml"), `schema_version = 1\nid = "${showId}"\n`);
}

describe("targeted check selector validation and Show resolution", () => {
  it("rejects invalid selector combinations and malformed IDs before any remote requests", async () => {
    const root = await makeTempDir();
    await initWorkspace(root);
    await addLocalShow(root, "s-01234567");
    let requests = 0;
    const server = await serveFetch(async () => {
      requests++;
      return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
    });
    try {
      await setConfigValue(root, "management_url", server.url.origin);
      const env = { PODAERIE_ADMIN_TOKEN: "test-token" };

      const invalidCases = [
        ["check", "--episode", "e-01234567"],
        ["check", "--episode", "e-01234567", "--show", "s-01234567"],
        ["check", "--delivery", "--episode", "bad"],
        ["check", "--delivery", "--episode", ""],
        ["check", "--delivery", "--episode", "s-01234567"],
        ["check", "--delivery", "--show", "bad", "--episode", "e-01234567"],
        ["check", "--local", "--episode", "e-01234567"],
        ["check", "--local", "--delivery", "--episode", "e-01234567"],
      ];

      await Promise.all(
        invalidCases.map(async args => {
          const [textRes, jsonRes] = await Promise.all([
            runCli(root, env, ...args),
            runCli(root, env, ...args, "--json"),
          ]);
          expect(textRes.code).toBe(2);
          expect(textRes.stderr.trim()).not.toBe("");

          expect(jsonRes.code).toBe(2);
          expect(jsonRes.stderr).toBe("");
          expect(JSON.parse(jsonRes.stdout)).toMatchObject({
            version: 1,
            checks: [],
            code: "invalid_selector",
            exit_code: 2,
          });
        }),
      );

      expect(requests).toBe(0);
    } finally {
      await server.stop(true);
    }
  }, 30000);

  it("requires an explicit --show when zero or multiple local Shows exist, and accepts single or explicit Show", async () => {
    const emptyRoot = await makeTempDir();
    await initWorkspace(emptyRoot);
    await expect(
      resolveCheckTarget(emptyRoot, { delivery: true, episode: "e-01234567" }),
    ).rejects.toThrow(UsageError);
    await expect(
      resolveCheckTarget(emptyRoot, { delivery: true, show: "s-01234567", episode: "e-01234567" }),
    ).resolves.toEqual({ showId: "s-01234567", episodeId: "e-01234567" });

    // Single Show on disk resolves automatically
    const singleRoot = await makeTempDir();
    await initWorkspace(singleRoot);
    await addLocalShow(singleRoot, "s-11111111");
    await expect(
      resolveCheckTarget(singleRoot, { delivery: true, episode: "e-01234567" }),
    ).resolves.toEqual({ showId: "s-11111111", episodeId: "e-01234567" });

    // Single Show via state.json resolves automatically
    const stateRoot = await makeTempDir();
    await initWorkspace(stateRoot);
    await writeFile(
      join(stateRoot, ".podaerie", "state.json"),
      JSON.stringify({ version: 1, shows: { "s-22222222": { files: { "show.toml": { deleted: false } } } } }),
    );
    await expect(
      resolveCheckTarget(stateRoot, { delivery: true, episode: "e-01234567" }),
    ).resolves.toEqual({ showId: "s-22222222", episodeId: "e-01234567" });

    // Multiple Shows fail without --show, succeed with explicit --show, without remote calls
    const multiRoot = await makeTempDir();
    await initWorkspace(multiRoot);
    await addLocalShow(multiRoot, "s-11111111");
    await addLocalShow(multiRoot, "s-22222222");
    let requests = 0;
    const server = await serveFetch(async () => {
      requests++;
      return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
    });
    try {
      await setConfigValue(multiRoot, "management_url", server.url.origin);
      const res = await runCli(multiRoot, { PODAERIE_ADMIN_TOKEN: "test-token" }, "check", "--delivery", "--episode", "e-01234567", "--json");
      expect(res.code).toBe(2);
      expect(res.stderr).toBe("");
      expect(JSON.parse(res.stdout)).toMatchObject({
        version: 1,
        checks: [],
        code: "invalid_selector",
        error: expect.stringContaining("--show <show>"),
        exit_code: 2,
      });
      expect(requests).toBe(0);
    } finally {
      await server.stop(true);
    }

    await expect(
      resolveCheckTarget(multiRoot, { delivery: true, show: "s-22222222", episode: "e-01234567" }),
    ).resolves.toEqual({ showId: "s-22222222", episodeId: "e-01234567" });
  });
});

function sampleFeedXml(baseUrl: string, showId: string, episodes: FeedInput["episodes"]): string {
  return renderFeed({
    show: {
      schema_version: 1,
      id: showId,
      title: "Test Show",
      description: "Show description",
      website: "https://example.com",
      language: "en",
      explicit: false,
      categories: [{ name: "Technology" }],
    },
    baseUrl: baseUrl.replace(/^http:/, "https:"),
    artworkUrl: `https://example.com/${showId}/covers/cover.png`,
    builtAt: 1_700_000_000_000,
    episodes,
  }).replaceAll(baseUrl.replace(/^http:/, "https:"), baseUrl);
}

function makeCheckResult(showId: string, deliveryBase: string, deliveryPaths: string[]): CheckResult {
  return {
    protocol_version: MANAGEMENT_PROTOCOL,
    show_id: showId,
    revision: 4,
    issues: [],
    outcomes: [],
    cleanup_claims: [],
    delivery_base: deliveryBase,
    delivery_paths: deliveryPaths,
  };
}

function makeEpisodeDetail(showId: string, episodeId: string, guid: string, status: EpisodeDetailLike["status"] = "published"): EpisodeDetailLike {
  return { show_id: showId, episode_id: episodeId, guid, status };
}

describe("bounded RSS and targeted audio probes", () => {
  it("probes only the non-first selected Episode across mp3, m4a and aac including imported GUIDs and custom HTTPS origins", async () => {
    const showId = "s-01234567";
    const firstEp = "e-11111111";
    const targetEp = "e-22222222";
    const importedGuid = "https://old-host.example/episodes/42?ref=a&b=1";
    const customOrigin = "https://podcasts.example.com";

    for (const [mime, ext] of [
      ["audio/mpeg", "mp3"],
      ["audio/mp4", "m4a"],
      ["audio/aac", "aac"],
    ] as const satisfies readonly (readonly [AudioMime, string])[]) {
      const feedPath = `/${showId}/feed.xml`;
      const firstAudioPath = `/${showId}/${firstEp}/audio.mp3`;
      const targetAudioPath = `/${showId}/${targetEp}/audio.${ext}`;
      const xml = sampleFeedXml(customOrigin, showId, [
        {
          metadata: { schema_version: 1, id: firstEp, show_id: showId, title: "First", description: "First desc" },
          guid: "urn:uuid:first-ep",
          publishedAt: 2000,
          audioBytes: 1000,
          durationMs: 10000,
          audioMime: "audio/mpeg",
        },
        {
          metadata: { schema_version: 1, id: targetEp, show_id: showId, title: "Imported target", description: "Second desc" },
          guid: importedGuid,
          isPermaLink: true,
          publishedAt: 1000,
          audioBytes: 4096,
          durationMs: 15000,
          audioMime: mime,
        },
      ]);

      const requests: { url: string; method: string; headers: Headers; redirect?: RequestRedirect }[] = [];
      let bodyCancelled = false;

      const outcome = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "SECRET_TOKEN_DO_NOT_FORWARD",
        checkResult: makeCheckResult(showId, customOrigin, [feedPath, firstAudioPath, targetAudioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, importedGuid),
        transport: async (url, init) => {
          requests.push({
            url: url.href,
            method: init.method ?? "GET",
            headers: new Headers(init.headers),
            redirect: init.redirect,
          });
          if (url.pathname === feedPath) {
            return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
          }
          if (url.pathname === targetAudioPath && init.method === "HEAD") {
            return new Response(null, { status: 200, headers: { "content-type": mime, "content-length": "4096" } });
          }
          if (url.pathname === targetAudioPath && init.method === "GET") {
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.enqueue(new Uint8Array([0xff]));
              },
              cancel() {
                bodyCancelled = true;
              },
            });
            return new Response(stream, { status: 206, headers: { "content-range": "bytes 0-0/4096" } });
          }
          throw new Error(`Unexpected request to ${url.href}`);
        },
      });

      expect(outcome.report.ok).toBe(true);
      expect(outcome.report.show_id).toBe(showId);
      expect(outcome.report.episode_id).toBe(targetEp);
      expect(outcome.report.guid).toBe(importedGuid);
      expect(outcome.report.expected_feed_url).toBe(`${customOrigin}${feedPath}`);
      expect(outcome.report.expected_audio_url).toBe(`${customOrigin}${targetAudioPath}`);
      expect(outcome.report.stages.episode.status).toBe("pass");
      expect(outcome.report.stages.feed.status).toBe("pass");
      expect(outcome.report.stages.enclosure.status).toBe("pass");
      expect(outcome.report.stages.audio_head.status).toBe("pass");
      expect(outcome.report.stages.audio_range).toMatchObject({
        status: "pass",
        http_status: 206,
        content_range: "bytes 0-0/4096",
        total_bytes: 4096,
      });
      expect(outcome.report.issues).toEqual([]);
      expect(outcome.report.notes).toContain(RANGE_PROBE_LIMIT_NOTE);
      expect(bodyCancelled).toBe(true);

      // Must have requested ONLY feed, target HEAD, and target GET range — never firstEp audio
      expect(requests.map(r => `${r.method} ${r.url}`)).toEqual([
        `GET ${customOrigin}${feedPath}`,
        `HEAD ${customOrigin}${targetAudioPath}`,
        `GET ${customOrigin}${targetAudioPath}`,
      ]);
      for (const req of requests) {
        expect(req.redirect).toBe("manual");
        expect(req.headers.get("authorization")).toBeNull();
        expect(req.headers.get("podaerie-protocol")).toBeNull();
      }
      expect(requests[2]!.headers.get("range")).toBe("bytes=0-0");
    }
  });

  it("stops without requesting unverified audio when paths are missing, feed fails, GUID is absent, or enclosure differs", async () => {
    const showId = "s-01234567";
    const targetEp = "e-22222222";
    const otherEp = "e-11111111";
    const guid = "urn:uuid:target-guid";
    const origin = "https://podcasts.example.com";
    const feedPath = `/${showId}/feed.xml`;
    const audioPath = `/${showId}/${targetEp}/audio.mp3`;
    const untrustedUrl = "https://evil.example/steal-me.mp3";

    // 1. No feed path advertised
    {
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, []),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid, "draft"),
        transport: async url => { calls.push(url.href); return new Response(); },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("feed_not_advertised");
      expect(res.report.stages.feed.status).toBe("fail");
      expect(res.report.stages.audio_head.status).toBe("skip");
      expect(calls).toEqual([]);
    }

    // 2. Feed advertised, but no target Episode audio path advertised
    {
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, `/${showId}/${otherEp}/audio.mp3`]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid, "scheduled"),
        transport: async url => { calls.push(url.href); return new Response(); },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("audio_path_not_advertised");
      expect(res.report.stages.episode.status).toBe("pass");
      expect(res.report.stages.feed.status).toBe("skip");
      expect(res.report.stages.enclosure.status).toBe("fail");
      expect(calls).toEqual([]);
    }

    // 3. Feed returns redirect (Location must not be followed or leaked)
    {
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async url => {
          calls.push(url.href);
          return new Response(null, { status: 301, headers: { location: "https://secret-redirect.example/token=abc" } });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("feed_redirect");
      expect(res.report.stages.feed.http_status).toBe(301);
      expect(JSON.stringify(res.report)).not.toContain("secret-redirect.example");
      expect(calls).toEqual([`${origin}${feedPath}`]);
    }

    // 4. Feed exceeds max size limit (bounded read)
    {
      const calls: string[] = [];
      let cancelled = false;
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        maxRssBytes: 64,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async url => {
          calls.push(url.href);
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new Uint8Array(100));
            },
            cancel() {
              cancelled = true;
            },
          });
          return new Response(stream, { status: 200 });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("feed_too_large");
      expect(cancelled).toBe(true);
      expect(calls).toEqual([`${origin}${feedPath}`]);
    }

    // 5. Feed times out
    {
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        timeoutMs: 30,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("feed_timeout");
      expect(res.report.stages.enclosure.status).toBe("skip");
    }

    // 6. Feed returns invalid XML / DOCTYPE (raw XML not leaked)
    {
      const rawXml = "<!DOCTYPE rss><rss><channel><title>RAW_XML_SENTINEL</title></channel></rss>";
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async url => {
          calls.push(url.href);
          return new Response(rawXml, { status: 200 });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("feed_invalid");
      expect(JSON.stringify(res.report)).not.toContain("RAW_XML_SENTINEL");
      expect(calls).toEqual([`${origin}${feedPath}`]);
    }

    // 7. Target GUID missing from valid RSS
    {
      const xml = sampleFeedXml(origin, showId, [
        {
          metadata: { schema_version: 1, id: otherEp, show_id: showId, title: "Other", description: "Other" },
          guid: "urn:uuid:other",
          publishedAt: 1000,
          audioBytes: 500,
          durationMs: 5000,
        },
      ]);
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async url => {
          calls.push(url.href);
          return new Response(xml, { status: 200 });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.stages.feed.status).toBe("pass");
      expect(res.report.stages.enclosure.status).toBe("fail");
      expect(res.report.issues[0]?.code).toBe("episode_not_in_feed");
      expect(res.report.stages.audio_head.status).toBe("skip");
      expect(res.report.stages.audio_range.status).toBe("skip");
      expect(calls).toEqual([`${origin}${feedPath}`]);
    }

    // 8. Target GUID has a different enclosure URL (never probe untrusted URL, never leak it)
    {
      const xml = `<rss version="2.0"><channel><title>Show</title><item><guid>${guid}</guid><enclosure url="${untrustedUrl}" length="500" type="audio/mpeg"/></item></channel></rss>`;
      const calls: string[] = [];
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async url => {
          calls.push(url.href);
          return new Response(xml, { status: 200 });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.stages.feed.status).toBe("pass");
      expect(res.report.stages.enclosure.status).toBe("fail");
      expect(res.report.issues[0]?.code).toBe("enclosure_mismatch");
      expect(JSON.stringify(res.report)).not.toContain("evil.example");
      expect(calls).toEqual([`${origin}${feedPath}`]);
    }
  });

  it("preserves feed and enclosure success when audio HEAD or range fails, rejects redirects and invalid Content-Range", async () => {
    const showId = "s-01234567";
    const targetEp = "e-22222222";
    const guid = "urn:uuid:target-guid";
    const origin = "https://podcasts.example.com";
    const feedPath = `/${showId}/feed.xml`;
    const audioPath = `/${showId}/${targetEp}/audio.mp3`;
    const xml = sampleFeedXml(origin, showId, [
      {
        metadata: { schema_version: 1, id: targetEp, show_id: showId, title: "Target", description: "Desc" },
        guid,
        publishedAt: 1000,
        audioBytes: 500,
        durationMs: 5000,
      },
    ]);

    // 1. Audio HEAD returns 404
    {
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (url, init) => {
          if (url.pathname === feedPath) return new Response(xml, { status: 200 });
          if (init.method === "HEAD") return new Response(null, { status: 404 });
          throw new Error("Range should not run after HEAD failure");
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.stages.feed.status).toBe("pass");
      expect(res.report.stages.enclosure.status).toBe("pass");
      expect(res.report.stages.audio_head).toMatchObject({ status: "fail", http_status: 404 });
      expect(res.report.stages.audio_range.status).toBe("skip");
      expect(res.report.issues[0]?.code).toBe("audio_head_failed");
    }

    // 2. Audio HEAD returns 302 redirect
    {
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (url, init) => {
          if (url.pathname === feedPath) return new Response(xml, { status: 200 });
          if (init.method === "HEAD") return new Response(null, { status: 302, headers: { location: "https://other.example/audio.mp3" } });
          throw new Error("Range should not run after HEAD redirect");
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("audio_head_redirect");
      expect(JSON.stringify(res.report)).not.toContain("other.example");
    }

    // 3. Audio range returns HTTP 200 instead of 206 (cancels body promptly)
    {
      let rangeBodyCancelled = false;
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (url, init) => {
          if (url.pathname === feedPath) return new Response(xml, { status: 200 });
          if (init.method === "HEAD") return new Response(null, { status: 200 });
          const stream = new ReadableStream<Uint8Array>({
            cancel() {
              rangeBodyCancelled = true;
            },
          });
          return new Response(stream, { status: 200 });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(rangeBodyCancelled).toBe(true);
      expect(res.report.stages.feed.status).toBe("pass");
      expect(res.report.stages.enclosure.status).toBe("pass");
      expect(res.report.stages.audio_head.status).toBe("pass");
      expect(res.report.stages.audio_range).toMatchObject({ status: "fail", http_status: 200 });
      expect(res.report.issues[0]?.code).toBe("audio_range_failed");
    }

    // 4. Audio range returns HTTP 206 with invalid, zero-length, wildcard or mismatched Content-Range (never echoes raw header)
    for (const badRange of ["", "bytes 0-0/0", "bytes 0-0/*", "bytes 0-1/500", "bytes 1-1/500", "SECRET_HEADER_LEAK"]) {
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (url, init) => {
          if (url.pathname === feedPath) return new Response(xml, { status: 200 });
          if (init.method === "HEAD") return new Response(null, { status: 200 });
          return new Response("x", { status: 206, headers: badRange ? { "content-range": badRange } : {} });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.stages.feed.status).toBe("pass");
      expect(res.report.stages.audio_head.status).toBe("pass");
      expect(res.report.stages.audio_range.status).toBe("fail");
      expect(res.report.issues[0]?.code).toBe("audio_range_invalid");
      expect(JSON.stringify(res.report)).not.toContain("SECRET_HEADER_LEAK");
    }

    // 5. Audio range returns 301 redirect
    {
      const res = await probeTargetedEpisodeDelivery({
        managementUrl: "https://mgmt.example.com",
        adminToken: "tok",
        checkResult: makeCheckResult(showId, origin, [feedPath, audioPath]),
        episodeId: targetEp,
        fetchEpisodeDetail: async () => makeEpisodeDetail(showId, targetEp, guid),
        transport: async (url, init) => {
          if (url.pathname === feedPath) return new Response(xml, { status: 200 });
          if (init.method === "HEAD") return new Response(null, { status: 200 });
          return new Response(null, { status: 301, headers: { location: "https://redir.example/file.mp3" } });
        },
      });
      expect(res.report.ok).toBe(false);
      expect(res.report.issues[0]?.code).toBe("audio_range_redirect");
      expect(JSON.stringify(res.report)).not.toContain("redir.example");
    }
  });
});

describe("CLI rendering, failure preservation, exit codes, and unchanged untargeted checks", () => {
  function makeEpisodeInfoPayload(showId: string, episodeId: string, guid: string, audioUrl: string, feedUrl: string, mime: AudioMime = "audio/mp4") {
    return {
      protocol_version: MANAGEMENT_PROTOCOL,
      show_id: showId,
      revision: 4,
      publish: true,
      restore_hold: false,
      withdrawal: null,
      episode_id: episodeId,
      title: "Target Episode",
      episode_number: 2,
      status: "published",
      published_at_ms: 1_700_000_000_000,
      sha256: "a".repeat(64),
      toml: `schema_version = 1\nid = "${episodeId}"\nshow_id = "${showId}"\n`,
      guid,
      audio: { mime, size: 5138, duration_ms: 12000 },
      author: { value: "Host", source: "show" },
      artwork: { value: "cover.png", source: "show" },
      audio_url: audioUrl,
      feed_url: feedUrl,
      issues: [],
    };
  }

  it("renders text and JSON stage results for a single-Show workspace omitting --show and preserves credential isolation", async () => {
    const root = await makeTempDir();
    await initWorkspace(root);
    const showId = "s-01234567";
    const firstEp = "e-11111111";
    const targetEp = "e-22222222";
    const importedGuid = "imported-episode-002";
    const sentinel = "SENTINEL_TARGETED_TOKEN_999";
    await addLocalShow(root, showId);

    const publicCalls: { path: string; method: string; auth: string | null; protocol: string | null; range: string | null }[] = [];
    let origin = "";
    const server = await serveFetch(async request => {
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") {
        expect(request.headers.get("authorization")).toBe(`Bearer ${sentinel}`);
        return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      }
      if (url.pathname === `/v1/shows/${showId}/check`) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${sentinel}`);
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showId,
          revision: 4,
          delivery_base: origin,
          delivery_paths: [
            `/${showId}/feed.xml`,
            `/${showId}/${firstEp}/audio.mp3`,
            `/${showId}/${targetEp}/audio.m4a`,
          ],
          outcomes: [],
          cleanup_claims: [],
          issues: [],
          probes: 0,
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showId}/episodes/${targetEp}`) {
        expect(request.headers.get("authorization")).toBe(`Bearer ${sentinel}`);
        return Response.json(
          makeEpisodeInfoPayload(
            showId,
            targetEp,
            importedGuid,
            `${origin}/${showId}/${targetEp}/audio.m4a`,
            `${origin}/${showId}/feed.xml`,
            "audio/mp4",
          ),
        );
      }

      publicCalls.push({
        path: url.pathname,
        method: request.method,
        auth: request.headers.get("authorization"),
        protocol: request.headers.get("podaerie-protocol"),
        range: request.headers.get("range"),
      });

      if (url.pathname === `/${showId}/feed.xml`) {
        const xml = sampleFeedXml(origin, showId, [
          {
            metadata: { schema_version: 1, id: firstEp, show_id: showId, title: "First", description: "First" },
            guid: "urn:uuid:first",
            publishedAt: 2000,
            audioBytes: 1000,
            durationMs: 5000,
            audioMime: "audio/mpeg",
          },
          {
            metadata: { schema_version: 1, id: targetEp, show_id: showId, title: "Target", description: "Second" },
            guid: importedGuid,
            publishedAt: 1000,
            audioBytes: 5138,
            durationMs: 12000,
            audioMime: "audio/mp4",
          },
        ]);
        return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (url.pathname === `/${showId}/${targetEp}/audio.m4a`) {
        if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": "5138" } });
        return new Response("x", { status: 206, headers: { "content-range": "bytes 0-0/5138" } });
      }
      return new Response(null, { status: 404 });
    });
    origin = server.url.origin;

    try {
      await setConfigValue(root, "management_url", origin);
      const env = { PODAERIE_ADMIN_TOKEN: sentinel };

      const jsonRes = await runCli(root, env, "check", "--delivery", "--episode", targetEp, "--json");
      expect(jsonRes.code).toBe(0);
      expect(jsonRes.stderr).toBe("");
      expect(jsonRes.stdout).not.toContain(sentinel);
      const parsed = JSON.parse(jsonRes.stdout);
      expect(parsed).toMatchObject({
        version: 1,
        exit_code: 0,
        checks: [
          {
            show_id: showId,
            feed_url: `${origin}/${showId}/feed.xml`,
            episode_delivery: {
              show_id: showId,
              episode_id: targetEp,
              guid: importedGuid,
              episode_status: "published",
              expected_feed_url: `${origin}/${showId}/feed.xml`,
              expected_audio_url: `${origin}/${showId}/${targetEp}/audio.m4a`,
              ok: true,
              stages: {
                episode: { status: "pass" },
                feed: { status: "pass", http_status: 200 },
                enclosure: { status: "pass" },
                audio_head: { status: "pass", http_status: 200 },
                audio_range: { status: "pass", http_status: 206, content_range: "bytes 0-0/5138", total_bytes: 5138 },
              },
              issues: [],
              next_action: null,
              notes: [RANGE_PROBE_LIMIT_NOTE],
            },
          },
        ],
      });

      const textRes = await runCli(root, env, "check", "--delivery", "--episode", targetEp);
      expect(textRes.code).toBe(0);
      expect(textRes.stderr).toBe("");
      expect(textRes.stdout).not.toContain(sentinel);
      expect(textRes.stdout).toContain(`Episode delivery target: ${showId} / ${targetEp}`);
      expect(textRes.stdout).toContain(`GUID: ${importedGuid}`);
      expect(textRes.stdout).toContain("[PASS] episode:");
      expect(textRes.stdout).toContain("[PASS] feed:");
      expect(textRes.stdout).toContain("[PASS] enclosure:");
      expect(textRes.stdout).toContain("[PASS] audio_head:");
      expect(textRes.stdout).toContain("[PASS] audio_range:");
      expect(textRes.stdout).toContain("bytes 0-0/5138");
      expect(textRes.stdout).toContain(RANGE_PROBE_LIMIT_NOTE);

      // Verify ONLY feed + targetEp audio were probed across both runs, never firstEp, never with credentials
      expect(publicCalls.every(c => c.auth === null && c.protocol === null)).toBe(true);
      expect(publicCalls.some(c => c.path.includes(firstEp))).toBe(false);
      expect(publicCalls.filter(c => c.path === `/${showId}/${targetEp}/audio.m4a` && c.method === "GET").every(c => c.range === "bytes=0-0")).toBe(true);

      // Verify untargeted check without --episode preserves exact existing behavior and JSON shape (no episode_delivery)
      publicCalls.length = 0;
      const untargetedJson = await runCli(root, env, "check", "--show", showId, "--delivery", "--json");
      expect(untargetedJson.code).toBe(1); // firstEp audio returns 404 because only targetEp audio is served
      const parsedUntargeted = JSON.parse(untargetedJson.stdout);
      expect(parsedUntargeted.checks[0].episode_delivery).toBeUndefined();
      expect(publicCalls.some(c => c.path === `/${showId}/${firstEp}/audio.mp3` && c.method === "HEAD")).toBe(true);
    } finally {
      await server.stop(true);
    }
  }, 30000);

  it("preserves stage results and existing check exit semantics across audio failures, missing Episode, validation errors, and outcome failures", async () => {
    const root = await makeTempDir();
    await initWorkspace(root);
    const showId = "s-01234567";
    const targetEp = "e-22222222";
    const guid = "urn:uuid:preserve-test";
    let origin = "";
    let scenario: "range_fail" | "episode_404" | "validation_and_range_fail" | "outcome_fail_and_delivery_ok" = "range_fail";

    const server = await serveFetch(async request => {
      const url = new URL(request.url);
      if (url.pathname === "/v1/capabilities") return Response.json({ protocol_version: MANAGEMENT_PROTOCOL });
      if (url.pathname === `/v1/shows/${showId}/check`) {
        return Response.json({
          protocol_version: MANAGEMENT_PROTOCOL,
          show_id: showId,
          revision: 4,
          delivery_base: origin,
          delivery_paths: [`/${showId}/feed.xml`, `/${showId}/${targetEp}/audio.mp3`],
          outcomes:
            scenario === "outcome_fail_and_delivery_ok"
              ? [{ target: "feed", state: "failed", error: { code: "purge_failed", message: "Purge rate limited" } }]
              : [],
          cleanup_claims: [],
          issues:
            scenario === "validation_and_range_fail"
              ? [{ code: "required", path: "show.title", message: "Required for publication", severity: "error" }]
              : [],
          probes: 0,
          incomplete: false,
          next_cursor: null,
        });
      }
      if (url.pathname === `/v1/shows/${showId}/episodes/${targetEp}`) {
        if (scenario === "episode_404") {
          return Response.json({ protocol_version: MANAGEMENT_PROTOCOL, issues: [{ code: "not_found", message: "Episode not found" }] }, { status: 404 });
        }
        return Response.json(
          makeEpisodeInfoPayload(
            showId,
            targetEp,
            guid,
            `${origin}/${showId}/${targetEp}/audio.mp3`,
            `${origin}/${showId}/feed.xml`,
            "audio/mpeg",
          ),
        );
      }
      if (url.pathname === `/${showId}/feed.xml`) {
        const xml = sampleFeedXml(origin, showId, [
          {
            metadata: { schema_version: 1, id: targetEp, show_id: showId, title: "Target", description: "Desc" },
            guid,
            publishedAt: 1000,
            audioBytes: 500,
            durationMs: 5000,
            audioMime: "audio/mpeg",
          },
        ]);
        return new Response(xml, { status: 200 });
      }
      if (url.pathname === `/${showId}/${targetEp}/audio.mp3`) {
        if (request.method === "HEAD") return new Response(null, { status: 200 });
        if (scenario === "outcome_fail_and_delivery_ok") {
          return new Response("x", { status: 206, headers: { "content-range": "bytes 0-0/500" } });
        }
        return new Response("full-body", { status: 200 });
      }
      return new Response(null, { status: 404 });
    });
    origin = server.url.origin;

    try {
      await setConfigValue(root, "management_url", origin);
      const env = { PODAERIE_ADMIN_TOKEN: "test-token" };

      // 1. Audio range fails -> preserves feed/enclosure/audio_head pass in both JSON and text, exit 1
      scenario = "range_fail";
      const rangeJson = await runCli(root, env, "check", "--show", showId, "--delivery", "--episode", targetEp, "--json");
      expect(rangeJson.code).toBe(1);
      expect(rangeJson.stderr).toBe("");
      expect(JSON.parse(rangeJson.stdout)).toMatchObject({
        version: 1,
        exit_code: 1,
        checks: [
          {
            show_id: showId,
            result: { revision: 4 },
            episode_delivery: {
              ok: false,
              stages: {
                episode: { status: "pass" },
                feed: { status: "pass", http_status: 200 },
                enclosure: { status: "pass" },
                audio_head: { status: "pass", http_status: 200 },
                audio_range: { status: "fail", http_status: 200 },
              },
              issues: [{ code: "audio_range_failed", stage: "audio_range" }],
            },
          },
        ],
      });

      const rangeText = await runCli(root, env, "check", "--show", showId, "--delivery", "--episode", targetEp);
      expect(rangeText.code).toBe(1);
      expect(rangeText.stdout).toContain("[PASS] feed:");
      expect(rangeText.stdout).toContain("[PASS] enclosure:");
      expect(rangeText.stdout).toContain("[PASS] audio_head:");
      expect(rangeText.stdout).toContain("[FAIL] audio_range:");
      expect(rangeText.stderr).toContain("audio_range_failed (audio_range):");
      expect(rangeText.stderr).toContain("Next:");

      // 2. Episode not found (404) -> preserves check result, fails episode stage, exit 1
      scenario = "episode_404";
      const notFoundJson = await runCli(root, env, "check", "--show", showId, "--delivery", "--episode", targetEp, "--json");
      expect(notFoundJson.code).toBe(1);
      expect(notFoundJson.stderr).toBe("");
      expect(JSON.parse(notFoundJson.stdout)).toMatchObject({
        version: 1,
        exit_code: 1,
        checks: [
          {
            show_id: showId,
            result: { revision: 4 },
            episode_delivery: {
              ok: false,
              guid: null,
              stages: {
                episode: { status: "fail" },
                feed: { status: "skip" },
                enclosure: { status: "skip" },
                audio_head: { status: "skip" },
                audio_range: { status: "skip" },
              },
              issues: [{ code: "episode_not_found", stage: "episode" }],
            },
          },
        ],
      });

      // 3. Validation error (exit 2) + delivery range failure (exit 1) -> exit 2 preserved AND stage results preserved
      scenario = "validation_and_range_fail";
      const valJson = await runCli(root, env, "check", "--show", showId, "--delivery", "--episode", targetEp, "--json");
      expect(valJson.code).toBe(2);
      expect(valJson.stderr).toBe("");
      expect(JSON.parse(valJson.stdout)).toMatchObject({
        version: 1,
        exit_code: 2,
        checks: [
          {
            show_id: showId,
            result: { issues: [{ code: "required", path: "show.title" }] },
            episode_delivery: {
              ok: false,
              issues: [{ code: "audio_range_failed" }],
            },
          },
        ],
      });

      // 4. Failed check outcome (exit 1) + passing targeted delivery -> exit 1 preserved AND delivery pass preserved
      scenario = "outcome_fail_and_delivery_ok";
      const outJson = await runCli(root, env, "check", "--show", showId, "--delivery", "--episode", targetEp, "--json");
      expect(outJson.code).toBe(1);
      expect(outJson.stderr).toBe("");
      expect(JSON.parse(outJson.stdout)).toMatchObject({
        version: 1,
        exit_code: 1,
        checks: [
          {
            show_id: showId,
            result: { outcomes: [{ target: "feed", state: "failed" }] },
            episode_delivery: {
              ok: true,
              issues: [],
            },
          },
        ],
      });
    } finally {
      await server.stop(true);
    }
  }, 30000);
});
