import { chmod, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entryPoint = resolve(root, "packages/cli/src/main.ts");
const outfile = resolve(root, "dist/castloop.mjs");

const domainExports = {
  "": "src/index.ts",
  "/origin": "src/origin.ts",
  "/identity": "src/identity.ts",
  "/contracts": "src/contracts.ts",
};

const bundleWorkspaceDomain = {
  name: "bundle-workspace-domain",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@castloop\/domain(\/.*)?$/ }, (args) => {
      const subpath = args.path.slice("@castloop/domain".length);
      const rel = domainExports[subpath];
      if (!rel) return null;
      return { path: resolve(root, "packages/domain", rel) };
    });
  },
};

await mkdir(dirname(outfile), { recursive: true });
await build({
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  packages: "external",
  banner: { js: "#!/usr/bin/env node" },
  plugins: [bundleWorkspaceDomain],
});
await chmod(outfile, 0o755);
