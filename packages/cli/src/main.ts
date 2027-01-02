import { registerRedirects } from "./redirect";
import {recoveryCommand} from "./restore";
import { registerCreateCommands } from "./create";
import { finishSubmission, localRecovery, printSubmission, registerManagement, printFailure } from "./management";
import { Command, CommanderError } from "commander";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { resolvePublicationTime, episodeSchema, parseToml, showIdPattern, showSchema } from "@podaerie/domain";
import { writeWorkspaceGuide } from "./agents";
import { writeWorkspaceGitignore } from "./gitignore";
import { abandonPendingOperation, assertNoPendingOperations, ensureEmptyStateFile, initWorkspace, newEpisode, newShow, readPendingOperation, RejectedReceiptCleanupError, removeRejectedReceipt, resolveShowId, savePendingOperation } from "./workspace";
import { credentialsDirectory, feedUrlFor, listSecretProfiles, promptSecret, readConfig, readSecrets, resolveDeliveryBase, resolveProfile, setConfigValue, setSecret } from "./config";
import { requireGuards, discoverShows, detail, fetchShows, fetchSnapshotPage, RejectedOperationError, submitOperation, UncertainOperationError, type SubmissionResult } from "./api";
import { type PreparedEpisode, prepareMetadataBatch, applyTimezoneNormalization, hasInterruptedReidentification, MetadataPreflightError, planMetadataPush, prepareTimezoneNormalization, pullShow, recoverReidentification, reidentifyEpisodeDraft, reidentifyShowDraft } from "./metadata";
import { deliveryCheck, pendingAdvice, CancelledOperation, changeDelivery, checkShows, confirmAction, deleteEntity, inventoryShows, recoverShow, uploadAudio, uploadCover } from "./operations";
import { cleanupShows } from "./cleanup";
import { importCommand } from "./import";
import { runDoctorCommand } from "./doctor";
import { runStatusCommand } from "./status";
import { runUpgradeCommand } from "./upgrade";
import { UsageError } from "./errors";
import { fileExists } from "./fs";
import { runSetup } from "./setup";
import { PODAERIE_VERSION } from "./version";

const program = new Command();
program.exitOverride();
program.name("podaerie").description("Manage and publish podcasts on Cloudflare").version(PODAERIE_VERSION);
program.hook("preAction", async (_command, action) => {
  if (["push", "recover-local", "check", "list", "setup"].includes(action.name()) || (action.parent === program && ["status", "doctor", "upgrade"].includes(action.name()))) return;
  if (!(await hasInterruptedReidentification(process.cwd()))) return;
  const message = "An ID change was interrupted; run podaerie operation recover-local before this command";
  const group = action.parent?.name();
  if (action.opts().json && (group === "show" || group === "episode") &&
      ["new", "create", "info", "update", "publish", "unpublish", "schedule"].includes(action.name())) {
    console.log(JSON.stringify({ version: 1, command: group + "." + action.name(), data: null,
      issues: [{ code: "local_recovery_required", message, path: "", severity: "error" }],
      next_action: "podaerie operation recover-local", exit_code: 1 }));
  } else if (action.opts().json) console.log(JSON.stringify({ version: 1, error: { message }, exit_code: 1 }));
  else console.error(message);
  throw new CommanderError(1, "podaerie.recoveryRequired", message);
});
program.command("import <rss-url> [target]").description("Prepare a local podcast import, upload it privately (import upload), or verify old vs. new RSS (import verify)")
  .option("--verbose", "print each import finding")
  .option("--timezone <zone>", "IANA timezone for Show and Episodes")
  .option("--max-download-bytes <bytes>", "combined download limit (default 64 GiB)")
  .option("--workspace <path>", "link non-secret installation settings from an existing configured workspace")
  .option("--show <show>", "show ID for import verify")
  .option("--old <path-or-url>", "old RSS path or URL for import verify")
  .option("--new <url>", "new PodAerie RSS URL for import verify")
  .option("--sample <count>", "number of enclosures for HTTP 206 Range checks (default 3, 0 to skip, or 'all')")
  .option("--json", "output a machine-readable report")
  .action(importCommand);
program.command("setup")
  .description("Provision or update a PodAerie installation on Cloudflare")
  .helpOption(false)
  .allowUnknownOption(true)
  .allowExcessArguments(true)
  .action(async () => {
    const setupIndex = process.argv.indexOf("setup", 2);
    const setupArgs = setupIndex >= 0 ? process.argv.slice(setupIndex + 1) : [];
    process.exitCode = await runSetup(setupArgs);
  });
