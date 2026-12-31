import { workspaceGuide } from "../src/agents";
import { largeArchive } from "./live-recovery";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { command, credentials, Installation, liveMode, root, validateEnvironment } from "../../../scripts/live/cloud";
import { verifyDelivered } from "../../../scripts/deployed-smoke";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

function requireResult(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

async function exercise(run: Installation, mode: string) {
  const cwd = join(run.directory, "workspace");
  await mkdir(cwd);
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(run.directory, "config"), PODAERIE_ADMIN_TOKEN: run.admin };
  for (const key of credentials) if (!key.startsWith("PODAERIE_CLI_")) delete env[key];
  const cli = async (args: string[], code = 0) => {
    run.check();
    const invoke = () => command([process.execPath, join(root, "dist/podaerie.mjs"), ...args], cwd, env, code);
    try {
      return await invoke();
    } catch (error) {
      // Only retry a failed compatibility preflight before changes are submitted.
      if (!String(error).includes('"code":"unsupported_worker"') || !["push", "show", "episode"].includes(args[0]!)) throw error;
      console.log("Retrying compatibility check after deployment");
      await sleep(5000);
      run.check();
      return invoke();
    }
  };
  const json = async (args: string[], code = 0) => {
    const result = JSON.parse(await cli([...args, "--json"], code));
    requireResult(result.exit_code === code, "Unexpected CLI JSON exit code");
    return result;
  };
  const get = (url: string) => fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
  const waitFor = async (check: () => Promise<boolean>, message: string, timeout = 30000) => {
    const end = Date.now() + timeout;
    do {
      run.check();
      if (await check()) return;
      await sleep(1500);
    } while (Date.now() < end);
    throw Error(message);
  };
  await waitFor(
    async () =>
      get(run.managementUrl + "/v1/capabilities").then(
        (r) => r.status === 401,
        () => false,
      ),
    "Expected management HTTP 401",
  );
  await cli(["init"]);
  requireResult((await readFile(join(cwd, "AGENTS.md"), "utf8")) === workspaceGuide, "Unexpected workspace guide");
  for (const [key, value] of Object.entries({
    management_url: run.managementUrl,
    account_id: process.env.CLOUDFLARE_ACCOUNT_ID!,
    management_bucket: run.management,
    delivery_bucket: run.delivery,
  }))
    await cli(["config", "set", key, value]);

  const list = await json(["show", "list"]).catch(async () => {
    await sleep(3000);
    return json(["show", "list"]);
  });
  requireResult(!list.incomplete && list.shows.length === 0, "Expected empty installation");
  const doctorBeforeShow = await json(["doctor"]);
  requireResult(
    doctorBeforeShow.version === 1 &&
      doctorBeforeShow.command === "doctor" &&
      doctorBeforeShow.exit_code === 0 &&
      doctorBeforeShow.issues.length === 0 &&
      doctorBeforeShow.data.checks.find((c: { id: string }) => c.id === "management_api")?.status === "pass" &&
      doctorBeforeShow.data.checks.find((c: { id: string }) => c.id === "management_api")?.details?.protocol_version === 4 &&
      doctorBeforeShow.data.checks.find((c: { id: string }) => c.id === "r2_management_bucket")?.status === "pass" &&
      doctorBeforeShow.data.checks.find((c: { id: string }) => c.id === "r2_management_bucket")?.details?.upload_verified === false,
    "Expected healthy doctor report before Show creation",
  );
  const doctorText = await cli(["doctor"]);
  requireResult(
    doctorText.includes("[PASS] management_api") &&
      doctorText.includes("[PASS] r2_management_bucket") &&
      !doctorText.includes(run.admin),
    "Expected healthy secret-free doctor text output before Show creation",
  );
  const emptyStatus = await json(["status"]);
  requireResult(
    emptyStatus.data.empty === true && emptyStatus.data.shows.length === 0 && emptyStatus.data.remote.state === "complete",
    "Expected empty workspace status",
  );
  const emptyLocalStatus = await json(["status", "--local"]);
  requireResult(
    emptyLocalStatus.data.empty === true && emptyLocalStatus.data.remote.state === "skipped",
    "Expected empty local workspace status",
  );
  const show = (await cli(["show", "new"])).match(/s-[0-9a-z]{8}/)?.[0];
  requireResult(show, "Missing new Show ID");
  run.show = show;
  await run.persist();
  const localDraftStatus = await json(["status"]);
  requireResult(
    localDraftStatus.data.shows.length === 1 &&
      localDraftStatus.data.shows[0].show_id === show &&
      localDraftStatus.data.shows[0].remote.state === "local_only" &&
      localDraftStatus.data.shows[0].local.changes?.new.includes(`${show}/show.toml`),
    "Expected local-only draft Show in status",
  );
  console.log("Creating synthetic Show", show);
  const pushDraft = async (path: string) => {
    const { shows } = await json(["push", "--show", show], 2).catch(async (error) => {
      const id = String(error).match(/"operation_id":"([a-f0-9-]{36})","acceptance":"unknown","receipt_retained":true/)?.[1];
      if (!id) throw error;
      console.log("Replaying retained draft receipt", id);
      return { shows: [await json(["operation", "retry", id], 2)] };
    });
    const result = shows[0].result;
    requireResult(
      (result.acceptance === "accepted" || result.acceptance === "already_accepted") &&
        result.validation_issues.length === 1 &&
        result.validation_issues[0].path === path,
      "Unexpected draft validation result for " + path,
    );
  };
  await writeFile(
    join(cwd, show, "show.toml"),
    `schema_version = 1
id = "${show}"
publish = true
title = "PodAerie verification"
description = "Temporary synthetic test"
website = "https://example.com"
language = "en"
timezone = "UTC"
artwork = "cover.png"
categories = [{name="Technology"}]
explicit = false
`,
  );
  await pushDraft("show.artwork");
  const image = new PNG({ width: 1400, height: 1400 });
  image.data.fill(255);
  const png = PNG.sync.write(image, { colorType: 2 });
  await writeFile(join(cwd, "cover.png"), png);
  // Accepted mutations must not be resubmitted if the delivery step fails.
  const deliver = async (id: string, args: string[]) => {
    try {
      await json(args);
    } catch (error) {
      const result = String(error);
      if (!result.includes('"acceptance":"accepted"') || !result.includes('"delivery":"failed"')) throw error;
      console.log("Accepted", args[1], "but delivery failed, attempting recovery once");
      await sleep(39000);
      await json(["recover", id]);
    }
  };
  await deliver(show, ["show", "upload-cover", show, "cover.png"]);
  requireResult((await json(["show", "info", show])).data.publish, "Show is stopped");

  const episode = (await cli(["episode", "new", show])).match(/e-[0-9a-z]{8}/)?.[0];
  requireResult(episode, "Missing new Episode ID");
  const future = new Date(Date.now() + 3600000).toISOString();
  await writeFile(
    join(cwd, show, episode, "episode.toml"),
    `schema_version = 1
id = "${episode}"
show_id = "${show}"
publish = true
title = "Scheduled episode"
author = "Synthetic guest"
description = "Temporary synthetic test"
published_at = ${future}
`,
  );
  await pushDraft("episodes." + episode + ".audio");
  const audio = join(SCRIPT_DIR, "../test/fixture.mp3");
  const op = (verb: string) => ["episode", verb, show, episode];
  const info = async () => (await json(op("info"))).data;
  const upload = await json([...op("upload-audio"), audio]);
  requireResult(upload.result.delivery === "scheduled", "Audio registration did not schedule release");
  image.data.fill(128);
  const artwork = PNG.sync.write(image, { colorType: 2 });
  await writeFile(join(cwd, "episode.png"), artwork);
  await json([...op("upload-cover"), "episode.png", "--if-hash", (await info()).sha256]);
  const artworkUrl = run.deliveryUrl + "/" + show + "/" + episode + "/covers/" +
    createHash("sha256").update(artwork).digest("hex") + ".png";
  const scheduled = await json(["episode", "list", show, "--status", "scheduled", "--search", "SCHEDULED", "--limit", "1"]);
  requireResult(scheduled.data.episodes[0]?.episode_id === episode, "Reservation missing from list");
  const scheduledStatus = await json(["status", "--show", show]);
  requireResult(
    scheduledStatus.data.shows.length === 1 &&
      scheduledStatus.data.shows[0].remote.state === "available" &&
      scheduledStatus.data.shows[0].remote.publish === true &&
      scheduledStatus.data.shows[0].remote.counts.scheduled === 1 &&
      scheduledStatus.data.shows[0].remote.next_release?.episode_id === episode &&
      scheduledStatus.data.shows[0].remote.next_release?.timezone === "UTC",
    "Expected scheduled Episode and UTC next_release in status",
  );
  const before = await info();
  const { guid, sha256 } = before;
  requireResult(before.status === "scheduled" && guid && sha256, "Missing reservation details");
  const feedUrl = run.deliveryUrl + "/" + show + "/feed.xml";
  const audioUrl = run.deliveryUrl + "/" + show + "/" + episode + "/audio.mp3";
  const feed = async () => {
    const response = await get(feedUrl);
    requireResult(response.ok, "Feed HTTP " + response.status);
    return response.text();
  };
  const hidden = async () => !(await feed()).includes(guid) && (await get(audioUrl)).status === 404 && (await get(artworkUrl)).status === 404;
  requireResult(await hidden(), "Episode accessible before scheduled release");
  const cover = (await feed()).match(/<itunes:image href="([^"]+)"/)?.[1];
  requireResult(cover?.startsWith(run.deliveryUrl + "/" + show + "/covers/"), "Missing cover URL");
  requireResult(png.equals(Buffer.from(await (await get(cover!)).arrayBuffer())), "Cover bytes differ");

  const release = Math.ceil(Date.now() / 1000) * 1000 + 35000;
  const at = new Date(release).toISOString();
  const move = [...op("schedule"), "--at", at, "--if-hash", sha256];
  const preview = await json([...move, "--dry-run"]);
  requireResult(preview.data.proposed_at_ms === release && (await info()).sha256 === sha256, "Invalid preview");
  requireResult((await json(move)).data.delivery === "scheduled", "Reschedule failed");
  requireResult((await json(move, 3)).issues[0].code === "hash_conflict", "Stale update was not rejected");
  requireResult((await hidden()) && Date.now() < release, "Could not verify pre-release state");
  console.log("Preview and conflict checks passed. Waiting for", at);
  await waitFor(
    async () => {
      const visible = (await feed()).includes(guid);
      requireResult(!visible || Date.now() >= release, "Early release");
      return visible;
    },
    "Timed out waiting for the scheduled feed item",
    155000,
  );
  const delay = Date.now() - release;
  const delivered = async () => {
    const current = await info();
    requireResult(current.status === "published" && current.guid === guid, "Unexpected status or GUID");
    await verifyDelivered(run.deliveryUrl, show, episode, guid);
    const xml = await feed();
    requireResult(xml.includes("<dc:creator>Synthetic guest</dc:creator>") && xml.includes(artworkUrl), "Missing credit or image");
    requireResult(artwork.equals(Buffer.from(await (await get(artworkUrl)).arrayBuffer())), "Episode image bytes differ");
    const mp3 = await get(audioUrl);
    requireResult(mp3.ok && Buffer.from(await mp3.arrayBuffer()).equals(await readFile(audio)), "MP3 bytes differ");
    await json(["check", "--show", show, "--delivery"]);
    const targeted = await json(["check", "--show", show, "--delivery", "--episode", episode]);
    const targetedDelivery = targeted.checks[0]?.episode_delivery;
    requireResult(
      targetedDelivery?.ok === true &&
        targetedDelivery.show_id === show &&
        targetedDelivery.episode_id === episode &&
        targetedDelivery.guid === guid &&
        targetedDelivery.expected_audio_url === audioUrl &&
        targetedDelivery.stages?.feed?.status === "pass" &&
        targetedDelivery.stages?.enclosure?.status === "pass" &&
        targetedDelivery.stages?.audio_head?.status === "pass" &&
        targetedDelivery.stages?.audio_range?.status === "pass" &&
        targetedDelivery.stages?.audio_range?.http_status === 206 &&
        targetedDelivery.stages?.audio_range?.total_bytes > 0,
      "Expected targeted episode delivery check to pass for MP3",
    );
  };
  await delivered();
  const singleShowTargeted = await json(["check", "--delivery", "--episode", episode]);
  requireResult(
    singleShowTargeted.checks[0]?.show_id === show && singleShowTargeted.checks[0]?.episode_delivery?.ok === true,
    "Expected targeted check to resolve single Show automatically",
  );
  const targetedText = await cli(["check", "--delivery", "--episode", episode]);
  requireResult(
    targetedText.includes("[PASS] feed:") &&
      targetedText.includes("[PASS] enclosure:") &&
      targetedText.includes("[PASS] audio_head:") &&
      targetedText.includes("[PASS] audio_range:") &&
      !targetedText.includes(run.admin),
    "Expected secret-free targeted delivery text output",
  );
  console.log("RSS, audio and Range passed. Feed observed", delay, "ms after release time");
  const publishedStatus = await json(["status", "--show", show]);
  requireResult(
    publishedStatus.data.shows[0].remote.counts.published === 1 &&
      publishedStatus.data.shows[0].remote.counts.scheduled === 0 &&
      publishedStatus.data.shows[0].remote.next_release === null &&
      publishedStatus.data.shows[0].remote.overdue_episode_ids.length === 0,
    "Expected published Episode with no upcoming release in status",
  );
  await json([...op("schedule"), "--at", future], 4);
  for (const verb of ["unpublish", "publish"]) {
    const args = [...op(verb), "--if-hash", (await info()).sha256];
    await json([...args, "--dry-run"]);
    await json(args);
    if (verb === "unpublish") {
      await waitFor(hidden, "Withdrawal did not converge");
      const withdrawnTargeted = await json(["check", "--show", show, "--delivery", "--episode", episode], 1);
      requireResult(
        withdrawnTargeted.checks[0]?.episode_delivery?.ok === false &&
          ["audio_path_not_advertised", "feed_not_advertised"].includes(
            withdrawnTargeted.checks[0]?.episode_delivery?.issues?.[0]?.code,
          ),
        "Expected targeted delivery check to report unadvertised path after withdrawal",
      );
    } else {
      await waitFor(async () => (await feed()).includes(guid), "Republished GUID missing");
      await delivered();
    }
  }
  console.log("Withdrawal and republication passed");
  if (mode === "smoke") {
    for (const [ext,mime] of [["m4a","audio/mp4"],["aac","audio/aac"]] as const) {
      const fixture = join(SCRIPT_DIR,"../test/fixture."+ext);
      // Format changes purge new media, the feed and retired media separately.
      await sleep(39000);
      await deliver(show, [...op("upload-audio"), fixture]);
      const url = audioUrl.replace(/mp3$/,ext);
      await waitFor(async()=> (await feed()).includes(url),"Missing new enclosure");
      const media = await get(url);
      requireResult(media.headers.get("content-type")===mime && Buffer.from(await media.arrayBuffer()).equals(await readFile(fixture)),"Incorrect "+ext+" delivery");
      await verifyDelivered(run.deliveryUrl,show,episode,guid,undefined,ext);
      await json(["check","--show",show,"--delivery"]);
      const targetedExt = await json(["check", "--show", show, "--delivery", "--episode", episode]);
      requireResult(
        targetedExt.checks[0]?.episode_delivery?.ok === true &&
          targetedExt.checks[0]?.episode_delivery?.expected_audio_url === url &&
          targetedExt.checks[0]?.episode_delivery?.stages?.audio_range?.http_status === 206,
        "Expected targeted episode delivery check to pass for " + ext,
      );
      console.log("Verified bytes, MIME, RSS and ranges for",ext);
    }
    const prepared = await json(["import",feedUrl,"--timezone","UTC"]);
    const second = run.second = prepared.show_id;
    requireResult(second && second!==show && prepared.total===1,"Import preparation failed");
    await run.persist();
    await json(["check","--local"]);
    const uploaded = await json(["import","upload"]);
    requireResult(uploaded.completed===1 && uploaded.unresolved===0 && !uploaded.publish,"Registration failed");
    requireResult((await json(["import","upload"])).skipped===1,"Duplicate registration");
    const target = run.deliveryUrl+"/"+second+"/feed.xml";
    requireResult((await get(target)).status===404,"Import was published early");
    await sleep(26000);
    await deliver(second, ["show","publish",second]);
    requireResult((await (await get(target)).text()).includes(guid),"Imported GUID missing");
    const importedEpisodes = await json(["episode", "list", second, "--limit", "1"]);
    const importedEp = importedEpisodes.data.episodes[0]?.episode_id;
    requireResult(importedEp, "Missing imported Episode ID");
    const ambiguousTarget = await json(["check", "--delivery", "--episode", importedEp], 2);
    requireResult(ambiguousTarget.code === "invalid_selector", "Expected exit 2 when multiple Shows exist without --show");
    const importedTargeted = await json(["check", "--show", second, "--delivery", "--episode", importedEp]);
    requireResult(
      importedTargeted.checks[0]?.episode_delivery?.ok === true &&
        importedTargeted.checks[0]?.episode_delivery?.guid === guid &&
        importedTargeted.checks[0]?.episode_delivery?.stages?.audio_range?.status === "pass",
      "Expected targeted delivery check to verify imported Episode",
    );
    console.log("Verified private import, retry and manual publication");
    const multiStatus = await json(["status"]);
    const multiIds = multiStatus.data.shows.map((entry: { show_id: string }) => entry.show_id);
    requireResult(multiIds.includes(show) && multiIds.includes(second), "Expected both Shows in workspace status");
    const start = ["show","redirect",show,target,"--yes"];
    const startRedirect = async () => {
      try {
        await json(start);
      } catch (error) {
        if (!String(error).includes('"pending":"start"')) throw error;
        const status = await json(["show","redirect-status",show]);
        requireResult(status.data.pending === "start" && status.data.destination === target, "Unexpected pending redirect");
        console.log("Retrying pending redirect from persisted state");
        await sleep(39000);
        await json(start);
      }
    };
    await sleep(13000);
    await startRedirect();
    await json(["show","redirect-status",show]);
    requireResult((await get(audioUrl.replace(/mp3$/,"aac"))).ok,"Forwarding hid the original media");
    await json(["show","update",show,"--title","Frozen"],3);
    await json(["show","redirect-cancel",show,"--yes"]);
    requireResult((await feed()).includes(guid),"Cancel did not restore feed");
    await sleep(13000);
    await startRedirect();
    console.log("Verified forwarding, cancellation and restart");
    // Separate the burst of feed changes from the prefix purge at retirement.
    await sleep(15000);
    const finish = ["show","redirect-finish",show,"--yes"];
    try { await json(finish); }
    catch(error) {
      if (!String(error).includes('"pending":"finish"')) throw error;
      console.log("Retrying pending retirement from persisted state");
      await sleep(15000);
      await json(finish);
    }
    requireResult((await get(feedUrl)).status===404 && !(await json(["show","info",show])).data.publish,"Retirement not confirmed");
    const stoppedStatus = await json(["status", "--show", show]);
    requireResult(stoppedStatus.data.shows[0].remote.publish === false, "Expected stopped Show in status after retirement");
    console.log("Verified feed-only redirect, read-only mode, cancellation and retirement");
  }
  if (mode === "scale") {
    await largeArchive(run, json, png);
    await delivered();
    console.log("Second Show isolation passed");
  }
  if (mode === "recovery") {
    const bookmark = (await json(["restore", show, "--get-bookmark"])).data.bookmark;
    requireResult(bookmark, "Missing PITR bookmark");
    await json([...op("unpublish")]);
    requireResult(await hidden(), "Withdrawal failed");
    const rewind = await json(["restore", show, "--bookmark", bookmark, "--yes"]);
    requireResult(rewind.data.outcome === "applied" && rewind.data.undo_available, "Rewind not confirmed");
    console.log("Rewind confirmed with undo available");
    await json(["restore", show, "--undo", "--yes"]);
    await json(["restore-resume", show, "--yes"]);
    requireResult(await hidden(), "Undo failed");
    await json(["restore", show, "--bookmark", bookmark, "--yes"]);
    await json(["restore-resume", show, "--yes"]);
    await delivered();
    console.log("PITR, undo and restored audio passed");
    await run.download(show);
    await largeArchive(run, json, png, artwork);
    await delivered();
  }
}

