import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/main.js";
import { MODEL_MANIFEST } from "../src/models.js";

async function populateFakeCache(cacheDir: string): Promise<void> {
  for (const spec of MODEL_MANIFEST) {
    for (const rel of spec.requiredFiles) {
      const full = join(cacheDir, rel);
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, "fake-model");
    }
  }
}

function capture() {
  let stdout = "";
  let stderr = "";
  return {
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    stdoutFn: (s: string) => {
      stdout += s;
    },
    stderrFn: (s: string) => {
      stderr += s;
    },
  };
}

describe("podaerie-transcribe CLI", () => {
  it("supports --help and --version", async () => {
    const h = capture();
    expect(await runCli(["--help"], { stdout: h.stdoutFn, stderr: h.stderrFn })).toBe(0);
    expect(h.stdout).toContain("Usage:");
    expect(h.stdout).toContain("podaerie-transcribe");

    const v = capture();
    expect(await runCli(["--version"], { stdout: v.stdoutFn, stderr: v.stderrFn })).toBe(0);
    expect(v.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("models status --json writes clean JSON stdout and touches nothing on disk", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-cli-status-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const cacheDir = join(root, "never-created");

    const io = capture();
    const code = await runCli(
      ["models", "status", "--json", "--cache-dir", cacheDir],
      { stdout: io.stdoutFn, stderr: io.stderrFn },
    );
    expect(code).toBe(0);
    expect(io.stderr).toBe("");
    const parsed = JSON.parse(io.stdout);
    expect(parsed.command).toBe("models status");
    expect(parsed.all_cached).toBe(false);
    expect(existsSync(cacheDir)).toBe(false);
  });

  it("rejects invalid inputs and flags with exit code 2 before ffmpeg or downloads", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-cli-bad-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const audio = join(root, "ep.mp3");
    await writeFile(audio, "audio");
    const checkFfmpegFn = vi.fn(() => ({ available: false, path: null, version: null, guidance: "install ffmpeg" }));

    for (const args of [
      [join(root, "missing.mp3")],
      [audio, "--speakers", "0"],
      [audio, "--speakers", "two"],
      [audio, "--language", "es"],
      [audio, "--no-diarize", "--speakers", "2"],
      [audio, "--unknown-flag"],
    ]) {
      const io = capture();
      const code = await runCli(args, {
        stdout: io.stdoutFn,
        stderr: io.stderrFn,
        checkFfmpegFn,
      });
      expect(code, args.join(" ")).toBe(2);
    }
    expect(checkFfmpegFn).not.toHaveBeenCalled();
  });

  it("dry-run reports prerequisites without downloading or creating output dirs", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-cli-dry-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const audio = join(root, "ep.mp3");
    const outDir = join(root, "out-never-created");
    const cacheDir = join(root, "cache-never-created");
    await writeFile(audio, "audio");

    const io = capture();
    const code = await runCli(
      [audio, "--out-dir", outDir, "--cache-dir", cacheDir, "--dry-run", "--json"],
      {
        stdout: io.stdoutFn,
        stderr: io.stderrFn,
        checkFfmpegFn: () => ({ available: false, path: null, version: null, guidance: "install ffmpeg" }),
      },
    );
    expect(code).toBe(0);
    const report = JSON.parse(io.stdout);
    expect(report.dry_run).toBe(true);
    expect(report.ffmpeg.available).toBe(false);
    expect(report.models.all_cached).toBe(false);
    expect(existsSync(outDir)).toBe(false);
    expect(existsSync(cacheDir)).toBe(false);
  });

  it("protects existing outputs unless --force is passed", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-cli-protect-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const audio = join(root, "ep.mp3");
    const outDir = join(root, "out");
    await mkdir(outDir);
    await writeFile(audio, "audio");
    await writeFile(join(outDir, "transcript.md"), "existing transcript");

    const io = capture();
    const code = await runCli([audio, "--out-dir", outDir], {
      stdout: io.stdoutFn,
      stderr: io.stderrFn,
    });
    expect(code).toBe(2);
    expect(io.stderr).toContain("--force");
    expect(await readFile(join(outDir, "transcript.md"), "utf8")).toBe("existing transcript");
  });

  it("writes version 1 transcript.json, unproofread transcript.md, and clean --json stdout", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-cli-run-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const audio = join(root, "ep.mp3");
    const outDir = join(root, "out");
    const cacheDir = join(root, "cache");
    await writeFile(audio, "fake-mp3-bytes");
    await populateFakeCache(cacheDir);

    const syncRunStage = vi.fn((scriptName: string, args: string[]) => {
      const outIdx = args.indexOf("--out");
      const outPath = args[outIdx + 1];
      if (scriptName === "stage-diarize.mjs") {
        writeFileSync(
          outPath,
          JSON.stringify({
            meta: { durationSec: 12.5, numClusters: 2 },
            segments: [
              { start: 0, end: 6, speaker: 0 },
              { start: 6.5, end: 12.5, speaker: 1 },
            ],
          }),
        );
      } else {
        writeFileSync(
          outPath,
          JSON.stringify({
            meta: { durationSec: 12.5, diarizationEnabled: true },
            segments: [
              { start_ms: 0, end_ms: 6000, speaker: "SPEAKER_00", text: "こんにちは" },
              { start_ms: 6500, end_ms: 12500, speaker: "SPEAKER_01", text: "よろしくお願いします" },
            ],
          }),
        );
      }
    });

    const io = capture();
    const code = await runCli(
      [audio, "--out-dir", outDir, "--cache-dir", cacheDir, "--speakers", "2", "--language", "ja", "--json"],
      {
        stdout: io.stdoutFn,
        stderr: io.stderrFn,
        isTTY: false,
        checkFfmpegFn: () => ({ available: true, path: "ffmpeg", version: "ffmpeg 6.1", guidance: null }),
        convertWavFn: () => {},
        runStageFn: syncRunStage,
      },
    );

    expect(code).toBe(0);
    expect(io.stderr).toContain("[ffmpeg]");
    const summary = JSON.parse(io.stdout);
    expect(summary.version).toBe(1);
    expect(summary.status).toBe("ok");
    expect(summary.segment_count).toBe(2);
    expect(summary.speakers).toHaveLength(2);
    expect(summary.temp_dir).toBeNull();

    const doc = JSON.parse(await readFile(join(outDir, "transcript.json"), "utf8"));
    expect(doc.version).toBe(1);
    expect(doc.engine).toBe("sherpa-onnx-sense-voice");
    expect(doc.options).toEqual({
      language: "ja",
      speakers_requested: 2,
      diarization_enabled: true,
    });
    expect(doc.audio.filename).toBe("ep.mp3");
    expect(doc.audio.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.segments).toHaveLength(2);

    const md = await readFile(join(outDir, "transcript.md"), "utf8");
    expect(md).toContain("unproofread");
    expect(md).toContain("### [00:00 - 00:06] SPEAKER_00");
    expect(md).toContain("こんにちは");
    expect(md).toContain("### [00:06 - 00:12] SPEAKER_01");
  });
});