program.command("init").description("Initialize a local workspace").action(async () => {
  await initWorkspace(process.cwd());
  await writeWorkspaceGuide(process.cwd());
  await writeWorkspaceGitignore(process.cwd());
  console.log("Initialized workspace.");
});
program.command("status")
  .description("Summarize workspace Shows, upcoming releases, local changes and pending operations")
  .option("--show <show>", "show ID; omit to inspect all Shows")
  .option("--local", "inspect local workspace state only without reading credentials or contacting Cloudflare")
  .option("--json", "output a machine-readable report")
  .action(async (options: { show?: string; local?: boolean; json?: boolean }) => {
    await runStatusCommand(process.cwd(), options);
  });
program.command("doctor")
  .description("Check local workspace setup, credentials, management API compatibility and read-only R2 access")
  .option("--json", "output a machine-readable report")
  .action(async (options: { json?: boolean }) => {
    await runDoctorCommand(process.cwd(), options);
  });
program.command("upgrade")
  .description("Check CLI/Worker/tool versions or safely update deployed Cloudflare Workers in place")
  .option("--check", "read-only version inspection without modifying Cloudflare or requiring cf")
  .option("--workspace <dir>", "workspace directory (defaults to current directory)")
  .option("--dry-run", "preview the Worker version transition and update plan without mutating Cloudflare")
  .option("--yes", "confirm Worker update without prompting (required in JSON mode)")
  .option("--skip-npm-check", "skip querying the npm registry for latest package versions")
  .option("--json", "output a machine-readable report")
  .action(async (options: { check?: boolean; workspace?: string; dryRun?: boolean; yes?: boolean; skipNpmCheck?: boolean; json?: boolean }) => {
    await runUpgradeCommand(options);
  });
const shows = program.command("show").description("Manage shows");
registerRedirects(shows);
shows.command("list").description("List shows discovered in the management bucket").option("--include-deleted", "include deleted shows").option("--json", "output a machine-readable result").action(async (options: { includeDeleted?: boolean; json?: boolean }) => {
  try {
  const root = process.cwd();
  const config = await readConfig(root), secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Management URL and token must be configured");
  const result = await fetchShows(config.management_url, secrets.admin_token);
  const deliveryBase = await resolveDeliveryBase(root, config);
  const listed = result.shows.filter(show => !show.deleted || options.includeDeleted).map(show => {
    const feedUrl = !show.deleted ? feedUrlFor(deliveryBase, show.show_id) : null;
    return feedUrl ? { ...show, feed_url: feedUrl } : show;
  });
  if (result.issues.length) process.exitCode = 1;
  if (options.json) console.log(JSON.stringify({ version: 1, shows: listed, issues: result.issues, incomplete: result.issues.length > 0, exit_code: process.exitCode ?? 0 }));
  else {
    for (const show of listed) {
      const suffix = "feed_url" in show && show.feed_url ? `  ${show.feed_url}` : "";
      console.log(`${show.show_id} revision=${show.revision}${show.deleted ? " deleted" : show.restore_hold ? " (restore hold)" : ""}${suffix}`);
    }
    for (const item of result.issues) console.error(`${item.path}: ${item.message}`);
    if (result.issues.length) console.error("Show listing is incomplete.");
  }
  } catch (error) {
    if (!options.json) throw error;
    process.exitCode = 1;
    console.log(JSON.stringify({ version: 1, shows: [], issues: [], incomplete: true, error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: 1 }));
  }
});
shows.command("new").description("Create a local show draft").option("--json").action(async (options: {json?: boolean}) => {
  const id = await newShow(process.cwd());
  if (options.json) console.log(JSON.stringify({ version: 1, command: "show.new", data: {show_id: id}, issues: [], next_action: null, exit_code: 0 }));
  else console.log(`Created ${id}/show.toml`);
});
shows.command("delete [show]").description("Delete a show and request withdrawal").option("--yes", "confirm deletion").option("--json", "output a machine-readable result").action(async (show: string | undefined, options: { yes?: boolean; json?: boolean }) => {
  await deleteEntity(process.cwd(), show, undefined, options.yes, options.json);
});
shows.command("upload-cover <arg1> [arg2]").description("Inspect and upload show artwork").option("--json", "output a machine-readable result").action(async (arg1: string, arg2: string | undefined, options: { json?: boolean }) => {
  if (arg2 === undefined && showIdPattern.test(arg1) && !(await fileExists(arg1))) {
    if (options.json) {
      process.exitCode = 2;
      console.log(JSON.stringify({ version: 1, show_id: arg1, episode_id: null, acceptance: "not_submitted", receipt_retained: false, error: { message: "Missing cover image path" }, exit_code: 2 }));
      return;
    }
    throw new UsageError("Missing cover image path");
  }
  const [show, path] = arg2 !== undefined ? [arg1, arg2] : [undefined, arg1];
  await uploadCover(process.cwd(), show, path, options.json);
});
const episodes = program.command("episode").description("Manage episodes");
registerManagement(shows, episodes);
registerCreateCommands(shows, episodes);
episodes.command("new [show]").description("Create a local episode draft").option("--json").action(async (explicitShow: string | undefined, options: {json?: boolean}) => {
  const show = await resolveShowId(process.cwd(), explicitShow);
  const id = await newEpisode(process.cwd(), show);
  if (options.json) console.log(JSON.stringify({ version: 1, command: "episode.new", data: {show_id: show, episode_id: id}, issues: [], next_action: null, exit_code: 0 }));
  else console.log(`Created ${show}/${id}/episode.toml`);
});
episodes.command("upload-cover <arg1> <arg2> [arg3]").option("--if-hash <sha256>").option("--json")
  .action(async (arg1: string, arg2: string, arg3: string | undefined, opts: {json?: boolean; ifHash?: string}) => {
    const [show, episode, path] = arg3 !== undefined ? [arg1, arg2, arg3] : [undefined, arg1, arg2];
    return uploadCover(process.cwd(), show, path, opts.json, episode, opts.ifHash);
  });
