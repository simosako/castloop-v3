import { existsSync, openSync, closeSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkFfmpeg,
  convertToWav16kMono,
  withTempWorkDir,
} from "../src/ffmpeg.js";
import { parseWavHeader, readWavSlice, splitLongSegment } from "../src/wav.js";

function createTestWav(sampleRate: number, samples: Int16Array): Buffer {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], 44 + i * 2);
  }
  return buf;
}

describe("ffmpeg helper", () => {
  it("reports actionable install guidance when ffmpeg is missing", () => {
    const missingSpawn = vi.fn(() => ({
      error: Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" }),
      status: null,
      stdout: "",
      stderr: "",
    })) as unknown as typeof spawnSync;

    const status = checkFfmpeg(missingSpawn);
    expect(status.available).toBe(false);
    expect(status.guidance).toContain("apt-get install ffmpeg");
    expect(status.guidance).toContain("brew install ffmpeg");

    expect(() => convertToWav16kMono("in.mp3", "out.wav", missingSpawn)).toThrow(
      /ffmpeg is required on PATH/,
    );
  });

  it("invokes ffmpeg with 16 kHz mono PCM WAV arguments", () => {
    const okSpawn = vi.fn(() => ({
      status: 0,
      stdout: "ffmpeg version 6.1.1\n",
      stderr: "",
    })) as unknown as typeof spawnSync;

    const status = checkFfmpeg(okSpawn);
    expect(status.available).toBe(true);
    expect(status.version).toBe("ffmpeg version 6.1.1");

    convertToWav16kMono("input.mp3", "out.wav", okSpawn);
    expect(okSpawn).toHaveBeenLastCalledWith(
      "ffmpeg",
      ["-y", "-i", "input.mp3", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "out.wav"],
      expect.any(Object),
    );
  });

  it("cleans up temp work directory on success and failure unless keepTemp is true", async () => {
    let seenSuccess = "";
    const ok = await withTempWorkDir({}, async (dir) => {
      seenSuccess = dir;
      await writeFile(join(dir, "temp.wav"), "data");
      return 42;
    });
    expect(ok.result).toBe(42);
    expect(ok.cleaned).toBe(true);
    expect(existsSync(seenSuccess)).toBe(false);

    let seenFail = "";
    await expect(
      withTempWorkDir({}, async (dir) => {
        seenFail = dir;
        await writeFile(join(dir, "temp.wav"), "data");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(seenFail)).toBe(false);

    const kept = await withTempWorkDir({ keepTemp: true }, async (dir) => {
      await writeFile(join(dir, "temp.wav"), "data");
      return "kept";
    });
    expect(kept.cleaned).toBe(false);
    expect(existsSync(join(kept.workDir, "temp.wav"))).toBe(true);
    await rm(kept.workDir, { recursive: true, force: true });
  });
});

describe("wav reader and chunk splitter", () => {
  it("parses header, reads normalized Float32 slices, and splits at low-RMS window", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-wav-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));

    const sr = 16000;
    const totalSec = 25;
    const samples = new Int16Array(sr * totalSec);
    for (let i = 0; i < samples.length; i++) {
      const sec = i / sr;
      // Quiet dip around 14.0-14.5s inside [10s, 20s] search window
      const amp = sec >= 14.0 && sec <= 14.5 ? 10 : 10000;
      samples[i] = i % 2 === 0 ? amp : -amp;
    }

    const wavPath = join(root, "test.wav");
    await writeFile(wavPath, createTestWav(sr, samples));

    const info = parseWavHeader(wavPath);
    expect(info.sampleRate).toBe(16000);
    expect(info.numChannels).toBe(1);
    expect(info.bitsPerSample).toBe(16);
    expect(info.durationSec).toBeCloseTo(25, 3);

    const fd = openSync(wavPath, "r");
    try {
      const slice = readWavSlice(fd, info, 0, 100);
      expect(slice.length).toBe(100);
      expect(slice[0]).toBeCloseTo(10000 / 32768, 4);

      const shortParts = splitLongSegment(fd, info, 0, 5, 20, 10);
      expect(shortParts).toEqual([{ start: 0, end: 5 }]);

      const longParts = splitLongSegment(fd, info, 0, 25, 20, 10);
      expect(longParts.length).toBe(2);
      expect(longParts[0].end).toBeGreaterThanOrEqual(13.9);
      expect(longParts[0].end).toBeLessThanOrEqual(14.6);
      expect(longParts[1].start).toBeCloseTo(longParts[0].end, 5);
      expect(longParts[1].end).toBeCloseTo(25, 5);
    } finally {
      closeSync(fd);
    }
  });

  it("rejects non-WAV files", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-wav-bad-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const badPath = join(root, "bad.wav");
    await writeFile(badPath, "not a wav file at all");
    expect(() => parseWavHeader(badPath)).toThrow(/Not a RIFF\/WAVE/);
  });
});
