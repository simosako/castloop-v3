import { readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CliExitError, type DiarizationOutput, type DiarizationSegment } from "./types.js";

export interface SherpaDiarizationBinding {
  version: string;
  onnxruntimeVersion: string;
  readWave(path: string): { samples: Float32Array; sampleRate: number };
  OfflineSpeakerDiarization: new (config: unknown) => {
    sampleRate: number;
    process(samples: Float32Array): DiarizationSegment[];
  };
}

export interface DiarizeStageArgs {
  wavPath: string;
  segModelPath: string;
  embModelPath: string;
  outPath: string;
  numClusters: number;
  threshold: number;
  numThreads: number;
  minDurationOn: number;
  minDurationOff: number;
}

export function loadSherpaOnnx(): SherpaDiarizationBinding {
  const require = createRequire(import.meta.url);
  try {
    return require("sherpa-onnx-node") as SherpaDiarizationBinding;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CliExitError(
      1,
      "native_load_failed",
      [
        `Failed to load native runtime "sherpa-onnx-node" on ${process.platform}/${process.arch}: ${detail}`,
        "Supported prebuilt binaries are published for glibc Linux (x64/arm64), macOS (x64/arm64), and Windows (x64/arm64/ia32).",
        "If this host is unsupported (for example musl Linux), use a bring-your-own transcript file instead; core PodAerie workflows are unaffected.",
      ].join("\n"),
    );
  }
}

export function buildDiarizeConfig(args: DiarizeStageArgs): unknown {
  return {
    segmentation: {
      pyannote: {
        model: args.segModelPath,
      },
      numThreads: args.numThreads,
      debug: 0,
      provider: "cpu",
    },
    embedding: {
      model: args.embModelPath,
      numThreads: args.numThreads,
      debug: 0,
      provider: "cpu",
    },
    clustering: {
      numClusters: args.numClusters,
      threshold: args.threshold,
    },
    minDurationOn: args.minDurationOn,
    minDurationOff: args.minDurationOff,
  };
}

function getVmHwmKb(): number | null {
  try {
    const status = readFileSync("/proc/self/status", "utf8");
    const match = status.match(/^VmHWM:\s+(\d+)\s+kB/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export function parseDiarizeArgs(argv: readonly string[]): DiarizeStageArgs {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      throw new CliExitError(2, "invalid_argument", `Unexpected argument in diarize stage: ${token}`);
    }
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new CliExitError(2, "invalid_argument", `Missing value for --${key}`);
    }
    map.set(key, value);
    i += 1;
  }

  const required = ["wav", "seg-model", "emb-model", "out"];
  for (const key of required) {
    if (!map.has(key)) {
      throw new CliExitError(2, "invalid_argument", `Missing required flag --${key}`);
    }
  }

  const numClusters = map.has("num-clusters") ? Number(map.get("num-clusters")) : -1;
  if (!Number.isInteger(numClusters) || (numClusters !== -1 && numClusters < 1)) {
    throw new CliExitError(
      2,
      "invalid_argument",
      `Invalid --num-clusters value: ${map.get("num-clusters")} (expected -1 for auto or integer >= 1)`,
    );
  }

  const numThreads = map.has("threads") ? Number(map.get("threads")) : 4;
  if (!Number.isInteger(numThreads) || numThreads < 1) {
    throw new CliExitError(2, "invalid_argument", `Invalid --threads value: ${map.get("threads")}`);
  }

  const threshold = map.has("threshold") ? Number(map.get("threshold")) : 0.5;
  const minDurationOn = map.has("min-on") ? Number(map.get("min-on")) : 0.3;
  const minDurationOff = map.has("min-off") ? Number(map.get("min-off")) : 0.5;
  for (const [label, val] of [
    ["--threshold", threshold],
    ["--min-on", minDurationOn],
    ["--min-off", minDurationOff],
  ] as const) {
    if (!Number.isFinite(val) || val < 0) {
      throw new CliExitError(2, "invalid_argument", `Invalid ${label} value: ${val}`);
    }
  }

  return {
    wavPath: resolve(map.get("wav")!),
    segModelPath: resolve(map.get("seg-model")!),
    embModelPath: resolve(map.get("emb-model")!),
    outPath: resolve(map.get("out")!),
    numClusters,
    threshold,
    numThreads,
    minDurationOn,
    minDurationOff,
  };
}

export async function runDiarize(
  args: DiarizeStageArgs,
  deps: {
    loadSherpa?: () => SherpaDiarizationBinding;
    log?: (msg: string) => void;
  } = {},
): Promise<DiarizationOutput> {
  const log = deps.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const sherpa = (deps.loadSherpa ?? loadSherpaOnnx)();

  const t0 = performance.now();
  log(`[diarize] Loading wave: ${args.wavPath}`);
  const wave = sherpa.readWave(args.wavPath);
  const durationSec = wave.sampleRate > 0 ? wave.samples.length / wave.sampleRate : 0;

  const config = buildDiarizeConfig(args);
  log(`[diarize] Initializing speaker diarization (clusters=${args.numClusters === -1 ? "auto" : args.numClusters}, threads=${args.numThreads})...`);
  const tInit = performance.now();
  const diar = new sherpa.OfflineSpeakerDiarization(config);
  const initSec = (performance.now() - tInit) / 1000;

  if (wave.sampleRate !== diar.sampleRate) {
    throw new CliExitError(
      1,
      "sample_rate_mismatch",
      `Sample rate mismatch: wav=${wave.sampleRate}, diarizer=${diar.sampleRate}`,
    );
  }

  const tProc = performance.now();
  const segments = diar.process(wave.samples);
  const processSec = (performance.now() - tProc) / 1000;
  const totalSec = (performance.now() - t0) / 1000;
  const mem = process.memoryUsage();

  const payload: DiarizationOutput = {
    meta: {
      sherpaOnnxVersion: sherpa.version,
      onnxruntimeVersion: sherpa.onnxruntimeVersion,
      nodeVersion: process.version,
      durationSec,
      numClusters: args.numClusters,
      threshold: args.threshold,
      minDurationOn: args.minDurationOn,
      minDurationOff: args.minDurationOff,
      numThreads: args.numThreads,
      initSec: Number(initSec.toFixed(3)),
      processSec: Number(processSec.toFixed(3)),
      totalSec: Number(totalSec.toFixed(3)),
      segmentCount: segments.length,
      rssBytes: mem.rss,
      vmHwmKb: getVmHwmKb(),
    },
    segments,
  };

  await mkdir(dirname(args.outPath), { recursive: true });
  await writeFile(args.outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  log(
    `[diarize] Done in ${totalSec.toFixed(2)}s (segments=${segments.length}, duration=${durationSec.toFixed(1)}s).`,
  );
  return payload;
}

async function main(): Promise<void> {
  const args = parseDiarizeArgs(process.argv.slice(2));
  await runDiarize(args);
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
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = err instanceof CliExitError ? err.exitCode : 1;
  });
}