episodes.command("upload-audio <arg1> <arg2> [arg3]").description("Inspect and upload episode audio").option("--json", "output a machine-readable result").action(async (arg1: string, arg2: string, arg3: string | undefined, options: { json?: boolean }) => {
  const [show, episode, path] = arg3 !== undefined ? [arg1, arg2, arg3] : [undefined, arg1, arg2];
  await uploadAudio(process.cwd(), show, episode, path, options.json);
});
episodes.command("delete <arg1> [arg2]").description("Delete an episode and request withdrawal").option("--yes", "confirm deletion").option("--json", "output a machine-readable result").action(async (arg1: string, arg2: string | undefined, options: { yes?: boolean; json?: boolean }) => {
  const [show, episode] = arg2 !== undefined ? [arg1, arg2] : [undefined, arg1];
  await deleteEntity(process.cwd(), show, episode, options.yes, options.json);
});
program.command("config").description("Manage nonsecret workspace settings").command("set <key> <value>").action(async (key: string, value: string) => {
  await setConfigValue(process.cwd(), key, value);
  console.log(`Updated ${key}.`);
});
const auth = program.command("auth").description("Manage user credentials");
auth.command("set <name>").option("--profile <name>", "credential profile name (defaults to workspace profile or legacy top-level)").action(async (name: string, options: { profile?: string }) => {
  if (!["admin_token", "r2_access_key_id", "r2_secret_access_key"].includes(name)) throw new UsageError("Unknown credential name");
  let workspaceConfig;
  try { workspaceConfig = await readConfig(process.cwd()); } catch { workspaceConfig = undefined; }
  const profile = resolveProfile(workspaceConfig, process.env, options.profile);
  const value = await promptSecret(profile ? `${name} (${profile})` : name);
  await setSecret(credentialsDirectory(), name, value, profile);
  console.log(profile ? `Saved ${name} for profile ${profile}.` : `Saved ${name}.`);
});
auth.command("list").description("List configured credential profiles without displaying secret values").option("--json", "output a machine-readable result").action(async (options: { json?: boolean }) => {
  let workspaceConfig;
  try { workspaceConfig = await readConfig(process.cwd()); } catch { workspaceConfig = undefined; }
  const activeProfile = resolveProfile(workspaceConfig, process.env);
  const listed = await listSecretProfiles(credentialsDirectory());
  if (options.json) {
    console.log(JSON.stringify({ version: 1, active_profile: activeProfile ?? null, legacy: listed.legacy, profiles: listed.profiles, exit_code: 0 }));
    return;
  }
  if (!listed.legacy && !listed.profiles.length) {
    console.log("No saved credentials.");
    return;
  }
  if (listed.legacy) {
    console.log(`${activeProfile === undefined ? "* " : "  "}(default)  ${listed.legacy.join(", ")}`);
  }
  for (const profile of listed.profiles) {
    console.log(`${activeProfile === profile.name ? "* " : "  "}${profile.name}  ${profile.keys.join(", ")}`);
  }
});
program.command("pull").description("Fetch accepted TOML metadata without downloading media").option("--show <show>", "show ID; omit to discover shows").option("--json", "output a machine-readable result").action(async (options: { show?: string; json?: boolean }) => {
  const reports: Record<string, unknown>[] = [];
  try {
  if (options.show !== undefined && !showIdPattern.test(options.show)) throw new UsageError("Invalid show ID");
  const root = process.cwd();
  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Configure the management URL and token");
  if (options.show) await requireGuards(config.management_url,secrets.admin_token,options.show);
  {
    const shows = options.show ? [options.show] : await discoverShows(config.management_url,secrets.admin_token);
    if (!shows.length && !options.show) {
      await ensureEmptyStateFile(root);
    }
    let failures = 0;
    for (const showId of shows) {
      try {
        const result = await pullShow(root, showId, { getPage: cursor => fetchSnapshotPage(config.management_url!, secrets.admin_token!, showId, cursor) });
        reports.push({ show_id: showId, ...result });
        if (!options.json) {
          console.log(`Pulled ${showId}.`);
          for (const path of result.backups) console.log(`Preserved local edit: ${path}`);
          for (const path of result.tombstones) console.log(`Remote deletion; local file retained: ${showId}/${path}`);
        }
      } catch (error) {
        failures++;
        const message = error instanceof Error ? error.message : String(error);
        reports.push({ show_id: showId, error: { message } });
        if (!options.json) console.error(`${showId}: ${message}`);
      }
    }
    if (!shows.length && !options.json) console.log("No Shows found.");
    if (failures) { if (!options.json) console.error("Pull was incomplete; review the reported shows and retry."); process.exitCode = 1; }
  }
  if (options.json) console.log(JSON.stringify({ version: 1, shows: reports, exit_code: process.exitCode ?? 0 }));
  } catch (error) {
    if (!options.json) throw error;
    process.exitCode = error instanceof UsageError ? 2 : 1;
    console.log(JSON.stringify({ version: 1, shows: reports, error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: process.exitCode }));
  }
});
program.command("check").description("Inspect validation and delivery status without changing state").option("--show <show>", "show ID; omit to discover shows").option("--episode <episode>", "episode ID to verify in live delivery (requires --delivery)").option("--local", "validate the saved import offline").option("--verbose", "print individual import findings").option("--delivery", "probe the last advertised feed and audio range").option("--json", "output a machine-readable report").action(async (options: { show?: string; episode?: string; local?: boolean; verbose?: boolean; delivery?: boolean; json?: boolean }) => {
  if (options.local && options.episode === undefined) return importCommand(undefined, options);
  try { await checkShows(process.cwd(), options.show, options.delivery, options.json, options.episode, options.local); }
  catch (error) {
    if (!options.json) throw error;
    const code = error instanceof UsageError ? 2 : 1;
    const errorCode = error instanceof RejectedOperationError ? error.code : options.episode !== undefined && error instanceof UsageError ? "invalid_selector" : undefined;
    console.log(JSON.stringify({ version: 1, checks: [], ...(errorCode !== undefined ? { code: errorCode } : {}), error: error instanceof Error ? error.message : String(error), exit_code: code }));
    process.exitCode = code;
  }
});
program.command("inventory").description("Inspect source objects and register attributable versions").option("--show <show>", "show ID; omit to discover shows").option("--json", "output a machine-readable result").action(async (options: { show?: string; json?: boolean }) => {
  try { await inventoryShows(process.cwd(), options.show, options.json); }
  catch (error) { if (!options.json) throw error; process.exitCode = error instanceof UsageError ? 2 : 1; console.log(JSON.stringify({ version: 1, shows: [], error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: process.exitCode })); }
});
program.command("cleanup").description("Preview or remove old unreferenced private versions").requiredOption("--older-than <days>", "minimum age in full days").option("--show <show>", "show ID; omit to discover shows").option("--apply", "apply cleanup after confirmation").option("--yes", "confirm cleanup without a prompt").option("--json", "output a machine-readable result")
  .action(async (options: { olderThan: string; show?: string; apply?: boolean; yes?: boolean; json?: boolean }) => {
    if (!/^[1-9][0-9]*$/.test(options.olderThan)) {
      if (!options.json) throw new UsageError("--older-than must be a positive integer");
      process.exitCode = 2; console.log(JSON.stringify({ version: 1, error: { message: "--older-than must be a positive integer" }, exit_code: 2 })); return;
    }
    await cleanupShows(process.cwd(), Number(options.olderThan), options.show, options.apply, options.yes, options.json);
  });
