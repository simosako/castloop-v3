import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stageDir = resolve(root, "dist/npm");
const cliBundle = resolve(root, "dist/podaerie.mjs");
const workersDir = resolve(root, "dist/workers");

const FORBIDDEN_PACKAGES = new Set(["cf", "wrangler"]);

function assertPathExists(path, hint) {
  if (!existsSync(path)) {
    throw new Error(`Missing required artifact ${path}. ${hint}`);
  }
}

assertPathExists(cliBundle, "Run `npm run build:cli` first.");
assertPathExists(join(workersDir, "manifest.json"), "Run `npm run build:workers` first.");
assertPathExists(resolve(root, "README.md"), "README.md must exist at repository root.");
assertPathExists(resolve(root, "LICENSE"), "LICENSE must exist at repository root.");

const rootPkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const cliPkg = JSON.parse(await readFile(resolve(root, "packages/cli/package.json"), "utf8"));
const domainPkg = JSON.parse(await readFile(resolve(root, "packages/domain/package.json"), "utf8"));

const version = typeof rootPkg.version === "string" && rootPkg.version.trim() ? rootPkg.version.trim() : "";
if (!version) throw new Error("Root package.json is missing a valid version.");

const mergedDeps = {};
for (const [sourceName, pkg] of [
  ["packages/domain/package.json", domainPkg],
  ["packages/cli/package.json", cliPkg],
]) {
  const deps = pkg.dependencies ?? {};
  for (const [depName, depRange] of Object.entries(deps)) {
    if (depName === "@podaerie/domain") continue;
    if (FORBIDDEN_PACKAGES.has(depName) || depName.startsWith("@types/") || depName.startsWith("@podaerie/") || depName.startsWith("@castloop/")) {
      throw new Error(`Forbidden runtime dependency "${depName}" found in ${sourceName}.`);
    }
    if (typeof depRange !== "string" || !depRange.trim() || depRange === "latest" || depRange === "*" || depRange.startsWith("workspace:")) {
      throw new Error(`Invalid runtime dependency version "${depName}: ${String(depRange)}" in ${sourceName}. Use a semver range.`);
    }
    if (mergedDeps[depName] && mergedDeps[depName] !== depRange) {
      throw new Error(`Conflicting version range for "${depName}": ${mergedDeps[depName]} vs ${depRange}`);
    }
    mergedDeps[depName] = depRange;
  }
}

const sortedDeps = Object.fromEntries(
  Object.entries(mergedDeps).sort(([a], [b]) => a.localeCompare(b)),
);

const stagedPkg = {
  name: "@podaerie/cli",
  version,
  description: "Self-hosted podcast management and publishing CLI for Cloudflare",
  license: rootPkg.license ?? "MIT",
  type: "module",
  bin: {
    podaerie: "dist/podaerie.mjs",
    podae: "dist/podaerie.mjs",
  },
  files: [
    "dist/podaerie.mjs",
    "dist/workers/**",
    "README.md",
    "LICENSE",
  ],
  engines: rootPkg.engines ?? { node: ">=22.23.0" },
  repository: {
    type: "git",
    url: "git+https://github.com/simosako/podaerie.git",
  },
  homepage: "https://github.com/simosako/podaerie#readme",
  bugs: {
    url: "https://github.com/simosako/podaerie/issues",
  },
  keywords: [
    "podcast",
    "rss",
    "cloudflare",
    "workers",
    "r2",
    "cli",
    "podaerie",
  ],
  dependencies: sortedDeps,
};

await rm(stageDir, { recursive: true, force: true });
await mkdir(join(stageDir, "dist"), { recursive: true });
await cp(cliBundle, join(stageDir, "dist", "podaerie.mjs"));
await chmod(join(stageDir, "dist", "podaerie.mjs"), 0o755);
await cp(workersDir, join(stageDir, "dist", "workers"), { recursive: true });
await cp(resolve(root, "README.md"), join(stageDir, "README.md"));
await cp(resolve(root, "LICENSE"), join(stageDir, "LICENSE"));
await writeFile(join(stageDir, "package.json"), JSON.stringify(stagedPkg, null, 2) + "\n", "utf8");

console.log(`Staged npm package @podaerie/cli@${version} into dist/npm/ (${Object.keys(sortedDeps).length} runtime dependencies).`);
