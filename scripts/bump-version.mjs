import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function bumpRepoVersion(rootDir, nextVersion) {
  const version = typeof nextVersion === "string" ? nextVersion.trim() : "";
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`Invalid semver version "${String(nextVersion ?? "")}". Expected e.g. 0.9.2`);
  }

  const updatedFiles = [];

  const rootPkgPath = join(rootDir, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
  const previousVersion = rootPkg.version;
  rootPkg.version = version;
  writeJson(rootPkgPath, rootPkg);
  updatedFiles.push("package.json");

  const packagesDir = join(rootDir, "packages");
  const versionedWorkspaces = [];
  if (existsSync(packagesDir)) {
    const dirs = readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(packagesDir, entry.name, "package.json")))
      .map((entry) => entry.name)
      .sort();

    for (const dir of dirs) {
      const relPath = `packages/${dir}/package.json`;
      const fullPath = join(rootDir, relPath);
      const pkg = JSON.parse(readFileSync(fullPath, "utf8"));
      if (pkg.version !== undefined) {
        pkg.version = version;
        writeJson(fullPath, pkg);
        updatedFiles.push(relPath);
        versionedWorkspaces.push(dir);
      }
    }
  }

  const lockPath = join(rootDir, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    lock.version = version;
    if (lock.packages && typeof lock.packages === "object") {
      if (lock.packages[""]) {
        lock.packages[""].version = version;
      }
      for (const dir of versionedWorkspaces) {
        const key = `packages/${dir}`;
        if (lock.packages[key]) {
          lock.packages[key].version = version;
        }
      }
    }
    writeJson(lockPath, lock);
    updatedFiles.push("package-lock.json");
  }

  return { previousVersion, version, updatedFiles };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const nextVersion = process.argv[2];
  if (!nextVersion || nextVersion === "--help" || nextVersion === "-h") {
    console.error("Usage: npm run version:bump -- <x.y.z>");
    process.exit(nextVersion ? 0 : 2);
  }
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const result = bumpRepoVersion(rootDir, nextVersion);
    console.log(
      `Bumped version ${result.previousVersion ?? "unknown"} -> ${result.version} in ${result.updatedFiles.join(", ")}.`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