program.command("restore [show]").description("Inspect, start or undo SQLite point-in-time recovery").option("--time <iso>").option("--bookmark <bookmark>").option("--get-bookmark").option("--status").option("--cancel").option("--undo").option("--yes").option("--json").action((show,options)=>recoveryCommand(show,"restore",options));
program.command("restore-resume [show]").description("Verify and rebuild after a rewind").option("--yes").option("--json").action((show,options)=>recoveryCommand(show,"restore-resume",options));
program.command("recover [show]").description("Retry delivery from current intent").option("--episode <episode>").option("--rebuild","Clear and rebuild all public media").option("--yes").option("--json").action(async (show:string|undefined,options:{episode?:string;rebuild?:boolean;json?:boolean;yes?:boolean})=>{
  if(options.rebuild && options.episode) throw new UsageError("Choose --rebuild or --episode");
  if(options.rebuild) return recoveryCommand(show,"recover",options);
  await recoverShow(process.cwd(), show, options.episode, options.json);
});
const delivery = program.command("delivery").description("Manage per-show delivery origins");
delivery.command("migrate [show]").requiredOption("--to <origin>", "configured HTTPS delivery origin").option("--yes", "confirm migration without a prompt").option("--json", "output a machine-readable result")
  .action(async (show: string | undefined, options: { to: string; yes?: boolean; json?: boolean }) => changeDelivery(process.cwd(), show, options.to, options.yes, options.json));
