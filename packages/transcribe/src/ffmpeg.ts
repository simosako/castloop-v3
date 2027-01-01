import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliExitError } from "./types.js";

export interface FfmpegCheckResult {
  available: boolean;
  path: string | null;
  version: string | null;
  guidance: string | null;
}

export const FFMPEG_INSTALL_GUIDANCE = [
  "ffmpeg is required on PATH to convert input audio to 16 kHz mono PCM WAV.",
  "@podaerie/transcribe does not bundle ffmpeg. Install it using your platform package manager:",
  "  - Ubuntu/Debian: sudo apt-get install ffmpeg",
  "  - macOS (Homebrew): brew install ffmpeg",
  "  - Windows (winget): winget install Gyan.FFmpeg",
].join("\n");

export function checkFfmpeg(
  spawnFn: typeof spawnSync = spawnSync,
): FfmpegCheckResult {
  const res = spawnFn("ffmpeg", ["-version"], {
    encoding: "utf8",
    timeout: 10_000,
  });

  if (res.error || res.status !== 0) {
    return {
      available: false,
      path: null,
      version: null,
      guidance: FFMPEG_INSTALL_GUIDANCE,
    };
  }

  const firstLine = (res.stdout ?? "").split(/\r?\n/)[0]?.trim() || null;
  return {
    available: true,
    path: "ffmpeg",
    version: firstLine,
    guidance: null,
  };
}

export function convertToWav16kMono(
  inputAudioPath: string,
  outputWavPath: string,
  spawnFn: typeof spawnSync = spawnSync,
): void {
  const res = spawnFn(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputAudioPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      outputWavPath,
    ],
    {
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
    },
  );

  if (res.error) {
    const isMissing = (res.error as NodeJS.ErrnoException).code === "ENOENT";
    throw new CliExitError(
      1,
      isMissing ? "ffmpeg_missing" : "ffmpeg_failed",
      isMissing
        ? FFMPEG_INSTALL_GUIDANCE
        : `Failed to invoke ffmpeg: ${res.error.message}`,
    );
  }

  if (res.status !== 0) {
    const stderrTail = (res.stderr ?? "").trim().split(/\r?\n/).slice(-6).join("\n");
    throw new CliExitError(
      1,
      "ffmpeg_failed",
      `ffmpeg exited with status ${res.status} while converting ${inputAudioPath}${stderrTail ? `:\n${stderrTail}` : ""}`,
    );
  }
}

export async function withTempWorkDir<T>(
  options: { keepTemp?: boolean; prefix?: string },
  fn: (workDir: string) => Promise<T>,
): Promise<{ result: T; workDir: string; cleaned: boolean }> {
  const workDir = await mkdtemp(join(tmpdir(), options.prefix ?? "podaerie-transcribe-"));
  let result!: T;
  let failed = false;
  let error: unknown;
  try {
    result = await fn(workDir);
  } catch (err) {
    failed = true;
    error = err;
  }

  let cleaned = false;
  if (!options.keepTemp) {
    await rm(workDir, { recursive: true, force: true });
    cleaned = true;
  }

  if (failed) {
    throw error;
  }
  return { result, workDir, cleaned };
}
