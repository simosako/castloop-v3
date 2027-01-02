import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const PUBLISHED_DEP_SECTIONS = ["dependencies", "optionalDependencies", "peerDependencies"];
const PUBLISHED_WORKSPACES = new Set(["cli", "domain", "transcribe"]);
const CORE_WORKSPACES = new Set(["cli", "domain"]);
const FORBIDDEN_PUBLISHED_DEPS = new Set(["cf", "wrangler"]);
const FORBIDDEN_CORE_DEPS = new Set(["sherpa-onnx-node", "@podaerie/transcribe"]);
const WRANGLER_CONFIGS = [
  "packages/worker/wrangler.jsonc",
  "packages/worker/wrangler.copier.jsonc",
  "packages/delivery/wrangler.jsonc",
];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function checkNoLatestSpecs(manifest, label, errors) {
  for (const section of DEP_SECTIONS) {
    const deps = manifest[section];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || !spec.trim()) {
        errors.push(`${label} (${section}.${name}) has an empty dependency spec`);
        continue;
      }
      if (spec.trim() === "latest") {
        errors.push(`${label} (${section}.${name}) uses "latest"; specify an explicit semver range instead`);
      }
    }
  }
}

export function checkRepoHygiene(rootDir) {
  const errors = [];
  const rootPkgPath = join(rootDir, "package.json");
  const rootPkg = readJson(rootPkgPath);
  const rootVersion = typeof rootPkg.version === "string" ? rootPkg.version.trim() : "";

  if (!SEMVER_PATTERN.test(rootVersion)) {
    errors.push(`package.json has invalid version "${String(rootPkg.version ?? "")}"`);
  }
  checkNoLatestSpecs(rootPkg, "package.json", errors);

  const packagesDir = join(rootDir, "packages");
  const workspaceDirs = existsSync(packagesDir)
    ? readdirSync(packagesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(packagesDir, entry.name, "package.json")))
        .map((entry) => entry.name)
        .sort()
    : [];

  const versionedWorkspaces = [];
  for (const dir of workspaceDirs) {
    const relPath = `packages/${dir}/package.json`;
    const pkg = readJson(join(rootDir, relPath));
    checkNoLatestSpecs(pkg, relPath, errors);

    if (pkg.version !== undefined) {
      versionedWorkspaces.push(dir);
      if (pkg.version !== rootVersion) {
        errors.push(`${relPath} version "${String(pkg.version)}" does not match root package.json version "${rootVersion}"`);
      }
    }

    if (PUBLISHED_WORKSPACES.has(dir)) {
      for (const section of PUBLISHED_DEP_SECTIONS) {
        const deps = pkg[section];
        if (!deps || typeof deps !== "object") continue;
        for (const depName of Object.keys(deps)) {
          if (FORBIDDEN_PUBLISHED_DEPS.has(depName)) {
            errors.push(`${relPath} (${section}) must not depend on "${depName}"`);
          }
          if (CORE_WORKSPACES.has(dir) && FORBIDDEN_CORE_DEPS.has(depName)) {
            errors.push(`${relPath} (${section}) must not depend on optional transcription package "${depName}"`);
          }
        }
      }
    }
  }

  const lockPath = join(rootDir, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath);
    if (lock.version !== rootVersion) {
      errors.push(`package-lock.json version "${String(lock.version)}" does not match root package.json version "${rootVersion}"`);
    }
    const lockPackages = lock.packages && typeof lock.packages === "object" ? lock.packages : {};
    if (lockPackages[""]?.version !== rootVersion) {
      errors.push(
        `package-lock.json packages[""].version "${String(lockPackages[""]?.version)}" does not match root version "${rootVersion}"`,
      );
    }
    for (const dir of versionedWorkspaces) {
      const key = `packages/${dir}`;
      if (lockPackages[key]?.version !== rootVersion) {
        errors.push(
          `package-lock.json packages["${key}"].version "${String(lockPackages[key]?.version)}" does not match root version "${rootVersion}"`,
        );
      }
    }
  }

  const compatDates = new Map();
  for (const relPath of WRANGLER_CONFIGS) {
    const fullPath = join(rootDir, relPath);
    if (!existsSync(fullPath)) {
      errors.push(`Missing Wrangler config: ${relPath}`);
      continue;
    }
    const config = readJson(fullPath);
    const date = typeof config.compatibility_date === "string" ? config.compatibility_date.trim() : "";
    if (!DATE_PATTERN.test(date)) {
      errors.push(`${relPath} has invalid compatibility_date "${String(config.compatibility_date ?? "")}"`);
      continue;
    }
    compatDates.set(relPath, date);
  }

  const uniqueDates = new Set(compatDates.values());
  if (uniqueDates.size > 1) {
    const detail = [...compatDates.entries()].map(([file, date]) => `${file}=${date}`).join(", ");
    errors.push(`Wrangler compatibility_date values diverge across Workers: ${detail}`);
  }

  return {
    ok: errors.length === 0,
    version: rootVersion,
    compatibilityDate: uniqueDates.size === 1 ? [...uniqueDates][0] : null,
    workspaceCount: workspaceDirs.length,
    errors,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkRepoHygiene(rootDir);
  if (!result.ok) {
    for (const message of result.errors) {
      console.error(`- ${message}`);
    }
    process.exit(1);
  }
  console.log(
    `Repository hygiene OK (version ${result.version}, compatibility_date ${result.compatibilityDate}, ${result.workspaceCount} workspaces checked).`,
  );
}