delivery.command("rollback [show]").option("--yes", "confirm rollback without a prompt").option("--json", "output a machine-readable result")
  .action(async (show: string | undefined, options: { yes?: boolean; json?: boolean }) => changeDelivery(process.cwd(), show, undefined, options.yes, options.json));
program.command("push").description("Upload changed TOML metadata").option("--show <show>", "show ID").option("--yes", "confirm a show stop").option("--force", "withdraw published Episodes moved into the future").option("--json", "output a machine-readable result").action(async (options: { show?: string; force?: boolean; yes?: boolean; json?: boolean }) => {
  const reports: Record<string, unknown>[] = [], normalizations: { path: string; timezone: string; backup: string | null }[] = [], idChanges: { show_id: string; old_episode_id: string; new_episode_id: string; backup: string }[] = [];
  const showIdChanges: { old_show_id: string; new_show_id: string; backups: string[] }[] = [];
  const log = (message: string) => { if (!options.json) console.log(message); };
  const report = (message: string) => { if (!options.json) console.error(message); };
  try {
  const root = process.cwd();
  const recovered = await recoverReidentification(root);
  if (recovered) {
    if (options.show === recovered.newId) options.show = recovered.oldId;
    log(`Restored interrupted ID change ${recovered.newId} to ${recovered.oldId}.`);
  }
  // Preflight all target TOML before uploading anything.
  const plans = await planMetadataPush(root, options.show);
  await assertNoPendingOperations(root, plans.filter(plan => plan.show || plan.episodes.length).map(plan => plan.showId));
  const config = await readConfig(root);
  const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
  if (!config.management_url || !secrets.admin_token) throw new Error("Configure the management URL and token");
  await requireGuards(config.management_url,secrets.admin_token);
  let failures = 0;
  {
    const preparedPlans = [];
    for (const plan of plans) {
      if (!plan.show && !plan.episodes.length) continue;
      const previous = plan.baseline?.files["show.toml"];
      if (plan.baseline && !previous) throw new Error(`${plan.showId}: previous show metadata is unavailable; pull before updating`);
      let showSource = plan.showSource?.bytes;
      if (!showSource && previous) showSource = Buffer.from((await detail(config.management_url,secrets.admin_token,plan.showId)).toml);
      if (!showSource) throw new Error(`${plan.showId}: show metadata is unavailable`);
      const show = showSchema.parse(parseToml(new TextDecoder("utf-8", { fatal: true }).decode(showSource)));
      let confirmed = false;
      if (plan.show && previous && show.publish !== true) {
        const oldShow = await detail(config.management_url,secrets.admin_token,plan.showId);
        if (oldShow.publish === true) {
          if (options.yes) confirmed = true;
          else {
            if (options.json || !process.stdin.isTTY || !process.stdout.isTTY) throw new CancelledOperation("Stopping a show requires confirmation; pass --yes in noninteractive mode");
            const prompt = createInterface({ input: process.stdin, output: process.stdout });
            try { confirmed = /^(?:y|yes)$/i.test((await prompt.question(`Stop show ${plan.showId}? [y/N] `)).trim()); }
            finally { prompt.close(); }
            if (!confirmed) throw new CancelledOperation("Show stop cancelled");
          }
        }
      }
      const episodes: PreparedEpisode[] = [];
      for (const file of plan.episodes) {
        const baseline = plan.baseline?.files[`${file.episodeId}/episode.toml`];
        let priorEpisode: ReturnType<typeof episodeSchema.parse> | undefined;
        let previousTimezone: string | undefined;
        if (baseline) {
          const old = await detail(config.management_url,secrets.admin_token,plan.showId,file.episodeId);
          priorEpisode = episodeSchema.parse(parseToml(old.toml));
          previousTimezone = priorEpisode.timezone;
        }
        const preview = prepareTimezoneNormalization(file.bytes, baseline ? undefined : show.timezone, previousTimezone);
        const next = episodeSchema.parse(parseToml(new TextDecoder().decode(preview.normalized)));
        let at: number | null = null;
        if (priorEpisode && next.publish && next.published_at && (next.timezone ?? show.timezone) &&
          (!priorEpisode.publish || String(next.published_at) !== String(priorEpisode.published_at) || next.timezone !== priorEpisode.timezone)) {
          try {
            const time = resolvePublicationTime(next.published_at, next.timezone ?? show.timezone!);
            if (time > Date.now()) at = time;
          } catch { /* Preserve invalid drafts for the Worker's readiness report. */ }
        }
        episodes.push({ file, baseline, preview, at });
      }
      const prepare = () => prepareMetadataBatch(plan, episodes, confirmed, !!options.force);
      preparedPlans.push({ plan, episodes, prepare, operation: prepare() });
    }
    // Normalization can rewrite comments/formatting; preserve every original before upload.
    for (const prepared of preparedPlans) for (const episode of prepared.episodes) {
      if (!episode.preview.insertedTimezone) continue;
      log(`Adding timezone ${episode.preview.insertedTimezone} to ${episode.file.path}; TOML formatting and comments may change.`);
      const backup = await applyTimezoneNormalization(episode.file.path, episode.preview);
      normalizations.push({ path: episode.file.path, timezone: episode.preview.insertedTimezone, backup });
      if (backup) log(`Preserved original: ${backup}`);
    }
    for (let index = 0; index < preparedPlans.length; index++) {
      const prepared = preparedPlans[index]!;
      const { plan, episodes, operation } = prepared;
      const operationId = operation.operation_id;
      let result: SubmissionResult | undefined, receiptSaved = false;
      try {
        const receipt = await savePendingOperation(root, plan.showId, operation);
        receiptSaved = true;
        try { result = await submitOperation(config.management_url, secrets.admin_token, plan.showId, operation); }
        catch (error) {
          if (error instanceof RejectedOperationError) { await removeRejectedReceipt(root, operationId, error); receiptSaved = false; }
          else report(`Retained operation ${operationId}; use podaerie operation retry ${operationId}.`);
          throw error;
        }
        const local = await finishSubmission(root, config.management_url, secrets.admin_token, receipt, result);
        receiptSaved = local.receipt_retained;
        const { issue, baseline_updated: baselineUpdated } = local;
        reports.push({ show_id: plan.showId, result, baseline_updated: baselineUpdated,
          ...(issue ? { operation_id: operationId, acceptance: result.acceptance, receipt_retained: true, error: issue, next_action: localRecovery(result) }
            : result.acceptance !== "unchanged" && result.delivery === "pending" ? { next_action: deliveryCheck(plan.showId) } : {}) });
        if (issue || result.acceptance === "unchanged") {
          if (!options.json) printSubmission(result, local);
          if (issue) { failures++; process.exitCode = Math.max(Number(process.exitCode ?? 0), 1); }
          continue;
        }
        log(`Saved ${plan.showId} at revision ${result.accepted_revision}; delivery: ${result.delivery}.`);
        if (result.delivery === "pending") log(pendingAdvice(plan.showId));
        if (!baselineUpdated) log("Local metadata baseline is older; run pull before editing or pushing.");
        for (const issue of result.validation_issues) report(`${issue.path}: ${issue.message}`);
        if (result.validation_issues.some(issue => issue.severity === "error")) { failures++; process.exitCode = Math.max(Number(process.exitCode ?? 0), 2); }
        else if (result.delivery === "blocked" || result.delivery === "failed" || result.delivery === "pending") { failures++; process.exitCode = Math.max(Number(process.exitCode ?? 0), 1); }
      } catch (error) {
        if (error instanceof RejectedOperationError && error.status === 409 && (error.code === "revision_conflict" || (error.code==="identity_conflict" && error.path==="show.id")) && error.operationMatched && !receiptSaved && !plan.baseline && plan.show && showIdChanges.length < 10) {
          // A revision conflict alone is not an ID collision. Confirm that the
          // target Show exists before moving any local draft.
          const snapshot = await detail(config.management_url,secrets.admin_token,plan.showId);
          if (snapshot.revision > 0) {
            const oldId = plan.showId;
            const changed = await reidentifyShowDraft(root, oldId, plan.show.bytes, episodes.map(episode => ({ episodeId: episode.file.episodeId!, bytes: episode.preview.normalized })));
            plan.showId = changed.showId;
            plan.show = { ...plan.show, showId: changed.showId, path: join(root, changed.showId, "show.toml"), bytes: changed.show };
            plan.showSource = plan.show;
            for (const episode of episodes) {
              const value = changed.episodes.find(item => item.episodeId === episode.file.episodeId)!;
              episode.file = { ...episode.file, showId: changed.showId, path: join(root, changed.showId, value.episodeId, "episode.toml"), bytes: value.bytes };
              episode.preview = { original: value.bytes, normalized: value.bytes, insertedTimezone: null };
            }
            showIdChanges.push({ old_show_id: oldId, new_show_id: changed.showId, backups: changed.backups });
            log(`Show ID ${oldId} was already in use; created ${changed.showId}. Original TOML files were backed up.`);
            preparedPlans.splice(index + 1, 0, { ...prepared, operation: prepared.prepare() });
            continue;
          }
        }
        const match = error instanceof RejectedOperationError && error.status === 409 && error.code === "identity_conflict" && error.operationMatched && !receiptSaved
          ? /^episodes\.(e-[0-9abcdefghjkmnpqrstvwxyz]{8})\.id$/.exec(error.path) : null;
        const conflicted = match ? episodes.find(episode => !episode.baseline && episode.file.episodeId === match[1]) : undefined;
        if (conflicted && idChanges.filter(change => change.show_id === plan.showId).length < 10) {
          const oldId = conflicted.file.episodeId!;
          const changed = await reidentifyEpisodeDraft(root, plan.showId, oldId, conflicted.preview.normalized);
          conflicted.file = { ...conflicted.file, path: changed.path, episodeId: changed.episodeId, bytes: changed.bytes };
          conflicted.preview = { original: changed.bytes, normalized: changed.bytes, insertedTimezone: null };
          idChanges.push({ show_id: plan.showId, old_episode_id: oldId, new_episode_id: changed.episodeId, backup: changed.backup });
          log(`Episode ID ${oldId} was already in use; created ${changed.episodeId}. Original TOML: ${changed.backup}`);
          preparedPlans.splice(index + 1, 0, { ...prepared, operation: prepared.prepare() });
          continue;
        }
        failures++;
        const message = error instanceof Error ? error.message : String(error);
        const rejection = error instanceof RejectedReceiptCleanupError ? error.rejection : error instanceof RejectedOperationError ? error : undefined;
        reports.push({ show_id: plan.showId, ...(receiptSaved || result || rejection ? { operation_id: operationId } : {}), ...(result ? { result } : {}),
          acceptance: result?.acceptance ?? (rejection ? "rejected" : error instanceof UncertainOperationError ? "unknown" : "not_submitted"),
          receipt_retained: receiptSaved, error: { message, ...(rejection ? { code: rejection.code, status: rejection.status, ...(rejection.path ? { path: rejection.path } : {}) } : {}) } });
        report(`${plan.showId}: ${message}`);
        const code = error instanceof UsageError ? 2 : error instanceof RejectedOperationError ? error.code === "confirmation_required" ? 4 : error.status === 409 ? 3 : [400, 413].includes(error.status) ? 2 : 1 : 1;
        process.exitCode = Math.max(Number(process.exitCode ?? 0), code);
      }
    }
    if (!preparedPlans.length) log("No changed metadata.");
    if (failures) report("Push was incomplete; review the reported shows.");
  }
  if (options.json) console.log(JSON.stringify({ version: 1, shows: reports, normalizations, id_changes: idChanges, show_id_changes: showIdChanges, exit_code: Number(process.exitCode ?? 0) }));
  } catch (error) {
    if (!options.json) throw error;
    const code = error instanceof CancelledOperation ? 4 : error instanceof MetadataPreflightError || error instanceof UsageError ? 2 : 1;
    process.exitCode = code;
    console.log(JSON.stringify({ version: 1, shows: reports, normalizations, id_changes: idChanges, show_id_changes: showIdChanges, error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: code }));
  }
});
const operations = program.command("operation").description("Manage uncertain operations");
operations.command("recover-local").description("Restore a local ID change interrupted before completion").option("--json", "output a machine-readable result").action(async (options: { json?: boolean }) => {
  try {
    const recovered = await recoverReidentification(process.cwd());
    if (options.json) console.log(JSON.stringify({ version: 1, recovered, exit_code: 0 }));
    else if (recovered) console.log(`Restored interrupted ID change ${recovered.newId} to ${recovered.oldId}.`);
    else console.log("No interrupted ID change.");
  } catch (error) {
    if (!options.json) throw error;
    process.exitCode = 1;
    console.log(JSON.stringify({ version: 1, recovered: null, error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: 1 }));
  }
});
operations.command("retry <operation-id>").description("Replay a saved operation exactly").option("--json", "output a machine-readable result").action(async (operationId: string, options: { json?: boolean }) => {
  let result: SubmissionResult | undefined;
  let showId: string | undefined;
  let receiptSaved = false;
  try {
    const root = process.cwd();
    const receipt = await readPendingOperation(root, operationId);
    receiptSaved = true;
    showId = receipt.show_id;
    const config = await readConfig(root);
    const secrets = await readSecrets(credentialsDirectory());
    if (!config.management_url || !secrets.admin_token) throw new Error("Management URL and token must be configured");
    await requireGuards(config.management_url,secrets.admin_token,receipt.show_id);
    result = await submitOperation(config.management_url, secrets.admin_token, receipt.show_id, receipt.operation, undefined, true);
    const local = await finishSubmission(root, config.management_url, secrets.admin_token, receipt, result);
    const { local_refresh, baseline_updated, receipt_retained, issue } = local;
    receiptSaved = receipt_retained;
    if (issue) process.exitCode = 1;
    else if (result.acceptance !== "unchanged") {
      if (result.validation_issues.some(issue => issue.severity === "error")) process.exitCode = 2;
      else if (result.delivery === "failed" || result.delivery === "pending" || (result.delivery === "blocked")) process.exitCode = 1;
    }
    const next_action = issue ? localRecovery(result) :
      result.acceptance !== "unchanged" && result.delivery === "pending" ? deliveryCheck(showId) : local_refresh === "skipped" ? `podaerie pull --show ${showId}` : null;
    if (options.json) console.log(JSON.stringify({ version: 1, show_id: showId, operation_id: operationId, result, local_refresh, baseline_updated,
      receipt_retained, next_action, ...(issue ? { acceptance: result.acceptance, error: issue } : {}), exit_code: process.exitCode ?? 0 }));
    else {
      printSubmission(result, local);
      if (!issue && result.acceptance !== "unchanged") {
        if (result.delivery === "pending") console.log(pendingAdvice(showId));
        if (!baseline_updated && local_refresh !== "absent") console.log("Local metadata baseline is older; run pull before editing or pushing.");
      }
    }
  } catch (error) {
    if (error instanceof RejectedOperationError && error.operationMatched && receiptSaved) {
      try { await removeRejectedReceipt(process.cwd(), operationId, error); receiptSaved = false; }
      catch (cleanupError) { error = cleanupError; }
    }
    if (!options.json) throw error;
    const rejection = error instanceof RejectedReceiptCleanupError ? error.rejection : error instanceof RejectedOperationError ? error : undefined;
    const code = error instanceof UsageError ? 2 : error instanceof RejectedOperationError ? error.code === "confirmation_required" ? 4 : error.status === 409 ? 3 : [400, 413].includes(error.status) ? 2 : 1 : 1;
    console.log(JSON.stringify({ version: 1, show_id: showId ?? null, operation_id: operationId, ...(result ? { result } : {}),
      acceptance: result?.acceptance ?? (rejection ? "rejected" : error instanceof UncertainOperationError ? "unknown" : "not_submitted"),
      receipt_retained: receiptSaved, error: { message: error instanceof Error ? error.message : String(error), ...(rejection ? { code: rejection.code, status: rejection.status, ...(rejection.path ? { path: rejection.path } : {}) } : {}) }, exit_code: code }));
    process.exitCode = code;
  }
});

