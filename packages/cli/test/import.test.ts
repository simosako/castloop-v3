import { expect, test } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { readConfig, setConfigValue } from "../src/config";
import { Downloads, limits, publicResponse } from "../src/download";
import { linkWorkspaceConfig, prepareImport } from "../src/import";
import { compareFeeds, runImportVerify, selectSampleIndices } from "../src/import-verify";
import { planMetadataPush } from "../src/metadata";
import { initWorkspace, newShow } from "../src/workspace";
import { readVerificationFeed } from "@podaerie/domain";
import { serveFetch, spawnCapture } from "./helpers";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const cliBundle = resolve(TEST_DIR, "../../../dist/podaerie.mjs");

const source = "https://example.org/rss";
const zone = { timezone: "Asia/Tokyo" };
const xml = `<rss><channel><title>Demo</title><description>About</description><link>https://example.org/</link>
<itunes:category text="Technology"/><itunes:explicit>false</itunes:explicit><language>ja</language>
<itunes:image href="https://example.org/pic"/>
<item><title>First</title><description>Text</description><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
<enclosure url="https://example.org/audio1"/></item>
<item><title>Second</title><guid>0003</guid><description>Text</description><pubDate>Wed, 25 Mar 2020 22:00:00 GMT</pubDate>
<enclosure url="https://example.org/audio2"/></item></channel></rss>`;
const cover = PNG.sync.write(new PNG({ width: 1400, height: 1400 }), { colorType: 2 });
const temp = () => mkdtemp(join(tmpdir(), "podaerie-import-"));

