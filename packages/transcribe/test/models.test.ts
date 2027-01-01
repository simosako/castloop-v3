import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  MODEL_MANIFEST,
  NOTICES_FILENAME,
  downloadAndActivateModel,
  ensureModels,
  extractTarBz2Safely,
  getModelSpec,
  getModelStatus,
  resolveCacheDir,
  validateTarEntries,
} from "../src/models.js";
import { CliExitError } from "../src/types.js";

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function makeFakeFetch(payload: Buffer, status = 200): typeof fetch {
  return vi.fn(async () => {
    const body = Readable.toWeb(Readable.from([payload])) as unknown as ReadableStream;
    return new Response(body, { status, statusText: status === 200 ? "OK" : "Error" });
  }) as unknown as typeof fetch;
}

describe("model manifest and cache resolution", () => {
  it("pins all three required models with real SHA-256 digests and GitHub release URLs", () => {
    expect(MODEL_MANIFEST.map((m) => m.id)).toEqual(["segmentation", "embedding", "asr"]);
    for (const model of MODEL_MANIFEST) {
      expect(model.url).toMatch(/^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\//);
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.archiveSizeBytes).toBeGreaterThan(0);
      expect(model.url).not.toContain("2025-09-09");
    }
  });

  it("resolves cache dir from explicit path, env var, XDG_CACHE_HOME, or home fallback", () => {
    expect(resolveCacheDir({}, "/home/user", "/tmp/custom")).toBe("/tmp/custom");
    expect(
      resolveCacheDir({ PODAERIE_TRANSCRIBE_CACHE_DIR: "/data/models", XDG_CACHE_HOME: "/xdg" }, "/home/user"),
    ).toBe("/data/models");
    expect(resolveCacheDir({ XDG_CACHE_HOME: "/xdg" }, "/home/user")).toBe(
      "/xdg/podaerie/transcribe/models",
    );
    expect(resolveCacheDir({}, "/home/user")).toBe("/home/user/.cache/podaerie/transcribe/models");
  });

  it("getModelStatus performs zero filesystem writes", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-models-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const missingDir = join(root, "does-not-exist");
    const status = getModelStatus(missingDir, true);
    expect(status.all_cached).toBe(false);
    expect(status.models.filter((m) => m.required)).toHaveLength(3);
    expect(existsSync(missingDir)).toBe(false);

    const asrOnly = getModelStatus(missingDir, false);
    expect(asrOnly.models.filter((m) => m.required).map((m) => m.id)).toEqual(["asr"]);
  });
});

