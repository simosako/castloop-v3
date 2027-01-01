import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stageDir = resolve(root, "dist/npm-transcribe");
const buildDir = resolve(root, "dist/transcribe");
const pkgDir = resolve(root, "packages/transcribe");

const FORBIDDEN_PACKAGES = new Set(["cf", "wrangler"]);

function assertPathExists(path, hint) {
  if (!existsSync(path)) {
    throw new Error(`Missing required artifact ${path}. ${hint}`);
  }
}

assertPathExists(join(buildDir, "podaerie-transcribe.mjs"), "Run `npm run build:transcribe` first.");
assertPathExists(join(buildDir, "stage-diarize.mjs"), "Run `npm run build:transcribe` first.");
assertPathExists(join(buildDir, "stage-transcribe.mjs"), "Run `npm run build:transcribe` first.");
assertPathExists(join(pkgDir, "README.md"), "packages/transcribe/README.md must exist.");
assertPathExists(join(pkgDir, "THIRD_PARTY_NOTICES.md"), "packages/transcribe/THIRD_PARTY_NOTICES.md must exist.");
assertPathExists(resolve(root, "LICENSE"), "LICENSE must exist at repository root.");

const rootPkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const transcribePkg = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8"));

const version = typeof rootPkg.version === "string" && rootPkg.version.trim() ? rootPkg.version.trim() : "";
if (!version) throw new Error("Root package.json is missing a valid version.");

const deps = transcribePkg.dependencies ?? {};
const sortedDeps = {};
for (const [depName, depRange] of Object.entries(deps).sort(([a], [b]) => a.localeCompare(b))) {
  if (FORBIDDEN_PACKAGES.has(depName) || depName.startsWith("@types/") || depName.startsWith("@podaerie/") || depName.startsWith("@castloop/")) {
    throw new Error(`Forbidden runtime dependency "${depName}" found in packages/transcribe/package.json.`);
  }
  if (typeof depRange !== "string" || !depRange.trim() || depRange === "latest" || depRange === "*" || depRange.startsWith("workspace:")) {
    throw new Error(`Invalid runtime dependency version "${depName}: ${String(depRange)}" in packages/transcribe/package.json.`);
  }
  sortedDeps[depName] = depRange;
}

const stagedPkg = {
  name: "@podaerie/transcribe",
  version,
  description: transcribePkg.description ?? "Optional CPU-only local audio transcription and speaker diarization CLI for PodAerie",
  license: rootPkg.license ?? "MIT",
  type: "module",
  bin: {
    "podaerie-transcribe": "dist/podaerie-transcribe.mjs",
  },
  files: [
    "dist/podaerie-transcribe.mjs",
    "dist/stage-diarize.mjs",
    "dist/stage-transcribe.mjs",
    "README.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
  ],
  engines: rootPkg.engines ?? { node: ">=22.23.0" },
  repository: {
    type: "git",
    url: "git+https://github.com/simosako/podaerie.git",
    directory: "packages/transcribe",
  },
  homepage: "https://github.com/simosako/podaerie/tree/main/packages/transcribe#readme",
  bugs: {
    url: "https://github.com/simosako/podaerie/issues",
  },
  keywords: [
    "podcast",
    "transcription",
    "diarization",
    "sherpa-onnx",
    "sense-voice",
    "cli",
    "podaerie",
  ],
  dependencies: sortedDeps,
};

await rm(stageDir, { recursive: true, force: true });
await mkdir(join(stageDir, "dist"), { recursive: true });
await cp(join(buildDir, "podaerie-transcribe.mjs"), join(stageDir, "dist", "podaerie-transcribe.mjs"));
await chmod(join(stageDir, "dist", "podaerie-transcribe.mjs"), 0o755);
await cp(join(buildDir, "stage-diarize.mjs"), join(stageDir, "dist", "stage-diarize.mjs"));
await cp(join(buildDir, "stage-transcribe.mjs"), join(stageDir, "dist", "stage-transcribe.mjs"));
await cp(join(pkgDir, "README.md"), join(stageDir, "README.md"));
await cp(join(pkgDir, "THIRD_PARTY_NOTICES.md"), join(stageDir, "THIRD_PARTY_NOTICES.md"));
await cp(resolve(root, "LICENSE"), join(stageDir, "LICENSE"));
await writeFile(join(stageDir, "package.json"), JSON.stringify(stagedPkg, null, 2) + "\n", "utf8");

console.log(`Staged npm package @podaerie/transcribe@${version} into dist/npm-transcribe/ (${Object.keys(sortedDeps).length} runtime dependencies).`);
