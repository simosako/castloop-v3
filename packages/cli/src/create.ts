import type { Command } from "commander";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import {
  MANAGEMENT_PROTOCOL,
  checkEpisodeReadiness,
  checkShowReadiness,
  episodeIdPattern,
  episodeSchema,
  newGuid,
  newId,
  parseToml,
  showIdPattern,
  showSchema,
  stringifyToml,
  Temporal,
  type MutationV4 as Operation,
} from "@podaerie/domain";
import {
  detail,
  RejectedOperationError,
  requireGuards,
  submitOperation,
  type OperationResponse,
} from "./api";
import { credentialsDirectory, feedUrlFor, readConfig, readSecrets, resolveDeliveryBase } from "./config";
import { UsageError } from "./errors";
import { finishSubmission, printFailure } from "./management";
import { inspectAudio, inspectCover } from "./media";
import { recordAcceptedOperation } from "./metadata";
import { stageAudio } from "./operations";
import { createR2Client, putR2Cover } from "./r2";
import {
  assertNoPendingOperations,
  removePendingOperation,
  removeRejectedReceipt,
  reservedDraftIds,
  resolveShowId,
  savePendingOperation,
} from "./workspace";

export interface ShowCreateOptions {
  title?: string;
  description?: string;
  descriptionFile?: string;
  website?: string;
  language?: string;
  author?: string;
  category?: string[];
  explicit?: string;
  timezone?: string;
  type?: string;
  ownerName?: string;
  ownerEmail?: string;
  copyright?: string;
  cover?: string;
  json?: boolean;
}

export interface EpisodeCreateOptions {
  title?: string;
  description?: string;
  descriptionFile?: string;
  audio?: string;
  cover?: string;
  author?: string;
  explicit?: string;
  episodeNumber?: string;
  seasonNumber?: string;
  episodeType?: string;
  website?: string;
  timezone?: string;
  at?: string;
  json?: boolean;
}

export interface PromptIO {
  ask(question: string, defaultValue?: string): Promise<string>;
  close(): void;
}

function createTtyPrompt(): PromptIO | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return {
    async ask(question: string, defaultValue?: string): Promise<string> {
      const suffix = defaultValue !== undefined && defaultValue !== "" ? ` [${defaultValue}]` : "";
      const answer = (await rl.question(`${question}${suffix}: `)).trim();
      return answer || defaultValue || "";
    },
    close() { rl.close(); },
  };
}

function parseBoolOption(value: string | undefined, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["true", "yes", "1"].includes(normalized)) return true;
  if (["false", "no", "0"].includes(normalized)) return false;
  throw new UsageError(`${label} must be true or false`);
}

function parsePositiveInt(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value)) throw new UsageError(`${label} must be a positive integer`);
  return Number(value);
}

function parseCategorySpec(raw: string): { name: string; subcategory?: string } {
  const index = raw.indexOf(":");
  if (index === -1) return { name: raw.trim() };
  const name = raw.slice(0, index).trim();
  const subcategory = raw.slice(index + 1).trim();
  return subcategory ? { name, subcategory } : { name };
}

function parseDateTime(value: string): Temporal.PlainDateTime | Temporal.ZonedDateTime {
  if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)?$/.test(value)) {
    throw new UsageError("Use an ISO date and time, optionally with a UTC offset");
  }
  const normalized = value.replace(" ", "T").replace(/(T\d\d:\d\d)(?=Z|[+-]|$)/, "$1:00");
  try { return parseToml("at = " + normalized).at as Temporal.PlainDateTime | Temporal.ZonedDateTime; }
  catch { throw new UsageError("Invalid publication date or time"); }
}

async function resolveDescription(opts: { description?: string; descriptionFile?: string }): Promise<string | undefined> {
  if (opts.descriptionFile !== undefined) {
    if (opts.description !== undefined) throw new UsageError("Choose --description or --description-file");
    return opts.descriptionFile === "-" ? text(process.stdin) : readFile(opts.descriptionFile, "utf8");
  }
  return opts.description;
}

