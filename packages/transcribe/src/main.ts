import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { checkFfmpeg, convertToWav16kMono, withTempWorkDir } from "./ffmpeg.js";
import { buildTranscriptDocument, renderTranscriptMarkdown } from "./format.js";
import {
  ensureModels,
  formatBytes,
  getModelSpec,
  getModelStatus,
  resolveCacheDir,
  sha256File,
} from "./models.js";
import {
  CliExitError,
  SUPPORTED_LANGUAGES,
  type DiarizationOutput,
  type SupportedLanguage,
  type TranscribeStageOutput,
} from "./types.js";

declare const __PODAERIE_TRANSCRIBE_VERSION__: string | undefined;

export function getVersion(): string {
  if (typeof __PODAERIE_TRANSCRIBE_VERSION__ === "string" && __PODAERIE_TRANSCRIBE_VERSION__) {
    return __PODAERIE_TRANSCRIBE_VERSION__;
  }
  try {
    const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const HELP_TEXT = `Usage:
  podaerie-transcribe <audio> [options]
  podaerie-transcribe models status [--json] [--no-diarize] [--cache-dir <dir>]
  podaerie-transcribe models download [--accept-download] [--json] [--no-diarize] [--cache-dir <dir>]

Options:
  --out-dir <dir>         Output directory for transcript.json and transcript.md (default: cwd)
  --speakers <n>          Expected speaker count (integer >= 1) for diarization clustering
  --no-diarize            Skip speaker diarization and run SenseVoice directly on audio chunks
  --language <lang>       Language hint: ja|en|zh|ko|yue|auto (default: ja)
  --threads <n>           CPU threads for ONNX inference (default: min(4, available CPUs))
  --accept-download       Accept first-time download of missing ONNX models non-interactively
  --cache-dir <dir>       Override model cache directory (or set PODAERIE_TRANSCRIBE_CACHE_DIR)
  --force                 Overwrite existing transcript.json / transcript.md in --out-dir
  --dry-run               Check ffmpeg, model cache, and output paths without side effects
  --json                  Emit one JSON summary document on stdout; progress goes to stderr
  --keep-temp             Preserve temporary WAV and diarization working files
  --min-on <sec>          Diarization minimum speech duration in seconds (default: 0.3)
  --min-off <sec>         Diarization minimum silence duration in seconds (default: 0.5)
  --max-chunk <sec>       Maximum ASR chunk length in seconds (default: 20)
  --min-chunk <sec>       Minimum split search offset in seconds (default: 10)
  --merge-gap <sec>       Merge adjacent same-speaker segments separated by <= sec (default: 0)
  -v, --version           Print version and exit
  -h, --help              Show this help text and exit

Note: Output is unproofread drafting material (titles, summaries, show notes, chapters).
Full verbatim transcript publication is out of scope for PodAerie v0.9.0.
`;

export type ParsedCommand =
  | { kind: "help" }
  | { kind: "version" }
  | {
      kind: "models-status";
      json: boolean;
      noDiarize: boolean;
      cacheDir?: string;
    }
  | {
      kind: "models-download";
      acceptDownload: boolean;
      json: boolean;
      noDiarize: boolean;
      cacheDir?: string;
    }
  | {
      kind: "transcribe";
      audioPath: string;
      outDir: string;
      speakers: number | null;
      noDiarize: boolean;
      language: SupportedLanguage;
      threads: number;
      acceptDownload: boolean;
      cacheDir?: string;
      force: boolean;
      dryRun: boolean;
      json: boolean;
      keepTemp: boolean;
      minOn: number;
      minOff: number;
      maxChunk: number;
      minChunk: number;
      mergeGap: number;
    };

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new CliExitError(2, "invalid_argument", `Invalid ${flagName} value "${raw}" (expected integer >= 1).`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new CliExitError(2, "invalid_argument", `Invalid ${flagName} value "${raw}" (expected integer >= 1).`);
  }
  return n;
}

function parseNonNegativeNumber(raw: string, flagName: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new CliExitError(2, "invalid_argument", `Invalid ${flagName} value "${raw}" (expected number >= 0).`);
  }
  return n;
}

function takeFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined) {
    throw new CliExitError(2, "invalid_argument", `Missing value for ${flag}.`);
  }
  return next;
}