describe("consent gate, checksum verification, offline cache, and notices", () => {
  it("refuses unconsented non-interactive download with exit code 2", async ({ onTestFinished }) => {
    const cacheDir = await mkdtemp(join(tmpdir(), "podaerie-consent-"));
    onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
    const fetchFn = makeFakeFetch(Buffer.from("x"));

    await expect(
      ensureModels({
        cacheDir,
        includeDiarization: true,
        acceptDownload: false,
        isTTY: false,
        fetchFn,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof CliExitError &&
        err.exitCode === 2 &&
        err.code === "consent_required" &&
        err.message.includes("--accept-download") &&
        err.message.includes("FunASR Model License v1.1") &&
        err.message.includes("CC BY 4.0")
      );
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it("supports interactive TTY consent confirmation and rejection", async ({ onTestFinished }) => {
    const cacheDir = await mkdtemp(join(tmpdir(), "podaerie-tty-"));
    onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
    const promptDecline = vi.fn(async () => false);
    await expect(
      ensureModels({
        cacheDir,
        includeDiarization: false,
        isTTY: true,
        promptConfirm: promptDecline,
      }),
    ).rejects.toMatchObject({ exitCode: 2, code: "consent_required" });
    expect(promptDecline).toHaveBeenCalledOnce();
  });

  it("rejects SHA-256 checksum mismatches and removes staging files", async ({ onTestFinished }) => {
    const cacheDir = await mkdtemp(join(tmpdir(), "podaerie-sha-"));
    onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
    const embSpec = getModelSpec("embedding");
    const fetchFn = makeFakeFetch(Buffer.from("corrupted payload"));

    await expect(
      downloadAndActivateModel(embSpec, cacheDir, { fetchFn, log: () => {} }),
    ).rejects.toMatchObject({ exitCode: 1, code: "checksum_mismatch" });

    expect(existsSync(join(cacheDir, embSpec.archiveName))).toBe(false);
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it("downloads raw model, verifies checksum, writes THIRD_PARTY_NOTICES.md, and hits cache offline", async ({ onTestFinished }) => {
    const cacheDir = await mkdtemp(join(tmpdir(), "podaerie-ok-"));
    onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));

    const payload = Buffer.from("fake-wespeaker-weights");
    const spec = {
      ...getModelSpec("embedding"),
      sha256: sha256(payload),
    };
    const fetchFn = makeFakeFetch(payload);
    await downloadAndActivateModel(spec, cacheDir, { fetchFn, log: () => {} });
    expect(await readFile(join(cacheDir, spec.archiveName))).toEqual(payload);

    // Pre-populate remaining required files for offline cache hit test
    for (const m of MODEL_MANIFEST) {
      for (const rel of m.requiredFiles) {
        const full = join(cacheDir, rel);
        await mkdir(join(full, ".."), { recursive: true });
        if (!existsSync(full)) await writeFile(full, "cached");
      }
    }

    const offlineFetch = vi.fn(() => {
      throw new Error("Network should not be called when cached");
    }) as unknown as typeof fetch;

    const result = await ensureModels({
      cacheDir,
      includeDiarization: true,
      acceptDownload: false,
      isTTY: false,
      fetchFn: offlineFetch,
    });
    expect(result.downloaded).toEqual([]);
    expect(result.report.all_cached).toBe(true);
    expect(offlineFetch).not.toHaveBeenCalled();

    // Verify THIRD_PARTY_NOTICES.md is emitted on download flow
    const noticeCache = await mkdtemp(join(tmpdir(), "podaerie-notices-"));
    onTestFinished(() => rm(noticeCache, { recursive: true, force: true }));
    const asrSpec = getModelSpec("asr");
    const origSha = asrSpec.sha256;
    const fakeArchive = Buffer.from("fake-archive");
    (asrSpec as { sha256: string }).sha256 = sha256(fakeArchive);
    try {
      const res = await ensureModels({
        cacheDir: noticeCache,
        includeDiarization: false,
        acceptDownload: true,
        log: () => {},
        fetchFn: makeFakeFetch(fakeArchive),
        extractFn: (_archive, staging) => {
          const dir = join(staging, asrSpec.name);
          spawnSync("mkdir", ["-p", dir]);
          spawnSync("touch", [join(dir, "model.int8.onnx"), join(dir, "tokens.txt")]);
        },
      });
      expect(res.downloaded).toEqual(["asr"]);
      expect(res.report.notices_present).toBe(true);
      const noticeText = await readFile(join(noticeCache, NOTICES_FILENAME), "utf8");
      expect(noticeText).toContain("SenseVoiceSmall");
      expect(noticeText).toContain("FunASR Model License v1.1");
      expect(noticeText).toContain("CC BY 4.0");
      expect(noticeText).toContain("Apache-2.0");
    } finally {
      (asrSpec as { sha256: string }).sha256 = origSha;
    }
  });
});

describe("safe tar.bz2 extraction", () => {
  it("rejects path traversal, absolute paths, and symlink/hardlink entries", () => {
    expect(() =>
      validateTarEntries(["model/../../etc/passwd"], ["-rw-r--r-- 0/0 10 2024-01-01 model/../../etc/passwd"], "/tmp/out"),
    ).toThrow(/path traversal/i);

    expect(() =>
      validateTarEntries(["/etc/passwd"], ["-rw-r--r-- 0/0 10 2024-01-01 /etc/passwd"], "/tmp/out"),
    ).toThrow(/absolute path/i);

    expect(() =>
      validateTarEntries(["model/link"], ["lrwxrwxrwx 0/0 0 2024-01-01 model/link -> /etc/passwd"], "/tmp/out"),
    ).toThrow(/unsafe type/i);

    expect(() =>
      validateTarEntries(["model/hlink"], ["hrw-r--r-- 0/0 0 2024-01-01 model/hlink link to /etc/passwd"], "/tmp/out"),
    ).toThrow(/unsafe type/i);

    expect(() =>
      validateTarEntries(["model/", "model/model.onnx"], ["drwxr-xr-x 0/0 0 model/", "-rw-r--r-- 0/0 10 model/model.onnx"], "/tmp/out"),
    ).not.toThrow();
  });

  it("extracts a valid .tar.bz2 archive and rejects a symlink archive", async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "podaerie-tar-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));

    const src = join(root, "src");
    const safeDir = join(src, "pkg");
    await mkdir(safeDir, { recursive: true });
    await writeFile(join(safeDir, "model.onnx"), "weights");
    const goodTar = join(root, "good.tar.bz2");
    const c1 = spawnSync("tar", ["-cjf", goodTar, "-C", src, "pkg"]);
    expect(c1.status).toBe(0);

    const outGood = join(root, "out-good");
    await mkdir(outGood);
    extractTarBz2Safely(goodTar, outGood);
    expect(await readFile(join(outGood, "pkg", "model.onnx"), "utf8")).toBe("weights");

    // Archive containing a symlink must be rejected
    const badSrc = join(root, "bad-src");
    const badPkg = join(badSrc, "pkg");
    await mkdir(badPkg, { recursive: true });
    await symlink("/etc/hosts", join(badPkg, "escape"));
    const badTar = join(root, "bad.tar.bz2");
    const c2 = spawnSync("tar", ["-cjf", badTar, "-C", badSrc, "pkg"]);
    expect(c2.status).toBe(0);

    const outBad = join(root, "out-bad");
    await mkdir(outBad);
    expect(() => extractTarBz2Safely(badTar, outBad)).toThrow(CliExitError);
    expect(existsSync(join(outBad, "pkg", "escape"))).toBe(false);
  });
});