async function allocateShowDir(root: string): Promise<string> {
  const reserved = await reservedDraftIds(root);
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = newId("show");
    if (!showIdPattern.test(id) || reserved.has(id)) continue;
    try { await mkdir(join(root, id)); return id; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
  }
  throw new Error("Could not allocate an unused show ID");
}

async function allocateEpisodeDir(root: string, showId: string): Promise<string> {
  const reserved = await reservedDraftIds(root, showId);
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = newId("episode");
    if (!episodeIdPattern.test(id) || reserved.has(id)) continue;
    try { await mkdir(join(root, showId, id), { recursive: true }); return id; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
  }
  throw new Error("Could not allocate an unused episode ID");
}

function unexpectedIssues(
  issues: OperationResponse["validation_issues"],
  isExpected: (issue: { code: string; path: string }) => boolean,
) {
  return issues.filter(issue => issue.severity === "error" && !isExpected(issue));
}

export async function createShowWorkflow(root: string, opts: ShowCreateOptions, customPrompt?: PromptIO | null): Promise<void> {
  const json = !!opts.json;
  let pendingOp: string | undefined;
  const prompt = customPrompt !== undefined ? customPrompt : (json ? null : createTtyPrompt());
  try {
    const config = await readConfig(root);
    const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
    if (!config.management_url || !config.account_id || !config.management_bucket ||
        !secrets.admin_token || !secrets.r2_access_key_id || !secrets.r2_secret_access_key) {
      throw new Error("Management URL, account ID, bucket and credentials must be configured");
    }
    const origin = config.management_url;
    const token = secrets.admin_token;

    let title = opts.title;
    let description = await resolveDescription(opts);
    let website = opts.website;
    let language = opts.language;
    let author = opts.author;
    let categories = (opts.category ?? []).map(parseCategorySpec);
    let timezone = opts.timezone;
    let explicit = parseBoolOption(opts.explicit, "--explicit");
    let type = opts.type;
    let ownerName = opts.ownerName;
    let ownerEmail = opts.ownerEmail;
    let copyright = opts.copyright;
    let coverPath = opts.cover;

    if (prompt) {
      if (!title) title = await prompt.ask("Show title");
      if (!description) description = await prompt.ask("Show description");
      if (!website) website = await prompt.ask("Website URL (https://...)");
      if (!language) language = await prompt.ask("Language (BCP 47)", "ja");
      if (author === undefined) {
        const entered = await prompt.ask("Author (optional)", "");
        if (entered) author = entered;
      }
      if (!categories.length) {
        const entered = await prompt.ask("Apple Podcast category (Name or Name:Subcategory)", "Technology");
        if (entered) categories = [parseCategorySpec(entered)];
      }
      if (!timezone) timezone = await prompt.ask("IANA timezone", "Asia/Tokyo");
      if (explicit === undefined) {
        const entered = await prompt.ask("Explicit content? (true/false)", "false");
        explicit = parseBoolOption(entered, "explicit") ?? false;
      }
      if (!type) type = await prompt.ask("Show type (episodic/serial)", "episodic");
      if (!coverPath) coverPath = await prompt.ask("Cover image path (1400-3000px square JPEG/PNG)");
    }

    if (explicit === undefined) explicit = false;
    if (!type) type = "episodic";
    if (type !== "episodic" && type !== "serial") throw new UsageError("--type must be episodic or serial");
    if (!coverPath) throw new UsageError("--cover <path> is required");

    // Validate cover and metadata locally BEFORE creating any directory or touching remote.
    const inspectedCover = await inspectCover(coverPath);
    const coverBytes = await readFile(coverPath);
    if (coverBytes.length !== inspectedCover.size || createHash("sha256").update(coverBytes).digest("hex") !== inspectedCover.sha256) {
      throw new Error("Cover changed after inspection; retry");
    }
    const artwork = inspectedCover.mime === "image/png" ? "cover.png" : "cover.jpg";

    const buildRecord = (id: string) => {
      const record: Record<string, unknown> = {
        schema_version: 1,
        id,
        publish: false,
        title: title ?? "",
        description: description ?? "",
        website: website ?? "",
        language: language ?? "",
        artwork,
        categories,
        explicit,
        timezone: timezone ?? "",
        type,
      };
      if (author) record.author = author;
      if (copyright) record.copyright = copyright;
      if (ownerName || ownerEmail) {
        const admin: Record<string, string> = {};
        if (ownerName) admin.name = ownerName;
        if (ownerEmail) admin.email = ownerEmail;
        record.admin = admin;
      }
      return record;
    };

    const previewShow = showSchema.parse(buildRecord("s-00000000"));
    const readiness = checkShowReadiness(previewShow, inspectedCover);
    if (readiness.length) {
      throw new UsageError(`Show validation failed:\n${readiness.map(i => `  ${i.path}: ${i.message}`).join("\n")}`);
    }

    await requireGuards(origin, token);
    let showId = await allocateShowDir(root);
    let toml = stringifyToml(buildRecord(showId));
    await writeFile(join(root, showId, "show.toml"), toml, { flag: "wx" });

    let metaResult: OperationResponse | undefined;
    for (let attempt = 0; attempt < 10; attempt++) {
      const opId = crypto.randomUUID();
      const op: Operation = {
        protocol_version: MANAGEMENT_PROTOCOL,
        operation_id: opId,
        expected_revision: 0,
        action: "metadata.batch",
        payload: { show: { mode: "create", toml }, episodes: [] },
      };
      await savePendingOperation(root, showId, op);
      pendingOp = opId;
      try {
        const submitted = await submitOperation(origin, token, showId, op);
        if (submitted.acceptance === "unchanged") throw new Error("Unexpected unchanged response during show creation");
        metaResult = submitted;
        await recordAcceptedOperation(root, showId, op, metaResult.accepted_revision, metaResult.targets);
        await removePendingOperation(root, opId);
        pendingOp = undefined;
        break;
      } catch (error) {
        if (error instanceof RejectedOperationError) {
          await removeRejectedReceipt(root, opId, error);
          pendingOp = undefined;
          if (error.status === 409 && (error.code === "revision_conflict" || (error.code === "identity_conflict" && error.path === "show.id"))) {
            await rm(join(root, showId), { recursive: true, force: true }).catch(() => {});
            const nextId = await allocateShowDir(root);
            showId = nextId;
            toml = stringifyToml(buildRecord(showId));
            await writeFile(join(root, showId, "show.toml"), toml, { flag: "wx" });
            continue;
          }
        }
        throw error;
      }
    }
    if (!metaResult) throw new Error("Could not allocate an unused remote show ID");

    // Absorb expected intermediate missing-cover diagnostic; fail on any other error.
    const unexpectedMeta = unexpectedIssues(
      metaResult.validation_issues,
      issue => issue.code === "show_cover_missing" && issue.path === "show.artwork",
    );
    if (unexpectedMeta.length) {
      throw new UsageError(
        `Show ${showId} was created with unexpected metadata errors: ${unexpectedMeta.map(i => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }

    // Upload cover artwork immediately so the Show finishes ready (unpublished) with exit code 0.
    const client = createR2Client({
      accountId: config.account_id,
      bucket: config.management_bucket,
      endpoint: config.r2_endpoint,
      accessKeyId: secrets.r2_access_key_id,
      secretAccessKey: secrets.r2_secret_access_key,
    });
    let coverResult: OperationResponse;
    try {
      const coverOpId = crypto.randomUUID();
      const ref = await putR2Cover(client, config.management_bucket, `${showId}/_versions/${coverOpId}/${artwork}`, coverBytes, inspectedCover.mime);
      const coverOp: Operation = {
        protocol_version: MANAGEMENT_PROTOCOL,
        operation_id: coverOpId,
        expected_revision: metaResult.accepted_revision,
        action: "cover.set",
        payload: {
          logical_name: artwork,
          cover: { ...ref, sha256: ref.sha256! },
          facts: { mime: inspectedCover.mime, width: inspectedCover.width, height: inspectedCover.height, color: "rgb", alpha: false },
        },
      };
      await savePendingOperation(root, showId, coverOp);
      pendingOp = coverOpId;
      try {
        coverResult = await submitOperation(origin, token, showId, coverOp);
      } catch (error) {
        if (error instanceof RejectedOperationError) {
          await removeRejectedReceipt(root, coverOpId, error);
          pendingOp = undefined;
        }
        throw new Error(
          `Show ${showId} metadata was created, but cover upload failed (${error instanceof Error ? error.message : String(error)}). Resume with: podaerie show upload-cover ${showId} ${coverPath}`,
        );
      }
      await recordAcceptedOperation(root, showId, coverOp, coverResult.accepted_revision);
      await removePendingOperation(root, coverOpId);
      pendingOp = undefined;
    } finally {
      client.destroy();
    }

    const remainingErrors = coverResult.validation_issues.filter(i => i.severity === "error");
    const exitCode = remainingErrors.length ? 2 : ["failed", "blocked", "pending"].includes(coverResult.delivery) ? 1 : 0;
    const feedUrl = feedUrlFor(await resolveDeliveryBase(root, config), showId);
    const nextAction = `podaerie show publish ${showId}`;
    process.exitCode = exitCode;
    if (json) {
      console.log(JSON.stringify({
        version: 1,
        command: "show.create",
        data: {
          show_id: showId,
          revision: coverResult.accepted_revision,
          publish: false,
          path: `${showId}/show.toml`,
          delivery: coverResult.delivery,
          ...(feedUrl ? { feed_url: feedUrl } : {}),
        },
        issues: coverResult.validation_issues,
        next_action: nextAction,
        exit_code: exitCode,
      }));
    } else {
      console.log(`Created show ${showId} at revision ${coverResult.accepted_revision} (unpublished).`);
      console.log(`Local file: ${showId}/show.toml`);
      if (feedUrl) console.log(`Feed URL (once published): ${feedUrl}`);
      for (const issue of coverResult.validation_issues) console.error(`${issue.path}: ${issue.message}`);
      console.log(`Next: podaerie episode create ${showId} ... or ${nextAction}`);
    }
  } catch (error) {
    printFailure("show.create", error, json, pendingOp);
  } finally {
    prompt?.close();
  }
}

export async function createEpisodeWorkflow(root: string, explicitShow: string | undefined, opts: EpisodeCreateOptions, customPrompt?: PromptIO | null): Promise<void> {
  const json = !!opts.json;
  let pendingOp: string | undefined;
  const prompt = customPrompt !== undefined ? customPrompt : (json ? null : createTtyPrompt());
  try {
    const showId = await resolveShowId(root, explicitShow);
    const config = await readConfig(root);
    const secrets = await readSecrets(credentialsDirectory(), process.env, config.profile);
    if (!config.management_url || !config.account_id || !config.management_bucket ||
        !secrets.admin_token || !secrets.r2_access_key_id || !secrets.r2_secret_access_key) {
      throw new Error("Management URL, account ID, bucket and credentials must be configured");
    }
    const origin = config.management_url;
    const token = secrets.admin_token;

    let title = opts.title;
    let description = await resolveDescription(opts);
    let audioPath = opts.audio;
    const coverPath = opts.cover;
    const author = opts.author;
    const explicit = parseBoolOption(opts.explicit, "--explicit");
    const episodeNumber = parsePositiveInt(opts.episodeNumber, "--episode-number");
    const seasonNumber = parsePositiveInt(opts.seasonNumber, "--season-number");
    const episodeType = opts.episodeType ?? "full";
    const website = opts.website;
    const publishedAt = opts.at ? parseDateTime(opts.at) : undefined;

    if (prompt) {
      if (!title) title = await prompt.ask("Episode title");
      if (!description) description = await prompt.ask("Episode description");
      if (!audioPath) audioPath = await prompt.ask("Audio file path (MP3, M4A, or AAC)");
    }

    if (!["full", "bonus", "trailer"].includes(episodeType)) throw new UsageError("--episode-type must be full, bonus, or trailer");
    if (!audioPath) throw new UsageError("--audio <path> is required");

    // Inspect local audio (and optional cover) BEFORE creating any local draft or mutating remote state.
    const inspectedAudio = await inspectAudio(audioPath);
    let inspectedCover: Awaited<ReturnType<typeof inspectCover>> | undefined;
    let coverBytes: Buffer | undefined;
    let coverLogicalName: string | undefined;
    if (coverPath) {
      inspectedCover = await inspectCover(coverPath);
      coverBytes = await readFile(coverPath);
      if (coverBytes.length !== inspectedCover.size || createHash("sha256").update(coverBytes).digest("hex") !== inspectedCover.sha256) {
        throw new Error("Cover changed after inspection; retry");
      }
      const base = basename(coverPath);
      const validExt = /^[^/\\]+\.(?:jpe?g|png)$/i.test(base) && (inspectedCover.mime === "image/png") === /\.png$/i.test(base);
      coverLogicalName = validExt ? base : (inspectedCover.mime === "image/png" ? "cover.png" : "cover.jpg");
    }

    await requireGuards(origin, token, showId);
    await assertNoPendingOperations(root, [showId]);
    const showInfo = await detail(origin, token, showId);
    const showErrors = showInfo.issues.filter(i => i.severity === "error");
    if (showErrors.length) {
      throw new UsageError(`Show is invalid: ${showErrors.map(i => `${i.path}: ${i.message}`).join("; ")}`);
    }
    const remoteShow = showSchema.parse(parseToml(showInfo.toml));
    const timezone = opts.timezone ?? remoteShow.timezone;

    const buildRecord = (id: string) => {
      const record: Record<string, unknown> = {
        schema_version: 1,
        id,
        show_id: showId,
        publish: false,
        title: title ?? "",
        description: description ?? "",
        episode_type: episodeType,
      };
      if (timezone) record.timezone = timezone;
      if (author) record.author = author;
      if (explicit !== undefined) record.explicit = explicit;
      if (episodeNumber !== undefined) record.episode_number = episodeNumber;
      if (seasonNumber !== undefined) record.season_number = seasonNumber;
      if (website) record.website = website;
      if (publishedAt) record.published_at = publishedAt;
      return record;
    };

    const previewEpisode = episodeSchema.parse(buildRecord("e-00000000"));
    const readiness = checkEpisodeReadiness(
      previewEpisode,
      remoteShow,
      { ...inspectedAudio, durationMs: inspectedAudio.duration_ms },
    ).filter(issue => !(issue.code === "required" && issue.path === "published_at" && !publishedAt));
    if (readiness.length) {
      throw new UsageError(`Episode validation failed:\n${readiness.map(i => `  ${i.path}: ${i.message}`).join("\n")}`);
    }

    let episodeId = await allocateEpisodeDir(root, showId);
    let toml = stringifyToml(buildRecord(episodeId));
    await writeFile(join(root, showId, episodeId, "episode.toml"), toml, { flag: "wx" });

    let revision = showInfo.revision;
    let metaResult: OperationResponse | undefined;
    for (let attempt = 0; attempt < 10; attempt++) {
      const opId = crypto.randomUUID();
      const op: Operation = {
        protocol_version: MANAGEMENT_PROTOCOL,
        operation_id: opId,
        expected_revision: revision,
        action: "metadata.batch",
        payload: {
          episodes: [{ mode: "create", episode_id: episodeId, toml, guid: newGuid() }],
        },
      };
      await savePendingOperation(root, showId, op);
      pendingOp = opId;
      try {
        const submitted = await submitOperation(origin, token, showId, op);
        if (submitted.acceptance === "unchanged") throw new Error("Unexpected unchanged response during episode creation");
        metaResult = submitted;
        await recordAcceptedOperation(root, showId, op, metaResult.accepted_revision, metaResult.targets);
        await removePendingOperation(root, opId);
        pendingOp = undefined;
        revision = metaResult.accepted_revision;
        break;
      } catch (error) {
        if (error instanceof RejectedOperationError) {
          await removeRejectedReceipt(root, opId, error);
          pendingOp = undefined;
          if (error.status === 409 && error.code === "identity_conflict" && error.path === `episodes.${episodeId}.id`) {
            await rm(join(root, showId, episodeId), { recursive: true, force: true }).catch(() => {});
            episodeId = await allocateEpisodeDir(root, showId);
            toml = stringifyToml(buildRecord(episodeId));
            await writeFile(join(root, showId, episodeId, "episode.toml"), toml, { flag: "wx" });
            continue;
          }
        }
        throw error;
      }
    }
    if (!metaResult) throw new Error("Could not allocate an unused remote episode ID");

    const isExpectedDraftIssue = (issue: { code: string; path: string }) =>
      (!publishedAt && issue.code === "required" && issue.path === `episodes.${episodeId}.published_at`);

    const unexpectedMeta = unexpectedIssues(
      metaResult.validation_issues,
      issue => (issue.code === "episode_audio_missing" && issue.path === `episodes.${episodeId}.audio`) || isExpectedDraftIssue(issue),
    );
    if (unexpectedMeta.length) {
      throw new UsageError(
        `Episode ${episodeId} was created with unexpected metadata errors: ${unexpectedMeta.map(i => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }

    const client = createR2Client({
      accountId: config.account_id,
      bucket: config.management_bucket,
      endpoint: config.r2_endpoint,
      accessKeyId: secrets.r2_access_key_id,
      secretAccessKey: secrets.r2_secret_access_key,
    });
    let finalResult: OperationResponse;
    try {
      const audioOpId = crypto.randomUUID();
      const audioOp = await stageAudio(client, config.management_bucket, showId, episodeId, audioPath, inspectedAudio, revision, audioOpId);
      await savePendingOperation(root, showId, audioOp);
      pendingOp = audioOpId;
      let audioResult: OperationResponse;
      try {
        audioResult = await submitOperation(origin, token, showId, audioOp);
      } catch (error) {
        if (error instanceof RejectedOperationError) {
          await removeRejectedReceipt(root, audioOpId, error);
          pendingOp = undefined;
        }
        throw new Error(
          `Episode ${episodeId} metadata was created, but audio upload failed (${error instanceof Error ? error.message : String(error)}). Resume with: podaerie episode upload-audio ${showId} ${episodeId} ${audioPath}`,
        );
      }
      await recordAcceptedOperation(root, showId, audioOp, audioResult.accepted_revision);
      await removePendingOperation(root, audioOpId);
      pendingOp = undefined;
      revision = audioResult.accepted_revision;
      finalResult = audioResult;

      if (inspectedCover && coverBytes && coverLogicalName) {
        const coverOpId = crypto.randomUUID();
        const ref = await putR2Cover(
          client,
          config.management_bucket,
          `${showId}/${episodeId}/_versions/${coverOpId}/${coverLogicalName}`,
          coverBytes,
          inspectedCover.mime,
        );
        const coverOp: Operation = {
          protocol_version: MANAGEMENT_PROTOCOL,
          operation_id: coverOpId,
          expected_revision: revision,
          action: "cover.set",
          payload: {
            episode_id: episodeId,
            logical_name: coverLogicalName,
            cover: { ...ref, sha256: ref.sha256! },
            facts: { mime: inspectedCover.mime, width: inspectedCover.width, height: inspectedCover.height, color: "rgb", alpha: false },
          },
        };
        const localHash = createHash("sha256").update(Buffer.from(toml)).digest("hex");
        const receipt = await savePendingOperation(root, showId, coverOp, localHash);
        pendingOp = coverOpId;
        let coverResult: OperationResponse;
        try {
          coverResult = await submitOperation(origin, token, showId, coverOp);
        } catch (error) {
          if (error instanceof RejectedOperationError) {
            await removeRejectedReceipt(root, coverOpId, error);
            pendingOp = undefined;
          }
          throw new Error(
            `Episode ${episodeId} metadata and audio were uploaded, but cover upload failed (${error instanceof Error ? error.message : String(error)}). Resume with: podaerie episode upload-cover ${showId} ${episodeId} ${coverPath}`,
          );
        }
        const local = await finishSubmission(root, origin, token, receipt, coverResult);
        pendingOp = local.receipt_retained ? coverOpId : undefined;
        if (local.issue) throw new Error(local.issue.message);
        revision = coverResult.accepted_revision;
        finalResult = coverResult;
      }
    } finally {
      client.destroy();
    }

    const reportedIssues = finalResult.validation_issues.filter(issue => !isExpectedDraftIssue(issue));
    const exitCode = reportedIssues.some(i => i.severity === "error") ? 2 : ["failed", "blocked", "pending"].includes(finalResult.delivery) ? 1 : 0;
    const nextAction = `podaerie episode publish ${showId} ${episodeId} --dry-run`;
    process.exitCode = exitCode;
    if (json) {
      console.log(JSON.stringify({
        version: 1,
        command: "episode.create",
        data: {
          show_id: showId,
          episode_id: episodeId,
          revision,
          publish: false,
          path: `${showId}/${episodeId}/episode.toml`,
          delivery: finalResult.delivery,
          audio: { mime: inspectedAudio.mime, size: inspectedAudio.size, duration_ms: inspectedAudio.duration_ms },
          ...(coverLogicalName ? { artwork: coverLogicalName } : {}),
        },
        issues: reportedIssues,
        next_action: nextAction,
        exit_code: exitCode,
      }));
    } else {
      console.log(`Created episode ${episodeId} in ${showId} at revision ${revision} (unpublished).`);
      console.log(`Local file: ${showId}/${episodeId}/episode.toml`);
      for (const issue of reportedIssues) console.error(`${issue.path}: ${issue.message}`);
      console.log(`Next: ${nextAction} (or podaerie episode schedule ${showId} ${episodeId} --at <datetime> --dry-run)`);
    }
  } catch (error) {
    printFailure("episode.create", error, json, pendingOp);
  } finally {
    prompt?.close();
  }
}

export function registerCreateCommands(shows: Command, episodes: Command) {
  shows.command("create")
    .description("Create a show and upload its cover in one unpublished workflow")
    .option("--title <title>", "show title")
    .option("--description <text>", "show description")
    .option("--description-file <path>", "read description from a file or - for stdin")
    .option("--website <url>", "HTTPS show website URL")
    .option("--language <code>", "BCP 47 language tag (e.g. ja, en)")
    .option("--author <name>", "show author")
    .option("--category <name[:subcategory]>", "Apple Podcast category (repeatable)", (val: string, prev: string[]) => [...prev, val], [] as string[])
    .option("--explicit <bool>", "explicit content flag (true|false)")
    .option("--timezone <iana>", "IANA timezone (e.g. Asia/Tokyo)")
    .option("--type <episodic|serial>", "show type (default episodic)")
    .option("--owner-name <name>", "private administrator name")
    .option("--owner-email <email>", "private administrator email")
    .option("--copyright <text>", "copyright notice")
    .option("--cover <path>", "cover artwork path (1400-3000px square RGB JPEG/PNG)")
    .option("--json", "output a machine-readable result")
    .action((opts: ShowCreateOptions) => createShowWorkflow(process.cwd(), opts));

  episodes.command("create [show]")
    .description("Create an episode and upload its audio in one unpublished workflow")
    .option("--title <title>", "episode title")
    .option("--description <text>", "episode description")
    .option("--description-file <path>", "read description from a file or - for stdin")
    .option("--audio <path>", "episode audio file path (MP3, M4A, or AAC)")
    .option("--cover <path>", "optional episode-specific cover artwork")
    .option("--author <name>", "optional episode author override")
    .option("--explicit <bool>", "explicit content flag (true|false)")
    .option("--episode-number <n>", "positive integer episode number")
    .option("--season-number <n>", "positive integer season number")
    .option("--episode-type <full|bonus|trailer>", "episode type (default full)")
    .option("--website <url>", "optional HTTPS episode website URL")
    .option("--timezone <iana>", "optional IANA timezone override")
    .option("--at <datetime>", "optional ISO publication datetime (episode stays unpublished)")
    .option("--json", "output a machine-readable result")
    .action((show: string | undefined, opts: EpisodeCreateOptions) => createEpisodeWorkflow(process.cwd(), show, opts));
}