test("offline retry reuses the snapshot, verified media and generated identities and keeps local edits", async () => {
  const root = await temp();
  const calls: string[] = [];
  let interrupted = true;
  const request = async (url: string) => {
    calls.push(url);
    if (url === source) return new Response(xml);
    if (url.endsWith("pic")) return new Response(new Uint8Array(cover));
    if (url.endsWith("audio2") && interrupted) throw Error("interrupted");
    return new Response(await readFile(join(TEST_DIR, url.endsWith("audio1") ? "fixture.mp3" : "fixture.m4a")));
  };
  try {
    await expect(prepareImport(root, source, { timezone: "bad" }, request)).rejects.toThrow("IANA");
    expect(calls).toEqual([]);
    const first = await prepareImport(root, source, zone, request);
    expect(first.exit_code).toBe(1);
    const [one, two] = first.plan.items;
    expect(one.guid).toMatch(/^urn:uuid:/);
    expect(one.is_permalink).toBe(false);
    expect(two.guid).toBe("0003");
    expect(two.is_permalink).toBe(true);
    expect(await readdir(join(root, first.plan.show_id, two.episode_id))).toEqual(["episode.toml"]);
    const path = join(root, one.toml);
    const edit = (await readFile(path, "utf8")).replace("First","Edited");
    expect(edit).toContain("2020-03-25T07:00:00+09:00");
    await writeFile(path, edit);
    calls.length = 0;
    interrupted = false;
    await expect(prepareImport(root, source, { timezone: "UTC" }, request)).rejects.toThrow("Different");
    await expect(prepareImport(root, source + "2", zone, request)).rejects.toThrow("Different");
    const retry = await prepareImport(root, source, zone, request);
    expect(retry.issues.filter(i => i.severity === "error")).toEqual([]);
    expect(retry.exit_code).toBe(0);
    expect(await readdir(root)).not.toContain("AGENTS.md");
    expect(await readdir(root)).not.toContain(".gitignore");
    expect(calls).toEqual(["https://example.org/audio2"]);
    expect(retry.plan.items[0]).toEqual(one);
    expect(retry.plan.items[1].audio!.path).toMatch(/\/audio\.m4a$/);
    expect(await readFile(path,"utf8")).toBe(edit);
    await initWorkspace(root);
    const check = () => prepareImport(root, undefined, {}, async () => { throw Error("unexpected network"); });
    expect((await check()).exit_code).toBe(0);
    await writeFile(path, edit.replace("2020-", "2099-"));
    const invalid = await check();
    expect(invalid.issues.some(i => i.message.includes("Future"))).toBe(true);
    expect(invalid.issues.some(i => i.message.includes("original publication"))).toBe(true);
    await writeFile(path, edit.replace(one.episode_id, two.episode_id));
    expect((await check()).issues.some(i => i.message.includes("identity"))).toBe(true);
    await writeFile(path, edit);
    const media = join(root, one.audio!.path);
    await writeFile(media, Buffer.concat([await readFile(media), Buffer.alloc(10)]));
    expect((await check()).issues.some(i => i.message.includes("differs"))).toBe(true);
    await writeFile(join(root, ".podaerie/import/source.xml"), xml + " ");
    await expect(check()).rejects.toThrow("Saved RSS changed");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("public downloads pin DNS and check every redirect including IP literals", async () => {
  const resolver = async () => ["8.8.8.8"];
  for (const address of ["127.1", "169.254.169.254", "[::1]", "[::ffff:127.0.0.1]", "192.168.1.2", "10.0.0.1", "user:password@example.org"]) {
    let calls = 0;
    await expect(publicResponse(source, async (_, ip) => {
      calls++;
      expect(ip).toBe("8.8.8.8");
      return Response.redirect("https://" + address + "/");
    }, resolver)).rejects.toThrow();
    expect(calls).toBe(1);
  }
  let calls = 0;
  await expect(publicResponse(source, async () => { calls++; return Response.redirect(source); }, resolver)).rejects.toThrow("five");
  expect(calls).toBe(6);
  await expect(publicResponse(source, async () => new Response("bad"), async () => ["8.8.8.8", "172.16.1.1"])).rejects.toThrow("nonpublic");
});

test("decoded stream and retained bytes determine limits, with or without a correct length", async () => {
  const root = await temp();
  try {
    for (const headers of [new Headers(), new Headers({ "content-length": "1" })]) {
      const downloads = new Downloads(10, async () => new Response(new ReadableStream({
        start(c) { c.enqueue(Buffer.from("abc")); c.enqueue(Buffer.from("def")); c.close(); },
      }), { headers }));
      const path = join(root,"part");
      await expect(downloads.receive(source, path, 5)).rejects.toThrow("5 bytes");
      expect(downloads.used).toBe(0);
      downloads.retain(5);
      await expect(downloads.receive(source, path, 6)).rejects.toThrow("--max-download-bytes");
      expect(downloads.used).toBe(5);
      expect(await readdir(root)).toEqual([]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a raised download budget is only needed when downloading, including retries", async () => {
  const root = await temp();
  const original = limits.total;
  const audio = await readFile(join(TEST_DIR, "fixture.mp3"));
  const total = Buffer.byteLength(xml) + cover.length + 2 * audio.length;
  const request = async (url: string) => new Response(url === source ? xml :
    new Uint8Array(url.endsWith("pic") ? cover : audio));
  try {
    // Scale down the default so a small fixture exercises the 64 GiB boundary.
    limits.total = total - 1;
    const prepared = await prepareImport(root, source, { ...zone, maxDownloadBytes: String(total) }, request);
    expect(prepared.exit_code).toBe(0);
    expect(prepared.total_bytes).toBe(total);
    await expect(prepareImport(root, source, zone, request)).rejects.toThrow("--max-download-bytes");
    const verified = await prepareImport(root, undefined, {});
    expect(verified.exit_code).toBe(0);
    expect(verified.total_bytes).toBe(total);
    expect(verified.audioFiles.size).toBe(2);
  } finally {
    limits.total = original;
    await rm(root, { recursive: true, force: true });
  }
});

test("same URL and equal bytes inherit Show artwork, distinct covers survive offline checks", async () => {
  const root = await temp();
  const image = PNG.sync.write(new PNG({width:1401,height:1401}),{colorType:2});
  const calls:string[] = [];
  const rss = xml.replace("<item>",'<item><itunes:image href="/pic"/>')
    .replace("<item><title>Second",'<item><itunes:image href="/same"/><title>Second')
    .replace("</channel>",'<item><itunes:image href="/other"/><title>C</title><description>D</description><pubDate>Wed, 25 Mar 2020 22:00:00 GMT</pubDate><enclosure url="https://example.org/audio3"/></item></channel>');
  try {
    const result = await prepareImport(root,source,zone,async url=>{
      calls.push(url);
      return new Response(url===source ? rss : url.includes("audio") ? await readFile(join(TEST_DIR,"fixture.mp3")) :
        new Uint8Array(url.endsWith("other") ? image : cover));
    });
    expect(result.issues.filter(i=>i.severity==="error")).toEqual([]);
    expect(calls.filter(u=>u.endsWith("pic"))).toHaveLength(1);
    expect(result.coverFiles.size).toBe(1);
    const custom = result.plan.items[2];
    expect(custom.cover?.path).toMatch(/\/cover\.png$/);
    expect((await prepareImport(root,undefined,{})).exit_code).toBe(0);
    const toml = join(root,custom.toml);
    await writeFile(toml,(await readFile(toml,"utf8")).replace("cover.png","other.png"));
    const mismatch = await prepareImport(root,undefined,{});
    expect(mismatch.issues.filter(i=>i.message==="Restore the imported artwork selection")).toHaveLength(1);
    const file = join(root,".podaerie/import/inventory.json");
    await writeFile(file,JSON.stringify({...result.plan,version:1}));
    await expect(prepareImport(root,undefined,{})).rejects.toThrow("fresh directory");
  } finally { await rm(root,{recursive:true,force:true}); }
});

import { awaitingMedia,reportIssues,summary } from "../src/import-diagnostics";
test("grouping preserves occurrences and temporary exemptions use exact paths and codes",()=>{
  const issues=["e-00000000","e-00000001"].map(episode_id=>({episode_id,code:"html_converted",severity:"info" as const,path:"description",message:"Cleaned"}));
  const lines:string[]=[];
  reportIssues(issues,false,line=>lines.push(line));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain("×2");
  reportIssues(issues,true,line=>lines.push(line));
  expect(lines).toHaveLength(5);
  expect(summary(issues)).toEqual({error:0,warning:0,info:2});
  const path="episodes.e-00000000.audio";
  expect(awaitingMedia({path,code:"episode_audio_missing"},[path])).toBe(true);
  expect(awaitingMedia({path,code:"episode_audio_invalid"},[path])).toBe(false);
  expect(awaitingMedia({path,code:"episode_audio_missing"},[])).toBe(false);
});

test("a failed Show cover download cannot pin identical Episode artwork on retry", async () => {
  const root = await temp();
  const rss = xml.replace("<item>", '<item><itunes:image href="/same"/>');
  let offline = true;
  const request = async (url: string) => {
    if (url === source) return new Response(rss);
    if (offline && url.endsWith("/pic")) throw Error("Show cover unavailable");
    return new Response(url.includes("audio") ? await readFile(join(TEST_DIR, "fixture.mp3")) : new Uint8Array(cover));
  };
  try {
    const first = await prepareImport(root, source, zone, request);
    expect(first.exit_code).toBe(1);
    const path = join(root, first.plan.items[0].toml);
    const edited = (await readFile(path, "utf8")).replace("First", "Edited");
    await writeFile(path, edited);
    offline = false;
    const retry = await prepareImport(root, source, zone, request);
    expect(retry.exit_code).toBe(0);
    expect(retry.coverFiles.size).toBe(0);
    expect(retry.plan.items[0].same_cover).toBe(retry.cover!.sha256);
    expect(await readFile(path, "utf8")).toBe(edited);
    expect(edited).not.toContain("artwork");
    expect((await prepareImport(root, undefined, {})).exit_code).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("import checks and private upload report each schema error and count invalid times once", async () => {
  const root = await temp();
  try {
    const { plan } = await prepareImport(root, source, zone, async url =>
      new Response(url === source ? xml : url.includes("audio") ? await readFile(join(TEST_DIR, "fixture.mp3")) : new Uint8Array(cover)));
    const [first, second] = plan.items;
    for (const file of [plan.toml, first.toml]) {
      const path = join(root, file);
      await writeFile(path, (await readFile(path, "utf8")).replace(/^title\s*=.*$/m, "title = 1\nauthor = false"));
    }
    const path = join(root, second.toml);
    await writeFile(path, (await readFile(path, "utf8")).replace("+09:00", "+08:00"));
    for (const args of [["check", "--local"], ["import", "upload"]]) {
      const result = await spawnCapture(process.execPath, [cliBundle, ...args, "--json"], { cwd: root });
      const report = JSON.parse(result.stdout) as { summary: { error: number }; issues: { severity: string }[] };
      expect(result.code).toBe(2);
      expect(report.summary.error).toBe(5);
      expect(report.issues.filter((i: {severity:string}) => i.severity === "error")).toMatchObject([
        ...[plan.toml, first.toml].flatMap(file => ["title", "author"].map(field => ({
          code: "invalid_type", path: file + ":" + field,
          ...(file === first.toml ? { episode_id: first.episode_id, position: 1 } : {}),
        }))),
        { code: "invalid_publication_time", path: second.toml + ":published_at", position: 2 },
      ]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("HTML and credit notices point to the affected Show and Episode fields", async () => {
  const root = await temp();
  const rss = xml.replace(/<description>(About|Text)<\/description>/g,
    '<author>contact@example.org (Name)</author><description><![CDATA[<a href="https://example.org" target="_blank">$1</a>]]></description>');
  try {
    const { plan, issues } = await prepareImport(root, source, zone, async url =>
      new Response(url === source ? rss : url.includes("audio") ? await readFile(join(TEST_DIR, "fixture.mp3")) : new Uint8Array(cover)));
    for (const file of [plan.toml, ...plan.items.map(item => item.toml)]) {
      expect(issues).toContainEqual(expect.objectContaining({ code: "html_converted", path: file + ":description" }));
      expect(issues).toContainEqual(expect.objectContaining({ code: "author_email_removed", path: file + ":author" }));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("import runs directly within an existing configured workspace and protects against accidental push", async () => {
  const root = await temp();
  try {
    await initWorkspace(root);
    await setConfigValue(root, "management_url", "https://mgmt.example");
    await setConfigValue(root, "account_id", "a".repeat(32));
    await setConfigValue(root, "management_bucket", "mgmt-bucket");
    await setConfigValue(root, "delivery_bucket", "deliv-bucket");
    await setConfigValue(root, "delivery_base", "https://deliv.example");
    await setConfigValue(root, "profile", "prod");
    const existingShow = await newShow(root);

    const { plan, exit_code } = await prepareImport(root, source, zone, async url =>
      new Response(url === source ? xml : url.includes("audio") ? await readFile(join(TEST_DIR, "fixture.mp3")) : new Uint8Array(cover)));
    expect(exit_code).toBe(0);
    expect(plan.show_id).not.toBe(existingShow);

    // Ordinary push without --show must skip the unuploaded imported Show.
    const plans = await planMetadataPush(root);
    expect(plans.map(p => p.showId)).toEqual([existingShow]);
    // Explicit push targeting the unuploaded imported Show must fail with UsageError.
    await expect(planMetadataPush(root, plan.show_id)).rejects.toThrow("podaerie import upload");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("linkWorkspaceConfig copies non-secret installation settings and refuses conflicting targets", async () => {
  const configured = await temp();
  const offline = await temp();
  try {
    await initWorkspace(configured);
    await setConfigValue(configured, "management_url", "https://mgmt.example");
    await setConfigValue(configured, "account_id", "b".repeat(32));
    await setConfigValue(configured, "management_bucket", "b-mgmt");
    await setConfigValue(configured, "delivery_bucket", "b-deliv");
    await setConfigValue(configured, "delivery_base", "https://b-deliv.example");
    await setConfigValue(configured, "profile", "staging");

    await linkWorkspaceConfig(offline, configured);
    expect(await readdir(offline)).not.toContain("AGENTS.md");
    expect(await readdir(offline)).not.toContain(".gitignore");
    const linked = await readConfig(offline);
    expect(linked).toEqual({
      management_url: "https://mgmt.example",
      account_id: "b".repeat(32),
      management_bucket: "b-mgmt",
      delivery_bucket: "b-deliv",
      delivery_base: "https://b-deliv.example",
      profile: "staging",
    });

    // Idempotent re-link succeeds, conflicting config fails cleanly.
    await linkWorkspaceConfig(offline, configured);
    await setConfigValue(offline, "profile", "other");
    await expect(linkWorkspaceConfig(offline, configured)).rejects.toThrow("conflicting profile");
  } finally {
    await rm(configured, { recursive: true, force: true });
    await rm(offline, { recursive: true, force: true });
  }
});

test("import verify checks counts, GUIDs, dates, enclosure sizes/types, and HTTP 206 Range probes", async () => {
  const root = await temp();
  const audio1 = Buffer.alloc(1000, 1);
  const audio2 = Buffer.alloc(2000, 2);
  let breakRange = false;
  let newXml = "";

  const server = await serveFetch({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/s-01234567/feed.xml") {
        return new Response(newXml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
      }
      const data = url.pathname === "/s-01234567/ep1.mp3" ? audio1 : url.pathname === "/s-01234567/ep2.m4a" ? audio2 : null;
      if (!data) return new Response("Not found", { status: 404 });
      if (req.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "Content-Length": String(data.length), "Content-Type": "audio/mpeg" } });
      }
      if (req.headers.get("range") === "bytes=0-0") {
        if (breakRange) return new Response(data, { status: 200 });
        return new Response(data.subarray(0, 1), {
          status: 206,
          headers: { "Content-Range": `bytes 0-0/${data.length}`, "Content-Length": "1" },
        });
      }
      return new Response(data, { status: 200 });
    },
  });

  try {
    const oldXml = `<rss version="2.0"><channel><title>Show</title>
      <item><title>Ep 1</title><guid isPermaLink="false">g-1</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
        <enclosure url="https://old.example/1.mp3" length="1000" type="audio/mpeg"/></item>
      <item><title>Ep 2</title><guid>https://old.example/2</guid><pubDate>Wed, 25 Mar 2020 07:00:00 +0900</pubDate>
        <enclosure url="https://old.example/2.m4a" length="2000" type="audio/x-m4a"/></item>
    </channel></rss>`;
    const oldFile = join(root, "old.xml");
    await writeFile(oldFile, oldXml);

    newXml = `<rss version="2.0"><channel><title>Show</title>
      <item><title>Ep 1</title><guid isPermaLink="false">g-1</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
        <enclosure url="${server.url.origin}/s-01234567/ep1.mp3" length="1000" type="audio/mpeg"/></item>
      <item><title>Ep 2</title><guid>https://old.example/2</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
        <enclosure url="${server.url.origin}/s-01234567/ep2.m4a" length="2000" type="audio/mp4"/></item>
    </channel></rss>`;

    // 1. Passing parity + HTTP 206 Range probes (including audio/x-m4a -> audio/mp4 normalization)
    const ok = await runImportVerify(root, "s-01234567", { old: oldFile, new: `${server.url.origin}/s-01234567/feed.xml`, sample: "all" });
    expect(ok.passed).toBe(true);
    expect(ok.exit_code).toBe(0);
    expect(ok.counts).toEqual({ old: 2, new: 2, matched: true });
    expect(ok.guids).toEqual({ matched: 2, missing: [], extra: [], permalink_mismatches: [] });
    expect(ok.dates).toEqual({ matched: 2, mismatches: [] });
    expect(ok.range_probes.every(p => p.ok && p.range_status === 206)).toBe(true);
    expect(ok.issues).toContainEqual(expect.objectContaining({ code: "enclosure_type_normalized", severity: "info" }));

    // 2. Non-206 Range response fails with exit_code 1
    breakRange = true;
    const badRange = await runImportVerify(root, "s-01234567", { old: oldFile, new: `${server.url.origin}/s-01234567/feed.xml`, sample: "1" });
    expect(badRange.passed).toBe(false);
    expect(badRange.exit_code).toBe(1);
    expect(badRange.range_probes[0]?.ok).toBe(false);
    breakRange = false;

    // 3. Missing GUID + date drift fails with exit_code 2
    newXml = `<rss version="2.0"><channel><title>Show</title>
      <item><title>Ep 1</title><guid isPermaLink="false">g-1</guid><pubDate>Tue, 24 Mar 2020 23:00:00 GMT</pubDate>
        <enclosure url="${server.url.origin}/s-01234567/ep1.mp3" length="999" type="audio/mpeg"/></item>
    </channel></rss>`;
    const mismatch = await runImportVerify(root, "s-01234567", { old: oldFile, new: `${server.url.origin}/s-01234567/feed.xml`, sample: "0" });
    expect(mismatch.passed).toBe(false);
    expect(mismatch.exit_code).toBe(2);
    expect(mismatch.counts.matched).toBe(false);
    expect(mismatch.guids.missing).toEqual(["https://old.example/2"]);
    expect(mismatch.dates.mismatches).toHaveLength(1);
    expect(mismatch.enclosures.size_mismatches).toHaveLength(1);

    // 4. Stale old RSS length is treated as warning when verified inventory size matches new feed
    const staleCompare = compareFeeds(
      readVerificationFeed(oldXml.replace('length="1000"', 'length="9999"')),
      readVerificationFeed(`<rss version="2.0"><channel><title>Show</title>
        <item><title>Ep 1</title><guid isPermaLink="false">g-1</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
          <enclosure url="https://cdn.example/1.mp3" length="1000" type="audio/mpeg"/></item>
        <item><title>Ep 2</title><guid>https://old.example/2</guid><pubDate>Tue, 24 Mar 2020 22:00:00 GMT</pubDate>
          <enclosure url="https://cdn.example/2.m4a" length="2000" type="audio/mp4"/></item>
      </channel></rss>`),
      {
        show_id: "s-01234567",
        items: [
          { position: 1, episode_id: "e-00000001", guid: "g-1", is_permalink: false, audio: { path: "s-01234567/e-00000001/audio.mp3", sha256: "a".repeat(64), size: 1000 } },
          { position: 2, episode_id: "e-00000002", guid: "https://old.example/2", is_permalink: true, audio: { path: "s-01234567/e-00000002/audio.m4a", sha256: "b".repeat(64), size: 2000 } },
        ],
      },
    );
    expect(staleCompare.issues.some(i => i.severity === "error")).toBe(false);
    expect(staleCompare.issues).toContainEqual(expect.objectContaining({ code: "old_enclosure_length_stale", severity: "warning" }));
    expect(selectSampleIndices(10, 3)).toEqual([0, 5, 9]);
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
