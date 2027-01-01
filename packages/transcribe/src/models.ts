import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
  CliExitError,
  type ModelId,
  type ModelSpec,
  type ModelsStatusReport,
  type ModelStatusEntry,
} from "./types.js";

export const MODEL_MANIFEST: readonly ModelSpec[] = [
  {
    id: "segmentation",
    name: "sherpa-onnx-pyannote-segmentation-3-0",
    archiveName: "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
    archiveType: "tar.bz2",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
    sha256: "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
    archiveSizeBytes: 6_958_444,
    requiredFiles: ["sherpa-onnx-pyannote-segmentation-3-0/model.onnx"],
    modelFiles: {
      model: "sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
    },
    license: "MIT",
    licenseUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models",
    purpose: "diarization",
    attribution: "pyannote-segmentation-3-0 (Copyright (c) 2022 CNRS, MIT License).",
  },
  {
    id: "embedding",
    name: "wespeaker_en_voxceleb_resnet34_LM",
    archiveName: "wespeaker_en_voxceleb_resnet34_LM.onnx",
    archiveType: "raw",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx",
    sha256: "ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b",
    archiveSizeBytes: 26_530_589,
    requiredFiles: ["wespeaker_en_voxceleb_resnet34_LM.onnx"],
    modelFiles: {
      model: "wespeaker_en_voxceleb_resnet34_LM.onnx",
    },
    license: "Apache-2.0 (code) / CC BY 4.0 (weights)",
    licenseUrl: "https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md",
    purpose: "diarization",
    attribution: "WeSpeaker wespeaker_en_voxceleb_resnet34_LM (code Apache-2.0, weights CC BY 4.0).",
  },
  {
    id: "asr",
    name: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17",
    archiveName: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
    archiveType: "tar.bz2",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
    sha256: "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e",
    archiveSizeBytes: 163_002_883,
    requiredFiles: [
      "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/model.int8.onnx",
      "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/tokens.txt",
    ],
    modelFiles: {
      model: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/model.int8.onnx",
      tokens: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/tokens.txt",
    },
    license: "MIT (code) / FunASR Model License v1.1 (weights; commercial use clarified in MODEL_LICENSE.md)",
    licenseUrl: "https://github.com/FunAudioLLM/SenseVoice/blob/main/MODEL_LICENSE.md",
    purpose: "asr",
    attribution: "SenseVoiceSmall (2024-07-17 int8) by FunAudioLLM / ModelScope FunASR.",
  },
];

export const NOTICES_FILENAME = "THIRD_PARTY_NOTICES.md";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function resolveCacheDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  explicit?: string,
): string {
  if (explicit?.trim()) return resolve(explicit.trim());
  const fromEnv = env.PODAERIE_TRANSCRIBE_CACHE_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  const xdg = env.XDG_CACHE_HOME?.trim();
  if (xdg) return join(resolve(xdg), "podaerie", "transcribe", "models");
  return join(home, ".cache", "podaerie", "transcribe", "models");
}

export function getRequiredModelIds(includeDiarization: boolean): ModelId[] {
  return includeDiarization ? ["segmentation", "embedding", "asr"] : ["asr"];
}

export function getModelSpec(id: ModelId): ModelSpec {
  const spec = MODEL_MANIFEST.find((m) => m.id === id);
  if (!spec) throw new Error(`Unknown model id: ${id}`);
  return spec;
}

