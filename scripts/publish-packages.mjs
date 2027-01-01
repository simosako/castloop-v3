import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const packages = [
  ["@podaerie/cli", "./dist/npm"],
  ["@podaerie/transcribe", "./dist/npm-transcribe"],
];

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
if (!version || process.env.GITHUB_REF_NAME !== `v${version}`) {
  throw new Error("Release tag does not match the root version");
}

for (const [name, dir] of packages) {
  const manifest = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
  if (manifest.name !== name || manifest.version !== version) {
    throw new Error(`Expected ${name}@${version} in ${dir}`);
  }
}

// Resolve both versions before any writes. Only an explicit E404 permits publication.
const missing = packages.filter(([name]) => {
  const spec = `${name}@${version}`;
  const result = spawnSync("npm", ["view", spec, "version", "--json"], { encoding: "utf8" });
  if (result.error) throw result.error;
  const response = JSON.parse(result.stdout);
  if (result.status === 0 && response === version) {
    console.log(`Skipping published ${spec}`);
    return false;
  }
  if (result.status === 1 && response?.error?.code === "E404") return true;
  throw new Error(`Could not determine npm publication status for ${spec}`);
});

for (const [, dir] of missing) {
  execFileSync("npm", ["publish", dir, "--provenance", "--access", "public"], { stdio: "inherit" });
}
