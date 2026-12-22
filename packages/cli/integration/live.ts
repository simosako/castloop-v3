import { largeArchive } from "./live-recovery";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { command, credentials, Installation, liveMode, root, validateEnvironment } from "../../../scripts/live/cloud";
import { verifyDelivered } from "../../../scripts/deployed-smoke";

function requireResult(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

async function exercise(run: Installation, mode: string) {
  const cwd = join(run.directory, "workspace");
  await mkdir(cwd);
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(run.directory, "config"), CASTLOOP_ADMIN_TOKEN: run.admin };
  for (const key of credentials) if (!key.startsWith("CASTLOOP_CLI_")) delete env[key];
  const cli = async (args: string[], code = 0) => {
    run.check();
    const invoke = () => command([join(root, "dist/castloop"), ...args], cwd, env, code);
    try {
      return await invoke();
    } catch (error) {
      // Only retry a failed compatibility preflight before changes are submitted.
      if (!String(error).includes('"code":"unsupported_worker"') || !["push", "show", "episode"].includes(args[0]!)) throw error;
      console.log("Retrying compatibility check after deployment");
      await Bun.sleep(5000);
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
      await Bun.sleep(1500);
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
  for (const [key, value] of Object.entries({
    management_url: run.managementUrl,
    account_id: process.env.CLOUDFLARE_ACCOUNT_ID!,
    management_bucket: run.management,
    delivery_bucket: run.delivery,
  }))
    await cli(["config", "set", key, value]);

  const list = await json(["show", "list"]).catch(async () => {
    await Bun.sleep(3000);
    return json(["show", "list"]);
  });
  requireResult(!list.incomplete && list.shows.length === 0, "Expected empty installation");
  const show = (await cli(["show", "new"])).match(/s-[0-9a-z]{8}/)?.[0];
  requireResult(show, "Missing new Show ID");
  run.show = show;
  await run.persist();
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
title = "Castloop verification"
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
  try {
    await json(["show", "upload-cover", show, "cover.png"]);
  } catch (err) {
    if (!String(err).includes('"delivery":"failed"')) throw err;
    console.log("Cover delivery failed after acceptance, retrying delivery once");
    await json(["recover", show]);
  }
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
description = "Temporary synthetic test"
published_at = ${future}
`,
  );
  await pushDraft("episodes." + episode + ".audio");
  const audio = join(import.meta.dir, "../test/fixture.mp3");
  const op = (verb: string) => ["episode", verb, show, episode];
  const info = async () => (await json(op("info"))).data;
  const upload = await json([...op("upload-audio"), audio]);
  requireResult(upload.result.delivery === "scheduled", "Audio registration did not schedule release");
  const scheduled = await json(["episode", "list", show, "--status", "scheduled", "--search", "SCHEDULED", "--limit", "1"]);
  requireResult(scheduled.data.episodes[0]?.episode_id === episode, "Reservation missing from list");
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
  const hidden = async () => !(await feed()).includes(guid) && (await get(audioUrl)).status === 404;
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
    const mp3 = await get(audioUrl);
    requireResult(mp3.ok && Buffer.from(await mp3.arrayBuffer()).equals(await Bun.file(audio).bytes()), "MP3 bytes differ");
    await json(["check", "--show", show, "--delivery"]);
  };
  await delivered();
  console.log("RSS, audio and Range passed. Feed observed", delay, "ms after release time");
  await json([...op("schedule"), "--at", future], 4);
  for (const verb of ["unpublish", "publish"]) {
    const args = [...op(verb), "--if-hash", (await info()).sha256];
    await json([...args, "--dry-run"]);
    await json(args);
    if (verb === "unpublish") await waitFor(hidden, "Withdrawal did not converge");
    else {
      await waitFor(async () => (await feed()).includes(guid), "Republished GUID missing");
      await delivered();
    }
  }
  console.log("Withdrawal and republication passed");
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
    await command(["bun", "run", "build:cli"], root, process.env);
    await run.create();
    console.log("Waiting for new workers.dev routes and service bindings");
    await Bun.sleep(60000);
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

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
