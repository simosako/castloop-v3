import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stageDir = resolve(root, "dist/npm-transcribe");
const coreStageDir = resolve(root, "dist/npm");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function fail(message) {
  console.error(`smoke-pack-transcribe failed: ${message}`);
  process.exit(1);
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    ...options,
  });
  if (res.error) {
    fail(`${cmd} ${args.join(" ")} failed to spawn: ${res.error.message}`);
  }
  return res;
}

const rootPkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const stagedPkg = JSON.parse(await readFile(join(stageDir, "package.json"), "utf8"));

if (stagedPkg.name !== "@podaerie/transcribe") {
  fail(`expected package name "@podaerie/transcribe", got ${JSON.stringify(stagedPkg.name)}`);
}
if (stagedPkg.version !== rootPkg.version) {
  fail(`version mismatch: staged ${stagedPkg.version} vs root ${rootPkg.version}`);
}
const binKeys = Object.keys(stagedPkg.bin ?? {});
if (binKeys.length !== 1 || binKeys[0] !== "podaerie-transcribe") {
  fail(`expected single bin key "podaerie-transcribe", got ${JSON.stringify(stagedPkg.bin)}`);
}
if ("transcribe" in (stagedPkg.bin ?? {})) {
  fail(`generic "transcribe" bin must not be registered`);
}

for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
  const map = stagedPkg[field] ?? {};
  for (const forbidden of ["cf", "wrangler"]) {
    if (forbidden in map) fail(`forbidden dependency "${forbidden}" found in staged ${field}`);
  }
}

// Also verify core podaerie staged manifest (when present) stays free of transcription deps
if (existsSync(join(coreStageDir, "package.json"))) {
  const corePkg = JSON.parse(await readFile(join(coreStageDir, "package.json"), "utf8"));
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const map = corePkg[field] ?? {};
    for (const forbidden of ["sherpa-onnx-node", "@podaerie/transcribe"]) {
      if (forbidden in map) fail(`core podaerie ${field} must not include "${forbidden}"`);
    }
  }
}

const dryPack = run(npmCmd, ["pack", "--dry-run", "--json", stageDir], { cwd: root });
if (dryPack.status !== 0) fail(`npm pack --dry-run failed: ${dryPack.stderr || dryPack.stdout}`);
const dryInfo = JSON.parse(dryPack.stdout);
const packedFiles = new Set((dryInfo[0]?.files ?? []).map((entry) => entry.path));
const requiredFiles = [
  "package.json",
  "README.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "dist/podaerie-transcribe.mjs",
  "dist/stage-diarize.mjs",
  "dist/stage-transcribe.mjs",
];
for (const req of requiredFiles) {
  if (!packedFiles.has(req)) fail(`packed tarball missing required file: ${req}`);
}
for (const file of packedFiles) {
  if (/\.onnx$|\.tar\.bz2$/i.test(file)) {
    fail(`packed tarball must not bundle model weights: ${file}`);
  }
  if (/(^|\/)(test|tests|\.local-test|openspec|\.podaerie|credentials\.toml)(\/|$)/i.test(file)) {
    fail(`packed tarball contains excluded file: ${file}`);
  }
}

const workRoot = await mkdtemp(join(tmpdir(), "podaerie-transcribe-smoke-"));
try {
  const packOut = join(workRoot, "pack");
  const prefixDir = join(workRoot, "prefix");
  const isolatedCwd = join(workRoot, "empty-cwd");
  const cleanBin = join(workRoot, "clean-bin");
  const fakeCache = join(workRoot, "cache");
  await mkdir(packOut, { recursive: true });
  await mkdir(prefixDir, { recursive: true });
  await mkdir(isolatedCwd, { recursive: true });
  await mkdir(cleanBin, { recursive: true });

  const packed = run(npmCmd, ["pack", "--json", "--pack-destination", packOut, stageDir], { cwd: root });
  if (packed.status !== 0) fail(`npm pack failed: ${packed.stderr || packed.stdout}`);
  const packInfo = JSON.parse(packed.stdout);
  const tarballPath = join(packOut, packInfo[0].filename);

  const install = run(
    npmCmd,
    ["install", "-g", "--prefix", prefixDir, "--no-audit", "--no-fund", tarballPath],
    { cwd: isolatedCwd },
  );
  if (install.status !== 0) fail(`isolated npm install -g failed:\n${install.stdout}\n${install.stderr}`);

  const prefixBin = process.platform === "win32" ? prefixDir : join(prefixDir, "bin");
  const transcribeBin = join(prefixBin, process.platform === "win32" ? "podaerie-transcribe.cmd" : "podaerie-transcribe");
  const genericBin = join(prefixBin, process.platform === "win32" ? "transcribe.cmd" : "transcribe");

  if (!existsSync(transcribeBin)) fail(`missing installed binary: ${transcribeBin}`);
  if (existsSync(genericBin)) fail(`unexpected generic binary installed: ${genericBin}`);

  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  await symlink(process.execPath, join(cleanBin, nodeName));
  const isolatedEnv = {
    ...process.env,
    PATH: [prefixBin, cleanBin].join(delimiter),
    NODE_PATH: "",
    PODAERIE_TRANSCRIBE_CACHE_DIR: fakeCache,
  };

  const ver = run(transcribeBin, ["--version"], { cwd: isolatedCwd, env: isolatedEnv });
  if (ver.status !== 0 || ver.stdout.trim() !== rootPkg.version) {
    fail(`podaerie-transcribe --version expected "${rootPkg.version}", got exit=${ver.status} stdout=${JSON.stringify(ver.stdout)} stderr=${JSON.stringify(ver.stderr)}`);
  }

  const help = run(transcribeBin, ["--help"], { cwd: isolatedCwd, env: isolatedEnv });
  if (help.status !== 0 || !help.stdout.includes("Usage:") || !help.stdout.includes("podaerie-transcribe")) {
    fail(`podaerie-transcribe --help failed: exit=${help.status} stdout=${help.stdout} stderr=${help.stderr}`);
  }

  const status = run(transcribeBin, ["models", "status", "--json"], { cwd: isolatedCwd, env: isolatedEnv });
  if (status.status !== 0 || status.stderr.trim() !== "") {
    fail(`podaerie-transcribe models status --json failed: exit=${status.status} stderr=${JSON.stringify(status.stderr)}`);
  }
  const report = JSON.parse(status.stdout);
  if (report.version !== 1 || report.command !== "models status" || report.all_cached !== false) {
    fail(`unexpected models status --json output: ${status.stdout}`);
  }
  if (existsSync(fakeCache)) {
    fail("models status unexpectedly created the cache directory");
  }

  console.log(`Isolated npm pack smoke test passed for @podaerie/transcribe@${rootPkg.version} (single bin podaerie-transcribe, no ONNX weights, core isolated).`);
} finally {
  await rm(workRoot, { recursive: true, force: true });
}
