import { closeSync, openSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { speakerLabel } from "./format.js";
import {
  CliExitError,
  SUPPORTED_LANGUAGES,
  type DiarizationOutput,
  type DiarizationSegment,
  type SupportedLanguage,
  type TranscribeStageOutput,
  type TranscriptSegment,
} from "./types.js";
import { parseWavHeader, readWavSlice, splitLongSegment } from "./wav.js";

export interface SherpaRecognizerStream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void;
}

export interface SherpaRecognizerBinding {
  version: string;
  onnxruntimeVersion: string;
  OfflineRecognizer: new (config: unknown) => {
    createStream(): SherpaRecognizerStream;
    decode(stream: SherpaRecognizerStream): void;
    getResult(stream: SherpaRecognizerStream): { text?: string };
  };
}

export interface TranscribeStageArgs {
  wavPath: string;
  diarPath: string | null;
  noDiarize: boolean;
  modelPath: string;
  tokensPath: string;
  outPath: string;
  language: SupportedLanguage;
  numThreads: number;
  maxChunkSec: number;
  minChunkSec: number;
  mergeGapSec: number;
  minSegSec: number;
  useItn: boolean;
}

export function loadSherpaRecognizer(): SherpaRecognizerBinding {
  const require = createRequire(import.meta.url);
  try {
    return require("sherpa-onnx-node") as SherpaRecognizerBinding;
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

export function mergeSegments(
  segments: readonly DiarizationSegment[],
  mergeGapSec: number,
): DiarizationSegment[] {
  if (segments.length === 0) return [];
  const sorted = [...segments].sort((a, b) => a.start - b.start || a.end - b.end);
  if (mergeGapSec <= 0) {
    return sorted.map((s) => ({ ...s }));
  }
  const merged: DiarizationSegment[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = merged[merged.length - 1];
    if (cur.speaker === prev.speaker && cur.start - prev.end <= mergeGapSec) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export function buildSenseVoiceConfig(input: {
  modelPath: string;
  tokensPath: string;
  language: SupportedLanguage;
  numThreads: number;
  useItn: boolean;
}): unknown {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: input.modelPath,
        language: input.language,
        useInverseTextNormalization: input.useItn ? 1 : 0,
      },
      tokens: input.tokensPath,
      numThreads: input.numThreads,
      debug: 0,
      provider: "cpu",
    },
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

export function parseTranscribeArgs(argv: readonly string[]): TranscribeStageArgs {
  const map = new Map<string, string>();
  let noDiarize = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--no-diarize") {
      noDiarize = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new CliExitError(2, "invalid_argument", `Unexpected argument in transcribe stage: ${token}`);
    }
    const key = token.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new CliExitError(2, "invalid_argument", `Missing value for --${key}`);
    }
    map.set(key, value);
    i += 1;
  }

  for (const key of ["wav", "model", "tokens", "out"]) {
    if (!map.has(key)) {
      throw new CliExitError(2, "invalid_argument", `Missing required flag --${key}`);
    }
  }
  if (!noDiarize && !map.has("diar")) {
    throw new CliExitError(2, "invalid_argument", "Missing required flag --diar (or pass --no-diarize)");
  }

  const language = (map.get("language") ?? "ja") as SupportedLanguage;
  if (!SUPPORTED_LANGUAGES.includes(language)) {
    throw new CliExitError(
      2,
      "invalid_argument",
      `Unsupported language "${language}". Expected one of: ${SUPPORTED_LANGUAGES.join(", ")}`,
    );
  }

  const numThreads = map.has("threads") ? Number(map.get("threads")) : 4;
  if (!Number.isInteger(numThreads) || numThreads < 1) {
    throw new CliExitError(2, "invalid_argument", `Invalid --threads value: ${map.get("threads")}`);
  }

  const maxChunkSec = map.has("max-chunk") ? Number(map.get("max-chunk")) : 20;
  const minChunkSec = map.has("min-chunk") ? Number(map.get("min-chunk")) : 10;
  const mergeGapSec = map.has("merge-gap") ? Number(map.get("merge-gap")) : 0;
  const minSegSec = map.has("min-seg") ? Number(map.get("min-seg")) : 0.1;
  const useItn = map.get("itn") !== "0";

  if (!Number.isFinite(maxChunkSec) || maxChunkSec <= 0) {
    throw new CliExitError(2, "invalid_argument", `Invalid --max-chunk value: ${maxChunkSec}`);
  }
  if (!Number.isFinite(minChunkSec) || minChunkSec <= 0 || minChunkSec >= maxChunkSec) {
    throw new CliExitError(2, "invalid_argument", `Invalid --min-chunk value: ${minChunkSec} (must be > 0 and < --max-chunk)`);
  }
  if (!Number.isFinite(mergeGapSec) || mergeGapSec < 0) {
    throw new CliExitError(2, "invalid_argument", `Invalid --merge-gap value: ${mergeGapSec}`);
  }
  if (!Number.isFinite(minSegSec) || minSegSec < 0) {
    throw new CliExitError(2, "invalid_argument", `Invalid --min-seg value: ${minSegSec}`);
  }

  return {
    wavPath: resolve(map.get("wav")!),
    diarPath: noDiarize ? null : resolve(map.get("diar")!),
    noDiarize,
    modelPath: resolve(map.get("model")!),
    tokensPath: resolve(map.get("tokens")!),
    outPath: resolve(map.get("out")!),
    language,
    numThreads,
    maxChunkSec,
    minChunkSec,
    mergeGapSec,
    minSegSec,
    useItn,
  };
}