export function getModelStatus(
  cacheDir: string,
  includeDiarization = true,
): ModelsStatusReport {
  const requiredIds = new Set(getRequiredModelIds(includeDiarization));
  const models: ModelStatusEntry[] = MODEL_MANIFEST.map((spec) => {
    const missing: string[] = [];
    const resolvedFiles: Record<string, string> = {};
    for (const rel of spec.requiredFiles) {
      const fullPath = join(cacheDir, rel);
      if (!existsSync(fullPath)) {
        missing.push(rel);
      }
    }
    resolvedFiles.model = join(cacheDir, spec.modelFiles.model);
    if (spec.modelFiles.tokens) {
      resolvedFiles.tokens = join(cacheDir, spec.modelFiles.tokens);
    }
    return {
      id: spec.id,
      name: spec.name,
      purpose: spec.purpose,
      cached: missing.length === 0,
      required: requiredIds.has(spec.id),
      archive_size_bytes: spec.archiveSizeBytes,
      sha256: spec.sha256,
      url: spec.url,
      license: spec.license,
      license_url: spec.licenseUrl,
      missing_files: missing,
      resolved_files: resolvedFiles,
    };
  });

  const requiredMissing = models.filter((m) => m.required && !m.cached);
  const noticesPath = join(cacheDir, NOTICES_FILENAME);

  return {
    cache_dir: cacheDir,
    all_cached: requiredMissing.length === 0,
    notices_present: existsSync(noticesPath),
    notices_path: noticesPath,
    total_download_bytes: requiredMissing.reduce((sum, m) => sum + m.archive_size_bytes, 0),
    models,
  };
}