async function main() {
  const mode = liveMode(process.argv.slice(2));
  validateEnvironment(process.env);
  const local = join(root, ".local-test");
  await mkdir(local, { recursive: true });
  const run = new Installation(await mkdtemp(join(local, "live-")));
  console.log("Disposable Cloudflare test", run.prefix);
  const stop = () => {
    run.interrupted = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const errors: string[] = [];
  try {
    await command(["npm", "run", "build:cli"], root, process.env);
    await run.create();
    console.log("Waiting for new workers.dev routes and service bindings");
    await sleep(60000);
    await exercise(run, mode);
  } catch (error) {
    errors.push(String(error));
    console.log(
      "Failure stage",
      error instanceof Error
        ? error.stack
            ?.split("\n")
            .filter((line) => line.trim().startsWith("at ") && line.includes("live"))
            .slice(0, 3)
            .join(" ")
        : "unknown",
    );
    console.log("Trial failed, starting cleanup");
  }
  try {
    await run.cleanup();
  } catch {
    console.log("Rechecking test resources and retrying cleanup");
    try {
      await run.cleanup();
    } catch (error) {
      errors.push("Check remaining resources under " + run.prefix + ". " + String(error));
    }
  }
  if (!errors.some((e) => e.startsWith("Check remaining"))) await rm(run.directory, { recursive: true });
  if (errors.length) {
    let message = errors.join("\n");
    for (const value of [run.admin, ...credentials.map((key) => process.env[key]!)]) message = message.replaceAll(value, "[redacted]");
    throw Error(message);
  }
  run.check();
  console.log("Live test passed");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
