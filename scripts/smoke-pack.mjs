import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stageDir = resolve(root, "dist/npm");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function fail(message) {
  console.error(`smoke-pack failed: ${message}`);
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

if (stagedPkg.name !== "@podaerie/cli") fail(`expected package name "@podaerie/cli", got ${JSON.stringify(stagedPkg.name)}`);
if (stagedPkg.version !== rootPkg.version) fail(`version mismatch: staged ${stagedPkg.version} vs root ${rootPkg.version}`);
if (stagedPkg.bin?.podaerie !== "dist/podaerie.mjs" || stagedPkg.bin?.podae !== "dist/podaerie.mjs") {
  fail(`unexpected bin mapping: ${JSON.stringify(stagedPkg.bin)}`);
}

for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
  const map = stagedPkg[field] ?? {};
  for (const forbidden of ["cf", "wrangler", "sherpa-onnx-node", "@podaerie/transcribe"]) {
    if (forbidden in map) fail(`forbidden dependency "${forbidden}" found in staged ${field}`);
  }
  for (const [dep, range] of Object.entries(map)) {
    if (typeof range !== "string" || range === "latest" || range === "*" || range.startsWith("workspace:")) {
      fail(`invalid dependency range "${dep}: ${String(range)}" in staged ${field}`);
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
  "dist/podaerie.mjs",
  "dist/workers/manifest.json",
  "dist/workers/placeholder.mjs",
  "dist/workers/copier.mjs",
  "dist/workers/management.mjs",
  "dist/workers/delivery.mjs",
];
for (const req of requiredFiles) {
  if (!packedFiles.has(req)) fail(`packed tarball missing required file: ${req}`);
}
for (const file of packedFiles) {
  if (/(^|\/)(test|tests|\.local-test|openspec|\.podaerie|credentials\.toml)(\/|$)/i.test(file)) {
    fail(`packed tarball contains excluded file: ${file}`);
  }
}

const workRoot = await mkdtemp(join(tmpdir(), "podaerie-pack-smoke-"));
try {
  const packOut = join(workRoot, "pack");
  const prefixDir = join(workRoot, "prefix");
  const isolatedCwd = join(workRoot, "empty-cwd");
  const cleanBin = join(workRoot, "clean-bin");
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
  const installedRoot = process.platform === "win32"
    ? join(prefixDir, "node_modules", "@podaerie", "cli")
    : join(prefixDir, "lib", "node_modules", "@podaerie", "cli");
  const installedCf = process.platform === "win32"
    ? join(prefixDir, "node_modules", "cf")
    : join(prefixDir, "lib", "node_modules", "cf");

  if (existsSync(installedCf)) fail("cf was unexpectedly installed into the isolated global prefix");
  for (const rel of ["dist/workers/manifest.json", "dist/workers/placeholder.mjs", "dist/workers/copier.mjs", "dist/workers/management.mjs", "dist/workers/delivery.mjs"]) {
    if (!existsSync(join(installedRoot, rel))) fail(`installed package missing ${rel}`);
  }

  // Expose ONLY node and the installed podaerie/podae bins on PATH so global cf is guaranteed absent.
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  await symlink(process.execPath, join(cleanBin, nodeName));
  const isolatedEnv = {
    ...process.env,
    PATH: [prefixBin, cleanBin].join(delimiter),
    NODE_PATH: "",
  };

  for (const binName of ["podaerie", "podae"]) {
    const ver = run(join(prefixBin, binName), ["--version"], { cwd: isolatedCwd, env: isolatedEnv });
    if (ver.status !== 0 || ver.stdout.trim() !== rootPkg.version) {
      fail(`${binName} --version expected "${rootPkg.version}", got exit=${ver.status} stdout=${JSON.stringify(ver.stdout)} stderr=${JSON.stringify(ver.stderr)}`);
    }
    const help = run(join(prefixBin, binName), ["setup", "--help"], { cwd: isolatedCwd, env: isolatedEnv });
    if (help.status !== 0 || !help.stdout.includes("Usage: podaerie setup")) {
      fail(`${binName} setup --help failed: exit=${help.status} stdout=${help.stdout} stderr=${help.stderr}`);
    }
  }

  // Verify podaerie doctor works without cf on PATH and does not create files in an empty directory.
  const doctorEmpty = run(join(prefixBin, "podaerie"), ["doctor", "--json"], { cwd: isolatedCwd, env: isolatedEnv });
  if (doctorEmpty.status !== 1) {
    fail(`podaerie doctor --json in empty dir expected exit 1, got ${doctorEmpty.status}: ${doctorEmpty.stdout}\n${doctorEmpty.stderr}`);
  }
  if (doctorEmpty.stderr.trim() !== "") {
    fail(`podaerie doctor --json unexpectedly wrote to stderr: ${doctorEmpty.stderr}`);
  }
  let doctorReport;
  try {
    doctorReport = JSON.parse(doctorEmpty.stdout);
  } catch {
    fail(`podaerie doctor --json produced invalid JSON: ${doctorEmpty.stdout}`);
  }
  if (
    doctorReport.version !== 1 ||
    doctorReport.command !== "doctor" ||
    doctorReport.exit_code !== 1 ||
    doctorReport.issues?.[0]?.code !== "workspace_not_initialized" ||
    !doctorReport.data?.notes?.some((note) => note.includes("podaerie setup"))
  ) {
    fail(`unexpected podaerie doctor --json report: ${doctorEmpty.stdout}`);
  }
  if (existsSync(join(isolatedCwd, ".podaerie")) || existsSync(join(isolatedCwd, "AGENTS.md"))) {
    fail("podaerie doctor unexpectedly created files in an uninitialized directory");
  }

  const init = run(join(prefixBin, "podaerie"), ["init"], { cwd: isolatedCwd, env: isolatedEnv });
  if (init.status !== 0) fail("installed podaerie init failed");
  const guide = await readFile(join(isolatedCwd, "AGENTS.md"), "utf8");
  if (
    !guide.includes("podaerie show list") ||
    !guide.includes("npx skills add simosako/podaerie") ||
    !guide.includes("production/<show-id>/GUIDE.md") ||
    !guide.includes("podaerie-editorial") ||
    !guide.includes("production/<show-id>/episodes/<episode-key>/") ||
    !guide.includes("podaerie-produce")
  ) {
    fail("installed podaerie init produced an incomplete workspace guide");
  }

  const checkHelp = run(join(prefixBin, "podaerie"), ["check", "--help"], { cwd: isolatedCwd, env: isolatedEnv });
  if (checkHelp.status !== 0 || !checkHelp.stdout.includes("--episode")) {
    fail(`installed podaerie check --help missing --episode: exit=${checkHelp.status} stdout=${checkHelp.stdout}`);
  }
  const checkInvalidEpisode = run(
    join(prefixBin, "podaerie"),
    ["check", "--episode", "e-01234567", "--json"],
    { cwd: isolatedCwd, env: isolatedEnv },
  );
  if (checkInvalidEpisode.status !== 2 || checkInvalidEpisode.stderr.trim() !== "") {
    fail(`installed podaerie check --episode without --delivery expected exit 2, got ${checkInvalidEpisode.status}`);
  }
  let checkInvalidReport;
  try {
    checkInvalidReport = JSON.parse(checkInvalidEpisode.stdout);
  } catch {
    fail(`installed podaerie check --episode --json produced invalid JSON: ${checkInvalidEpisode.stdout}`);
  }
  if (checkInvalidReport.version !== 1 || checkInvalidReport.exit_code !== 2 || checkInvalidReport.code !== "invalid_selector") {
    fail(`unexpected installed podaerie check --episode --json report: ${checkInvalidEpisode.stdout}`);
  }

  const dryRunNoCf = run(
    join(prefixBin, "podaerie"),
    ["setup", "--prefix", "test-show", "--dry-run"],
    { cwd: isolatedCwd, env: isolatedEnv },
  );
  const combined = `${dryRunNoCf.stdout}\n${dryRunNoCf.stderr}`;
  if (dryRunNoCf.status === 0) fail("podaerie setup --dry-run unexpectedly exited 0 without cf on PATH");
  if (/ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module/i.test(combined)) {
    fail(`podaerie setup failed with module resolution error instead of cf guidance:\n${combined}`);
  }
  if (!combined.includes("npm install -g cf")) {
    fail(`podaerie setup without cf did not print cf install guidance:\n${combined}`);
  }

  console.log(`Isolated npm pack smoke test passed for @podaerie/cli@${rootPkg.version} (podaerie + podae bins, dist/workers present, cf excluded).`);
} finally {
  await rm(workRoot, { recursive: true, force: true });
}
