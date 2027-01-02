import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "dist/workers");

const PLACEHOLDER_SOURCE =
  "export default { fetch() { return new Response(null, { status: 404 }); } };\n";

const ROLE_SPECS = [
  {
    role: "placeholder",
    wranglerConfig: "packages/worker/wrangler.jsonc",
    entry: null,
    file: "placeholder.mjs",
    requiredExports: ["default"],
  },
  {
    role: "copier",
    wranglerConfig: "packages/worker/wrangler.copier.jsonc",
    entry: "packages/worker/src/copier.ts",
    file: "copier.mjs",
    requiredExports: ["default"],
  },
  {
    role: "management",
    wranglerConfig: "packages/worker/wrangler.jsonc",
    entry: "packages/worker/src/index.ts",
    file: "management.mjs",
    requiredExports: ["default", "ShowDO", "Notifier", "Routing"],
  },
  {
    role: "delivery",
    wranglerConfig: "packages/delivery/wrangler.jsonc",
    entry: "packages/delivery/src/index.ts",
    file: "delivery.mjs",
    requiredExports: ["default"],
  },
];

async function readWranglerMeta(relPath) {
  const raw = await readFile(resolve(root, relPath), "utf8");
  const parsed = JSON.parse(raw);
  if (typeof parsed.compatibility_date !== "string" || !parsed.compatibility_date) {
    throw new Error(`Missing compatibility_date in ${relPath}`);
  }
  const compatibilityFlags = Array.isArray(parsed.compatibility_flags)
    ? parsed.compatibility_flags.filter((flag) => typeof flag === "string")
    : [];
  return {
    compatibilityDate: parsed.compatibility_date,
    compatibilityFlags,
  };
}

const rootPkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const version = typeof rootPkg.version === "string" && rootPkg.version.trim() ? rootPkg.version.trim() : "0.0.0";

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const roles = {};
for (const spec of ROLE_SPECS) {
  const meta = await readWranglerMeta(spec.wranglerConfig);
  const outfile = join(outDir, spec.file);

  if (spec.entry === null) {
    await writeFile(outfile, PLACEHOLDER_SOURCE, "utf8");
  } else {
    const result = await build({
      entryPoints: [resolve(root, spec.entry)],
      outfile,
      bundle: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      mainFields: ["browser", "module", "main"],
      conditions: ["workerd", "worker", "browser"],
      external: ["cloudflare:workers", "node:*"],
      define: {
        __PODAERIE_VERSION__: JSON.stringify(version),
      },
      metafile: true,
    });
    const outputKey = Object.keys(result.metafile.outputs).find((key) =>
      resolve(key) === outfile || resolve(root, key) === outfile,
    );
    const exported = outputKey ? result.metafile.outputs[outputKey].exports : [];
    for (const symbol of spec.requiredExports) {
      if (!exported.includes(symbol)) {
        throw new Error(
          `Worker bundle ${spec.file} is missing required export "${symbol}" (found: ${exported.join(", ") || "none"})`,
        );
      }
    }
  }

  roles[spec.role] = {
    file: spec.file,
    compatibilityDate: meta.compatibilityDate,
    compatibilityFlags: meta.compatibilityFlags,
    exports: spec.requiredExports,
  };
}

const manifest = {
  producer: "podaerie",
  version,
  roles,
};
await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`Built ${ROLE_SPECS.length} prebuilt Workers into dist/workers/ (version ${version}).`);
