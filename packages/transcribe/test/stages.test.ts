import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDiarizeConfig,
  parseDiarizeArgs,
  runDiarize,
} from "../src/stage-diarize.js";
import {
  buildSenseVoiceConfig,
  mergeSegments,
  parseTranscribeArgs,
  runTranscribe,
} from "../src/stage-transcribe.js";
import { CliExitError } from "../src/types.js";

function createSilentWav(durationSec: number, sampleRate = 16000): Buffer {
  const count = Math.floor(durationSec * sampleRate);
  const dataSize = count * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe("stage-diarize", () => {
  it("parses explicit speaker cluster counts and builds CPU config", () => {
    const args = parseDiarizeArgs([
      "--wav", "/tmp/a.wav",
      "--seg-model", "/tmp/seg.onnx",
      "--emb-model", "/tmp/emb.onnx",
      "--out", "/tmp/out.json",
      "--num-clusters", "4",
      "--threads", "2",
    ]);
    expect(args.numClusters).toBe(4);
    expect(args.numThreads).toBe(2);
    const cfg = buildDiarizeConfig(args) as {
      clustering: { numClusters: number };
      segmentation: { provider: string };
      embedding: { provider: string };
    };
    expect(cfg.clustering.numClusters).toBe(4);
    expect(cfg.segmentation.provider).toBe("cpu");
    expect(cfg.embedding.provider).toBe("cpu");

    expect(() =>
      parseDiarizeArgs([
        "--wav", "/tmp/a.wav",
        "--seg-model", "/tmp/seg.onnx",
        "--emb-model", "/tmp/emb.onnx",
        "--out", "/tmp/out.json",
        "--num-clusters", "0",
      ]),
    ).toThrow(CliExitError);
  });

  it("writes diarization output and reports native load errors cleanly", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-diar-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const outPath = join(root, "diar.json");

    const args = parseDiarizeArgs([
      "--wav", join(root, "a.wav"),
      "--seg-model", join(root, "seg.onnx"),
      "--emb-model", join(root, "emb.onnx"),
      "--out", outPath,
      "--num-clusters", "2",
    ]);

    const res = await runDiarize(args, {
      log: () => {},
      loadSherpa: () => ({
        version: "2.0.4",
        onnxruntimeVersion: "1.28.2",
        readWave: () => ({ samples: new Float32Array(16000), sampleRate: 16000 }),
        OfflineSpeakerDiarization: class {
          sampleRate = 16000;
          process() {
            return [
              { start: 0, end: 0.5, speaker: 0 },
              { start: 0.5, end: 1.0, speaker: 1 },
            ];
          }
        },
      }),
    });
    expect(res.segments).toHaveLength(2);
    const saved = JSON.parse(await readFile(outPath, "utf8"));
    expect(saved.meta.numClusters).toBe(2);

    await expect(
      runDiarize(args, {
        log: () => {},
        loadSherpa: () => {
          throw new CliExitError(1, "native_load_failed", "sherpa-onnx-node failed to load");
        },
      }),
    ).rejects.toMatchObject({ exitCode: 1, code: "native_load_failed" });
  });
});

describe("stage-transcribe", () => {
  it("parses --no-diarize bypass, validates language, and merges same-speaker gaps", () => {
    const args = parseTranscribeArgs([
      "--wav", "/tmp/a.wav",
      "--model", "/tmp/m.onnx",
      "--tokens", "/tmp/t.txt",
      "--out", "/tmp/out.json",
      "--language", "en",
      "--no-diarize",
    ]);
    expect(args.noDiarize).toBe(true);
    expect(args.diarPath).toBeNull();
    expect(args.language).toBe("en");

    expect(() =>
      parseTranscribeArgs([
        "--wav", "/tmp/a.wav",
        "--model", "/tmp/m.onnx",
        "--tokens", "/tmp/t.txt",
        "--out", "/tmp/out.json",
        "--language", "fr",
        "--no-diarize",
      ]),
    ).toThrow(CliExitError);

    expect(
      mergeSegments(
        [
          { start: 0, end: 1, speaker: 0 },
          { start: 1.3, end: 2, speaker: 0 },
          { start: 2.1, end: 3, speaker: 1 },
        ],
        0.5,
      ),
    ).toEqual([
      { start: 0, end: 2, speaker: 0 },
      { start: 2.1, end: 3, speaker: 1 },
    ]);

    const cfg = buildSenseVoiceConfig({
      modelPath: "/m.onnx",
      tokensPath: "/t.txt",
      language: "ja",
      numThreads: 4,
      useItn: true,
    }) as { modelConfig: { senseVoice: { language: string; useInverseTextNormalization: number } } };
    expect(cfg.modelConfig.senseVoice.language).toBe("ja");
    expect(cfg.modelConfig.senseVoice.useInverseTextNormalization).toBe(1);
  });

  it("emits speaker: null in --no-diarize mode and handles native load failures", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-trans-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const wavPath = join(root, "a.wav");
    const outPath = join(root, "stage.json");
    await writeFile(wavPath, createSilentWav(2));

    const args = parseTranscribeArgs([
      "--wav", wavPath,
      "--model", join(root, "m.onnx"),
      "--tokens", join(root, "t.txt"),
      "--out", outPath,
      "--language", "ja",
      "--no-diarize",
    ]);

    const result = await runTranscribe(args, {
      log: () => {},
      loadSherpa: () => ({
        version: "2.0.4",
        onnxruntimeVersion: "1.28.2",
        OfflineRecognizer: class {
          createStream() {
            return { acceptWaveform() {} };
          }
          decode() {}
          getResult() {
            return { text: "テスト音声" };
          }
        },
      }),
    });
    expect(result.meta.diarizationEnabled).toBe(false);
    expect(result.segments).toEqual([
      { start_ms: 0, end_ms: 2000, speaker: null, text: "テスト音声" },
    ]);

    await expect(
      runTranscribe(args, {
        log: () => {},
        loadSherpa: () => {
          throw new CliExitError(1, "native_load_failed", "native load failed");
        },
      }),
    ).rejects.toMatchObject({ exitCode: 1, code: "native_load_failed" });
  });
});
