import { chmod, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "dist/transcribe");
const rootPkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const version = typeof rootPkg.version === "string" && rootPkg.version.trim() ? rootPkg.version.trim() : "0.0.0";

const targets = [
  {
    entryPoint: resolve(root, "packages/transcribe/src/main.ts"),
    outfile: resolve(outDir, "podaerie-transcribe.mjs"),
    executable: true,
  },
  {
    entryPoint: resolve(root, "packages/transcribe/src/stage-diarize.ts"),
    outfile: resolve(outDir, "stage-diarize.mjs"),
    executable: false,
  },
  {
    entryPoint: resolve(root, "packages/transcribe/src/stage-transcribe.ts"),
    outfile: resolve(outDir, "stage-transcribe.mjs"),
    executable: false,
  },
];

await mkdir(outDir, { recursive: true });
for (const target of targets) {
  await mkdir(dirname(target.outfile), { recursive: true });
  await build({
    entryPoints: [target.entryPoint],
    outfile: target.outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    define: {
      __PODAERIE_TRANSCRIBE_VERSION__: JSON.stringify(version),
    },
    ...(target.executable ? { banner: { js: "#!/usr/bin/env node" } } : {}),
  });
  if (target.executable) {
    await chmod(target.outfile, 0o755);
  }
}

console.log(`Built @podaerie/transcribe@${version} bundles into dist/transcribe/.`);