operations.command("abandon <operation-id>").description("Stop retrying an uncertain operation and keep its local record").option("--yes", "confirm without a prompt").option("--json", "output a machine-readable result").action(async (operationId: string, options: { yes?: boolean; json?: boolean }) => {
  let showId: string | undefined;
  try {
    const root = process.cwd();
    const receipt = await readPendingOperation(root, operationId);
    showId = receipt.show_id;
    if (options.json && !options.yes) throw new CancelledOperation("Abandoning an operation requires --yes in JSON mode");
    await confirmAction(`Stop retrying operation ${operationId}? It may already have been accepted`, options.yes);
    await abandonPendingOperation(root, operationId);
    if (options.json) console.log(JSON.stringify({ version: 1, operation_id: operationId, show_id: showId, abandoned: true, exit_code: 0 }));
    else console.log(`Stopped retrying ${operationId}; its local record is in .podaerie/abandoned/. Run podaerie pull --show ${showId} to refresh the remote state.`);
  } catch (error) {
    if (!options.json) throw error;
    const code = error instanceof CancelledOperation ? 4 : error instanceof UsageError ? 2 : 1;
    process.exitCode = code;
    console.log(JSON.stringify({ version: 1, operation_id: operationId, show_id: showId ?? null, abandoned: false, error: { code: error instanceof RejectedOperationError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) }, exit_code: code }));
  }
});

try { await program.parseAsync(); }
catch (error) {
  if (process.argv.includes("--json") && !(error instanceof CommanderError && (error.exitCode === 0 || error.code === "podaerie.recoveryRequired"))) {
    printFailure(process.argv.slice(2, 4).join("."), error instanceof CommanderError ? new UsageError(error.message) : error, true);
  }
  else if (error instanceof CommanderError) process.exitCode = error.code === "podaerie.recoveryRequired" ? 1 : error.exitCode === 0 ? 0 : 2;
  else { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = error instanceof CancelledOperation ? 4 : error instanceof MetadataPreflightError || error instanceof UsageError ? 2 : error instanceof RejectedOperationError && error.status === 409 ? 3 : 1; }
}