interface ChunkPlanItem {
  start: number;
  end: number;
  speaker: string | null;
}

export async function runTranscribe(
  args: TranscribeStageArgs,
  deps: {
    loadSherpa?: () => SherpaRecognizerBinding;
    log?: (msg: string) => void;
  } = {},
): Promise<TranscribeStageOutput> {
  const log = deps.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const t0 = performance.now();

  const wavInfo = parseWavHeader(args.wavPath);
  if (wavInfo.sampleRate !== 16000) {
    throw new CliExitError(
      1,
      "sample_rate_mismatch",
      `Expected 16000 Hz WAV input, got ${wavInfo.sampleRate} Hz`,
    );
  }

  const chunks: ChunkPlanItem[] = [];
  const fd = openSync(args.wavPath, "r");
  try {
    if (args.noDiarize) {
      const spans = splitLongSegment(
        fd,
        wavInfo,
        0,
        wavInfo.durationSec,
        args.maxChunkSec,
        args.minChunkSec,
      );
      for (const span of spans) {
        if (span.end - span.start < args.minSegSec) continue;
        chunks.push({ start: span.start, end: span.end, speaker: null });
      }
    } else {
      const diarPayload = JSON.parse(readFileSync(args.diarPath!, "utf8")) as DiarizationOutput;
      const workingSegments = mergeSegments(diarPayload.segments, args.mergeGapSec);
      for (const seg of workingSegments) {
        if (seg.end - seg.start < args.minSegSec) continue;
        const parts = splitLongSegment(
          fd,
          wavInfo,
          seg.start,
          seg.end,
          args.maxChunkSec,
          args.minChunkSec,
        );
        const label = speakerLabel(seg.speaker);
        for (const part of parts) {
          chunks.push({ start: part.start, end: part.end, speaker: label });
        }
      }
    }

    log(
      `[transcribe] WAV duration=${wavInfo.durationSec.toFixed(1)}s, mode=${args.noDiarize ? "no-diarize" : "diarized"}, chunks=${chunks.length}`,
    );

    const sherpa = (deps.loadSherpa ?? loadSherpaRecognizer)();
    const config = buildSenseVoiceConfig({
      modelPath: args.modelPath,
      tokensPath: args.tokensPath,
      language: args.language,
      numThreads: args.numThreads,
      useItn: args.useItn,
    });

    log(`[transcribe] Initializing SenseVoice (language=${args.language}, threads=${args.numThreads})...`);
    const tInit = performance.now();
    const recognizer = new sherpa.OfflineRecognizer(config);
    const initSec = (performance.now() - tInit) / 1000;

    const segments: TranscriptSegment[] = [];
    let emptyChunkCount = 0;
    let processedAudioSec = 0;
    const tDecode = performance.now();

    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const samples = readWavSlice(
        fd,
        wavInfo,
        Math.floor(ch.start * wavInfo.sampleRate),
        Math.ceil(ch.end * wavInfo.sampleRate),
      );
      processedAudioSec += ch.end - ch.start;

      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: wavInfo.sampleRate });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      const text = typeof result.text === "string" ? result.text.trim() : "";

      if (text.length > 0) {
        segments.push({
          start_ms: Math.round(ch.start * 1000),
          end_ms: Math.round(ch.end * 1000),
          speaker: ch.speaker,
          text,
        });
      } else {
        emptyChunkCount += 1;
      }

      if ((i + 1) % 25 === 0 || i + 1 === chunks.length) {
        const elapsed = (performance.now() - tDecode) / 1000;
        log(`[transcribe] Progress ${i + 1}/${chunks.length} chunks (${elapsed.toFixed(1)}s)`);
      }
    }

    const decodeSec = (performance.now() - tDecode) / 1000;
    const totalSec = (performance.now() - t0) / 1000;
    const mem = process.memoryUsage();

    const payload: TranscribeStageOutput = {
      meta: {
        sherpaOnnxVersion: sherpa.version,
        onnxruntimeVersion: sherpa.onnxruntimeVersion,
        nodeVersion: process.version,
        language: args.language,
        numThreads: args.numThreads,
        diarizationEnabled: !args.noDiarize,
        durationSec: wavInfo.durationSec,
        processedAudioSec: Number(processedAudioSec.toFixed(3)),
        chunkCount: chunks.length,
        itemCount: segments.length,
        emptyChunkCount,
        initSec: Number(initSec.toFixed(3)),
        decodeSec: Number(decodeSec.toFixed(3)),
        totalSec: Number(totalSec.toFixed(3)),
        rssBytes: mem.rss,
        vmHwmKb: getVmHwmKb(),
      },
      segments,
    };

    await mkdir(dirname(args.outPath), { recursive: true });
    await writeFile(args.outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    log(`[transcribe] Done in ${totalSec.toFixed(2)}s (segments=${segments.length}, empty=${emptyChunkCount}).`);
    return payload;
  } finally {
    closeSync(fd);
  }
}

async function main(): Promise<void> {
  const args = parseTranscribeArgs(process.argv.slice(2));
  await runTranscribe(args);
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