export function renderThirdPartyNotices(): string {
  const lines = [
    "# Third-Party Notices (Cached Local Transcription Models)",
    "",
    "This cache directory stores models downloaded on demand by `@podaerie/transcribe`.",
    "PodAerie does not bundle model weights or `ffmpeg` in its npm packages.",
    "",
    "## Runtime",
    "",
    "- **sherpa-onnx / sherpa-onnx-node**: Apache-2.0 — https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE",
    "- **ffmpeg** (external, user-installed): environment-dependent (LGPL/GPL) — https://ffmpeg.org/",
    "",
    "## Models",
    "",
  ];
  for (const spec of MODEL_MANIFEST) {
    lines.push(`### ${spec.name}`);
    lines.push(`- Attribution: ${spec.attribution}`);
    lines.push(`- Download URL: ${spec.url}`);
    lines.push(`- Archive SHA-256: \`${spec.sha256}\``);
    lines.push(`- License: ${spec.license}`);
    lines.push(`- License reference: ${spec.licenseUrl}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function formatConsentSummary(report: ModelsStatusReport): string {
  const missing = report.models.filter((m) => m.required && !m.cached);
  const lines: string[] = [
    "Local transcription models are missing from the cache and must be downloaded before running.",
    `Cache directory: ${report.cache_dir}`,
    `Total download size: ${formatBytes(report.total_download_bytes)}`,
    "",
    "Models to download:",
  ];
  for (const m of missing) {
    lines.push(`- ${m.name} (${formatBytes(m.archive_size_bytes)})`);
    lines.push(`  URL: ${m.url}`);
    lines.push(`  SHA-256: ${m.sha256}`);
    lines.push(`  License: ${m.license}`);
    lines.push(`  Reference: ${m.license_url}`);
  }
  lines.push("");
  lines.push("Runtime components:");
  lines.push("- sherpa-onnx / sherpa-onnx-node: Apache-2.0 (https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE)");
  lines.push("- ffmpeg: invoked from system PATH (not bundled)");
  lines.push("");
  lines.push(
    `A copy of these notices will be saved to ${join(report.cache_dir, NOTICES_FILENAME)}.`,
  );
  return lines.join("\n");
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const { createReadStream } = await import("node:fs");
  await new Promise<void>((res, rej) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => res());
    stream.on("error", rej);
  });
  return hash.digest("hex");
}

export function validateTarEntries(
  paths: readonly string[],
  verboseLines: readonly string[],
  destDir: string,
): void {
  const resolvedDest = resolve(destDir);
  for (const line of verboseLines) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    const modeChar = trimmed[0];
    if (modeChar !== "-" && modeChar !== "d") {
      throw new CliExitError(
        1,
        "unsafe_archive",
        `Refusing to extract archive entry with unsafe type "${modeChar}": ${trimmed.slice(0, 120)}`,
      );
    }
  }

  for (const rawEntry of paths) {
    const entry = rawEntry.replace(/\r$/, "");
    if (!entry) continue;
    if (entry.includes("\0")) {
      throw new CliExitError(1, "unsafe_archive", "Archive entry contains a null byte.");
    }
    if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/.test(entry)) {
      throw new CliExitError(
        1,
        "unsafe_archive",
        `Refusing to extract archive entry with absolute path: ${entry}`,
      );
    }
    const segments = entry.split(/[\\/]+/);
    if (segments.some((seg) => seg === "..")) {
      throw new CliExitError(
        1,
        "unsafe_archive",
        `Refusing to extract archive entry containing path traversal: ${entry}`,
      );
    }
    const target = resolve(resolvedDest, entry);
    const rel = relative(resolvedDest, target);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new CliExitError(
        1,
        "unsafe_archive",
        `Archive entry escapes extraction directory: ${entry}`,
      );
    }
  }
}

async function assertNoSymlinks(dir: string): Promise<void> {
  const entries = await readdir(dir);
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const st = await lstat(fullPath);
    if (st.isSymbolicLink()) {
      throw new CliExitError(
        1,
        "unsafe_archive",
        `Extracted archive unexpectedly contains a symbolic link: ${entry}`,
      );
    }
    if (st.isDirectory()) {
      await assertNoSymlinks(fullPath);
    }
  }
}

export function extractTarBz2Safely(archivePath: string, stagingDir: string): void {
  const listVerbose = spawnSync("tar", ["-tvjf", archivePath], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (listVerbose.error || listVerbose.status !== 0) {
    const detail = listVerbose.error?.message || listVerbose.stderr?.trim() || `exit ${listVerbose.status}`;
    throw new CliExitError(
      1,
      "extract_failed",
      `Failed to inspect archive ${archivePath} with system tar/bzip2: ${detail}`,
    );
  }

  const listPaths = spawnSync("tar", ["-tjf", archivePath], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (listPaths.error || listPaths.status !== 0) {
    const detail = listPaths.error?.message || listPaths.stderr?.trim() || `exit ${listPaths.status}`;
    throw new CliExitError(
      1,
      "extract_failed",
      `Failed to list archive ${archivePath} with system tar/bzip2: ${detail}`,
    );
  }

  validateTarEntries(
    listPaths.stdout.split("\n"),
    listVerbose.stdout.split("\n"),
    stagingDir,
  );

  const extract = spawnSync("tar", ["-xjf", archivePath, "-C", stagingDir], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (extract.error || extract.status !== 0) {
    const detail = extract.error?.message || extract.stderr?.trim() || `exit ${extract.status}`;
    throw new CliExitError(
      1,
      "extract_failed",
      `Failed to extract archive ${archivePath}: ${detail}`,
    );
  }
}

export interface EnsureModelsOptions {
  cacheDir: string;
  includeDiarization?: boolean;
  acceptDownload?: boolean;
  isTTY?: boolean;
  promptConfirm?: (summary: string) => Promise<boolean>;
  log?: (message: string) => void;
  fetchFn?: typeof fetch;
  extractFn?: (archivePath: string, stagingDir: string) => void;
}

export async function downloadAndActivateModel(
  spec: ModelSpec,
  cacheDir: string,
  options: {
    log?: (message: string) => void;
    fetchFn?: typeof fetch;
    extractFn?: (archivePath: string, stagingDir: string) => void;
  } = {},
): Promise<void> {
  const log = options.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const fetchFn = options.fetchFn ?? fetch;
  const extractFn = options.extractFn ?? extractTarBz2Safely;

  await mkdir(cacheDir, { recursive: true });
  const stagingDir = join(cacheDir, `.staging-${spec.id}-${randomBytes(6).toString("hex")}`);
  const archivePath = join(stagingDir, spec.archiveName);
  const extractDir = join(stagingDir, "extract");

  await mkdir(extractDir, { recursive: true });
  try {
    log(`Downloading ${spec.name} (${formatBytes(spec.archiveSizeBytes)})...`);
    const response = await fetchFn(spec.url);
    if (!response.ok || !response.body) {
      throw new CliExitError(
        1,
        "download_failed",
        `Failed to download ${spec.name} from ${spec.url}: HTTP ${response.status} ${response.statusText}`,
      );
    }

    const bodyStream = Readable.fromWeb(response.body as unknown as WebReadableStream);
    await pipeline(bodyStream, createWriteStream(archivePath));

    const actualSha = await sha256File(archivePath);
    if (actualSha.toLowerCase() !== spec.sha256.toLowerCase()) {
      throw new CliExitError(
        1,
        "checksum_mismatch",
        `SHA-256 checksum mismatch for ${spec.name}: expected ${spec.sha256}, got ${actualSha}`,
        { model: spec.id, expected: spec.sha256, actual: actualSha },
      );
    }
    log(`Verified SHA-256 for ${spec.name}.`);

    if (spec.archiveType === "raw") {
      const targetPath = join(cacheDir, spec.archiveName);
      await mkdir(dirname(targetPath), { recursive: true });
      await rename(archivePath, targetPath);
    } else {
      log(`Extracting ${spec.name}...`);
      extractFn(archivePath, extractDir);
      await assertNoSymlinks(extractDir);

      for (const rel of spec.requiredFiles) {
        const candidate = join(extractDir, rel);
        try {
          const st = await stat(candidate);
          if (!st.isFile()) {
            throw new Error("not a file");
          }
        } catch {
          throw new CliExitError(
            1,
            "extract_incomplete",
            `Extracted archive for ${spec.name} is missing required file: ${rel}`,
          );
        }
      }

      const stagedTopDir = join(extractDir, spec.name);
      const targetTopDir = join(cacheDir, spec.name);
      const backupDir = join(cacheDir, `.backup-${spec.id}-${randomBytes(6).toString("hex")}`);
      let movedBackup = false;
      try {
        if (existsSync(targetTopDir)) {
          await rename(targetTopDir, backupDir);
          movedBackup = true;
        }
        await rename(stagedTopDir, targetTopDir);
        if (movedBackup) {
          await rm(backupDir, { recursive: true, force: true });
        }
      } catch (err) {
        if (movedBackup && !existsSync(targetTopDir) && existsSync(backupDir)) {
          await rename(backupDir, targetTopDir).catch(() => undefined);
        }
        throw err;
      }
    }
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}

export async function ensureModels(
  options: EnsureModelsOptions,
): Promise<{ report: ModelsStatusReport; downloaded: ModelId[] }> {
  const includeDiarization = options.includeDiarization ?? true;
  const log = options.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const status = getModelStatus(options.cacheDir, includeDiarization);

  if (status.all_cached) {
    return { report: status, downloaded: [] };
  }

  const summary = formatConsentSummary(status);
  let consented = Boolean(options.acceptDownload);

  if (!consented) {
    if (options.isTTY && options.promptConfirm) {
      consented = await options.promptConfirm(summary);
    }
  }

  if (!consented) {
    throw new CliExitError(
      2,
      "consent_required",
      `${summary}\n\nRe-run interactively to confirm or pass --accept-download to download these models.`,
      {
        cache_dir: status.cache_dir,
        total_download_bytes: status.total_download_bytes,
        missing_models: status.models.filter((m) => m.required && !m.cached).map((m) => m.id),
      },
    );
  }

  const downloaded: ModelId[] = [];
  for (const entry of status.models) {
    if (!entry.required || entry.cached) continue;
    const spec = getModelSpec(entry.id);
    await downloadAndActivateModel(spec, options.cacheDir, {
      log,
      fetchFn: options.fetchFn,
      extractFn: options.extractFn,
    });
    downloaded.push(spec.id);
  }

  await mkdir(options.cacheDir, { recursive: true });
  await writeFile(
    join(options.cacheDir, NOTICES_FILENAME),
    renderThirdPartyNotices(),
    "utf8",
  );

  return {
    report: getModelStatus(options.cacheDir, includeDiarization),
    downloaded,
  };
}