export function parseCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): ParsedCommand {
  if (argv.length === 0) {
    return { kind: "help" };
  }
  if (argv.includes("-h") || argv.includes("--help")) {
    return { kind: "help" };
  }
  if (argv.includes("-v") || argv.includes("--version")) {
    return { kind: "version" };
  }

  if (argv[0] === "models") {
    const sub = argv[1];
    if (sub !== "status" && sub !== "download") {
      throw new CliExitError(
        2,
        "invalid_argument",
        `Unknown models subcommand "${sub ?? ""}". Expected "status" or "download".`,
      );
    }
    let json = false;
    let noDiarize = false;
    let acceptDownload = false;
    let cacheDir: string | undefined;

    for (let i = 2; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "--json") json = true;
      else if (arg === "--no-diarize") noDiarize = true;
      else if (arg === "--accept-download" && sub === "download") acceptDownload = true;
      else if (arg === "--cache-dir") {
        cacheDir = takeFlagValue(argv, i, arg);
        i += 1;
      } else {
        throw new CliExitError(2, "invalid_argument", `Unknown option "${arg}" for "models ${sub}".`);
      }
    }

    if (sub === "status") {
      return { kind: "models-status", json, noDiarize, cacheDir };
    }
    return { kind: "models-download", acceptDownload, json, noDiarize, cacheDir };
  }

  let audioArg: string | null = null;
  let outDir = cwd;
  let speakers: number | null = null;
  let noDiarize = false;
  let language: SupportedLanguage = "ja";
  let threads = Math.max(1, Math.min(4, availableParallelism()));
  let acceptDownload = false;
  let cacheDir: string | undefined;
  let force = false;
  let dryRun = false;
  let json = false;
  let keepTemp = false;
  let minOn = 0.3;
  let minOff = 0.5;
  let maxChunk = 20;
  let minChunk = 10;
  let mergeGap = 0;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out-dir") {
      outDir = resolve(cwd, takeFlagValue(argv, i, arg));
      i += 1;
    } else if (arg === "--speakers") {
      speakers = parsePositiveInt(takeFlagValue(argv, i, arg), "--speakers");
      i += 1;
    } else if (arg === "--no-diarize") {
      noDiarize = true;
    } else if (arg === "--language") {
      const val = takeFlagValue(argv, i, arg);
      if (!SUPPORTED_LANGUAGES.includes(val as SupportedLanguage)) {
        throw new CliExitError(
          2,
          "invalid_argument",
          `Unsupported --language value "${val}". Expected one of: ${SUPPORTED_LANGUAGES.join(", ")}.`,
        );
      }
      language = val as SupportedLanguage;
      i += 1;
    } else if (arg === "--threads") {
      threads = parsePositiveInt(takeFlagValue(argv, i, arg), "--threads");
      i += 1;
    } else if (arg === "--accept-download") {
      acceptDownload = true;
    } else if (arg === "--cache-dir") {
      cacheDir = takeFlagValue(argv, i, arg);
      i += 1;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--keep-temp") {
      keepTemp = true;
    } else if (arg === "--min-on") {
      minOn = parseNonNegativeNumber(takeFlagValue(argv, i, arg), "--min-on");
      i += 1;
    } else if (arg === "--min-off") {
      minOff = parseNonNegativeNumber(takeFlagValue(argv, i, arg), "--min-off");
      i += 1;
    } else if (arg === "--max-chunk") {
      maxChunk = parseNonNegativeNumber(takeFlagValue(argv, i, arg), "--max-chunk");
      i += 1;
    } else if (arg === "--min-chunk") {
      minChunk = parseNonNegativeNumber(takeFlagValue(argv, i, arg), "--min-chunk");
      i += 1;
    } else if (arg === "--merge-gap") {
      mergeGap = parseNonNegativeNumber(takeFlagValue(argv, i, arg), "--merge-gap");
      i += 1;
    } else if (arg.startsWith("-")) {
      throw new CliExitError(2, "invalid_argument", `Unknown option "${arg}". Run --help for usage.`);
    } else if (audioArg === null) {
      audioArg = arg;
    } else {
      throw new CliExitError(
        2,
        "invalid_argument",
        `Unexpected extra positional argument "${arg}". Pass a single audio file.`,
      );
    }
  }

  if (audioArg === null) {
    throw new CliExitError(2, "invalid_argument", "Missing input audio file path. Run --help for usage.");
  }
  if (noDiarize && speakers !== null) {
    throw new CliExitError(2, "invalid_argument", "Cannot combine --no-diarize with --speakers.");
  }
  if (maxChunk <= 0) {
    throw new CliExitError(2, "invalid_argument", "--max-chunk must be > 0.");
  }
  if (minChunk <= 0 || minChunk >= maxChunk) {
    throw new CliExitError(2, "invalid_argument", "--min-chunk must be > 0 and < --max-chunk.");
  }

  return {
    kind: "transcribe",
    audioPath: resolve(cwd, audioArg),
    outDir,
    speakers,
    noDiarize,
    language,
    threads,
    acceptDownload,
    cacheDir,
    force,
    dryRun,
    json,
    keepTemp,
    minOn,
    minOff,
    maxChunk,
    minChunk,
    mergeGap,
  };
}

async function defaultPromptConfirm(summary: string): Promise<boolean> {
  process.stderr.write(`${summary}\n\n`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question("Download these models now? [y/N] ");
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function defaultRunStageScript(scriptName: string, args: string[]): void {
  const scriptPath = fileURLToPath(new URL(`./${scriptName}`, import.meta.url));
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });

  if (res.stderr) {
    process.stderr.write(res.stderr);
  }
  if (res.error) {
    throw new CliExitError(1, "stage_spawn_failed", `Failed to run ${scriptName}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new CliExitError(
      res.status ?? 1,
      "stage_failed",
      detail || `${scriptName} exited with status ${res.status}`,
    );
  }
}

export interface RunCliDeps {
  cwd?: string;
  env?: Record<string, string | undefined>;
  isTTY?: boolean;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  promptConfirm?: (summary: string) => Promise<boolean>;
  fetchFn?: typeof fetch;
  extractFn?: (archivePath: string, stagingDir: string) => void;
  checkFfmpegFn?: typeof checkFfmpeg;
  convertWavFn?: typeof convertToWav16kMono;
  runStageFn?: (scriptName: string, args: string[]) => void;
}

export async function runCli(
  argv: readonly string[],
  deps: RunCliDeps = {},
): Promise<number> {
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY && process.stderr.isTTY);
  const out = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const errOut = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const log = (msg: string) => errOut(`${msg}\n`);
  const wantJson = argv.includes("--json");

  try {
    const cmd = parseCliArgs(argv, cwd);

    if (cmd.kind === "help") {
      out(HELP_TEXT);
      return 0;
    }

    if (cmd.kind === "version") {
      out(`${getVersion()}\n`);
      return 0;
    }

    if (cmd.kind === "models-status") {
      const cacheDir = resolveCacheDir(env, undefined, cmd.cacheDir);
      const status = getModelStatus(cacheDir, !cmd.noDiarize);
      if (cmd.json) {
        out(
          JSON.stringify(
            {
              version: 1,
              command: "models status",
              exit_code: 0,
              ...status,
            },
            null,
            2,
          ) + "\n",
        );
      } else {
        out(`Cache directory: ${status.cache_dir}\n`);
        out(`Required models cached: ${status.all_cached ? "yes" : "no"}\n`);
        out(`Third-party notices file: ${status.notices_present ? "present" : "missing"} (${status.notices_path})\n`);
        for (const m of status.models) {
          const tag = m.cached ? "cached" : m.required ? "missing" : "optional";
          out(`- ${m.name} [${tag}] (${formatBytes(m.archive_size_bytes)}) — ${m.license}\n`);
        }
      }
      return 0;
    }

    if (cmd.kind === "models-download") {
      const cacheDir = resolveCacheDir(env, undefined, cmd.cacheDir);
      const { report, downloaded } = await ensureModels({
        cacheDir,
        includeDiarization: !cmd.noDiarize,
        acceptDownload: cmd.acceptDownload,
        isTTY: cmd.json ? false : isTTY,
        promptConfirm: deps.promptConfirm ?? defaultPromptConfirm,
        log,
        fetchFn: deps.fetchFn,
        extractFn: deps.extractFn,
      });

      if (cmd.json) {
        out(
          JSON.stringify(
            {
              version: 1,
              command: "models download",
              exit_code: 0,
              downloaded,
              ...report,
            },
            null,
            2,
          ) + "\n",
        );
      } else if (downloaded.length === 0) {
        out(`All required models are already cached in ${report.cache_dir}.\n`);
      } else {
        out(`Downloaded ${downloaded.length} model(s) into ${report.cache_dir}.\n`);
      }
      return 0;
    }

    // cmd.kind === "transcribe"
    if (!existsSync(cmd.audioPath) || !statSync(cmd.audioPath).isFile()) {
      throw new CliExitError(
        2,
        "input_not_found",
        `Input audio file does not exist or is not a file: ${cmd.audioPath}`,
      );
    }

    const transcriptJsonPath = join(cmd.outDir, "transcript.json");
    const transcriptMdPath = join(cmd.outDir, "transcript.md");
    const existingOutputs = [transcriptJsonPath, transcriptMdPath].filter((p) => existsSync(p));
    const cacheDir = resolveCacheDir(env, undefined, cmd.cacheDir);
    const checkFfmpegFn = deps.checkFfmpegFn ?? checkFfmpeg;

    if (cmd.dryRun) {
      const ffmpegStatus = checkFfmpegFn();
      const modelStatus = getModelStatus(cacheDir, !cmd.noDiarize);
      const report = {
        version: 1,
        command: "transcribe",
        dry_run: true,
        exit_code: 0,
        audio_path: cmd.audioPath,
        outputs: {
          transcript_json: transcriptJsonPath,
          transcript_md: transcriptMdPath,
          existing_conflicts: existingOutputs,
          would_overwrite: cmd.force && existingOutputs.length > 0,
        },
        options: {
          language: cmd.language,
          speakers_requested: cmd.speakers,
          diarization_enabled: !cmd.noDiarize,
          threads: cmd.threads,
          keep_temp: cmd.keepTemp,
        },
        ffmpeg: {
          available: ffmpegStatus.available,
          version: ffmpegStatus.version,
          guidance: ffmpegStatus.guidance,
        },
        models: modelStatus,
      };
      if (cmd.json) {
        out(JSON.stringify(report, null, 2) + "\n");
      } else {
        out(`Dry run for: ${cmd.audioPath}\n`);
        out(`ffmpeg: ${ffmpegStatus.available ? (ffmpegStatus.version ?? "available") : "MISSING"}\n`);
        if (!ffmpegStatus.available && ffmpegStatus.guidance) {
          out(`${ffmpegStatus.guidance}\n`);
        }
        out(`Cache directory: ${modelStatus.cache_dir}\n`);
        out(`Required models cached: ${modelStatus.all_cached ? "yes" : `no (${formatBytes(modelStatus.total_download_bytes)} download)`}\n`);
        out(`Planned outputs:\n  - ${transcriptJsonPath}\n  - ${transcriptMdPath}\n`);
        if (existingOutputs.length > 0) {
          out(
            cmd.force
              ? `Note: --force is set; existing file(s) would be overwritten.\n`
              : `Warning: existing file(s) detected (pass --force to overwrite): ${existingOutputs.join(", ")}\n`,
          );
        }
      }
      return 0;
    }

    if (existingOutputs.length > 0 && !cmd.force) {
      throw new CliExitError(
        2,
        "output_exists",
        [
          `Refusing to overwrite existing output file(s):`,
          ...existingOutputs.map((p) => `  - ${p}`),
          "Reuse the existing transcript or re-run with --force to overwrite.",
        ].join("\n"),
        { existing_files: existingOutputs },
      );
    }

    const ffmpegStatus = checkFfmpegFn();
    if (!ffmpegStatus.available) {
      throw new CliExitError(1, "ffmpeg_missing", ffmpegStatus.guidance ?? "ffmpeg is not installed.");
    }

    const { downloaded } = await ensureModels({
      cacheDir,
      includeDiarization: !cmd.noDiarize,
      acceptDownload: cmd.acceptDownload,
      isTTY: cmd.json ? false : isTTY,
      promptConfirm: deps.promptConfirm ?? defaultPromptConfirm,
      log,
      fetchFn: deps.fetchFn,
      extractFn: deps.extractFn,
    });

    const totalStart = performance.now();
    const audioSha256 = await sha256File(cmd.audioPath);
    const convertWavFn = deps.convertWavFn ?? convertToWav16kMono;
    const runStageFn = deps.runStageFn ?? defaultRunStageScript;

    let ffmpegMs = 0;
    let diarizeMs: number | null = null;
    let transcribeMs = 0;
    let doc!: ReturnType<typeof buildTranscriptDocument>;
    let tempDirUsed: string | null = null;

    const { workDir, cleaned } = await withTempWorkDir(
      { keepTemp: cmd.keepTemp },
      async (dir) => {
        tempDirUsed = dir;
        const wavPath = join(dir, "input_16k.wav");
        const diarPath = join(dir, "diarization.json");
        const stageOutPath = join(dir, "transcribe-stage.json");

        log(`[ffmpeg] Converting ${basename(cmd.audioPath)} to 16 kHz mono WAV...`);
        const tFfmpeg = performance.now();
        convertWavFn(cmd.audioPath, wavPath);
        ffmpegMs = Math.round(performance.now() - tFfmpeg);
        log(`[ffmpeg] Conversion done in ${(ffmpegMs / 1000).toFixed(2)}s.`);

        if (!cmd.noDiarize) {
          const segSpec = getModelSpec("segmentation");
          const embSpec = getModelSpec("embedding");
          const tDiar = performance.now();
          runStageFn("stage-diarize.mjs", [
            "--wav", wavPath,
            "--seg-model", join(cacheDir, segSpec.modelFiles.model),
            "--emb-model", join(cacheDir, embSpec.modelFiles.model),
            "--num-clusters", String(cmd.speakers ?? -1),
            "--threads", String(cmd.threads),
            "--min-on", String(cmd.minOn),
            "--min-off", String(cmd.minOff),
            "--out", diarPath,
          ]);
          diarizeMs = Math.round(performance.now() - tDiar);
          // Parse to verify schema early (and keep unused metadata clean)
          void (JSON.parse(await readFile(diarPath, "utf8")) as DiarizationOutput);
        }

        const asrSpec = getModelSpec("asr");
        const stageArgs = [
          "--wav", wavPath,
          "--model", join(cacheDir, asrSpec.modelFiles.model),
          "--tokens", join(cacheDir, asrSpec.modelFiles.tokens!),
          "--language", cmd.language,
          "--threads", String(cmd.threads),
          "--max-chunk", String(cmd.maxChunk),
          "--min-chunk", String(cmd.minChunk),
          "--merge-gap", String(cmd.mergeGap),
          "--out", stageOutPath,
        ];
        if (cmd.noDiarize) {
          stageArgs.push("--no-diarize");
        } else {
          stageArgs.push("--diar", diarPath);
        }

        const tTrans = performance.now();
        runStageFn("stage-transcribe.mjs", stageArgs);
        transcribeMs = Math.round(performance.now() - tTrans);

        const stageResult = JSON.parse(
          await readFile(stageOutPath, "utf8"),
        ) as TranscribeStageOutput;

        doc = buildTranscriptDocument({
          audioFilename: basename(cmd.audioPath),
          audioDurationMs: stageResult.meta.durationSec * 1000,
          audioSha256,
          language: cmd.language,
          speakersRequested: cmd.speakers,
          diarizationEnabled: !cmd.noDiarize,
          segments: stageResult.segments,
        });

        await mkdir(cmd.outDir, { recursive: true });
        await writeFile(transcriptJsonPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
        await writeFile(transcriptMdPath, renderTranscriptMarkdown(doc), "utf8");
      },
    );

    const totalMs = Math.round(performance.now() - totalStart);
    const summary = {
      version: 1,
      status: "ok",
      command: "transcribe",
      exit_code: 0,
      audio: {
        path: cmd.audioPath,
        filename: doc.audio.filename,
        duration_ms: doc.audio.duration_ms,
        sha256: doc.audio.sha256,
      },
      outputs: {
        transcript_json: transcriptJsonPath,
        transcript_md: transcriptMdPath,
      },
      options: doc.options,
      speakers: doc.speakers,
      segment_count: doc.segments.length,
      timings_ms: {
        ffmpeg: ffmpegMs,
        diarize: diarizeMs,
        transcribe: transcribeMs,
        total: totalMs,
      },
      models_downloaded: downloaded,
      temp_dir: cleaned ? null : (tempDirUsed ?? workDir),
    };

    if (cmd.json) {
      out(JSON.stringify(summary, null, 2) + "\n");
    } else {
      out(`Wrote ${transcriptJsonPath}\n`);
      out(`Wrote ${transcriptMdPath}\n`);
      out(
        `Done in ${(totalMs / 1000).toFixed(2)}s — segments: ${doc.segments.length}, speakers: ${doc.options.diarization_enabled ? doc.speakers.length : "n/a"}.\n`,
      );
      if (!cleaned && tempDirUsed) {
        out(`Kept temporary files in ${tempDirUsed}\n`);
      }
    }
    return 0;
  } catch (err) {
    const exitCode = err instanceof CliExitError ? err.exitCode : 1;
    const code = err instanceof CliExitError ? err.code : "unexpected_error";
    const message = err instanceof Error ? err.message : String(err);
    const details = err instanceof CliExitError ? err.details : undefined;

    if (wantJson) {
      out(
        JSON.stringify(
          {
            version: 1,
            status: "error",
            exit_code: exitCode,
            code,
            message,
            ...(details ? { details } : {}),
          },
          null,
          2,
        ) + "\n",
      );
    } else {
      errOut(`${message}\n`);
    }
    return exitCode;
  }
}

function isDirectExecution(): boolean {
  if (typeof process.argv[1] !== "string") return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
