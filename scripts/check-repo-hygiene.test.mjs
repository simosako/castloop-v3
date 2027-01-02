import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkRepoHygiene } from "./check-repo-hygiene.mjs";

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function createFixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "repo-hygiene-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const dir of ["cli", "delivery", "domain", "transcribe", "worker"]) {
    mkdirSync(join(root, "packages", dir), { recursive: true });
  }

  writeJson(join(root, "package.json"), {
    name: "podaerie-monorepo",
    version: "0.9.1",
    devDependencies: { vitest: "^5.1.2" },
    ...overrides.rootPkg,
  });
  writeJson(join(root, "packages/cli/package.json"), {
    name: "@podaerie/cli",
    dependencies: { "@podaerie/domain": "*", commander: "^15.0.0" },
    devDependencies: { "@types/pngjs": "^6.0.5" },
    ...overrides.cliPkg,
  });
  writeJson(join(root, "packages/domain/package.json"), {
    name: "@podaerie/domain",
    version: "0.9.1",
    dependencies: { zod: "^4.0.0" },
    ...overrides.domainPkg,
  });
  writeJson(join(root, "packages/transcribe/package.json"), {
    name: "@podaerie/transcribe",
    version: "0.9.1",
    dependencies: { "sherpa-onnx-node": "2.0.4" },
    ...overrides.transcribePkg,
  });
  writeJson(join(root, "packages/worker/package.json"), {
    name: "@podaerie/worker",
    dependencies: { "@podaerie/domain": "*", aws4fetch: "^1.0.20" },
    ...overrides.workerPkg,
  });
  writeJson(join(root, "packages/delivery/package.json"), {
    name: "@podaerie/delivery",
    dependencies: { "@podaerie/domain": "*" },
    ...overrides.deliveryPkg,
  });
  writeJson(join(root, "package-lock.json"), {
    name: "podaerie-monorepo",
    version: "0.9.1",
    packages: {
      "": { name: "podaerie-monorepo", version: "0.9.1" },
      "packages/domain": { name: "@podaerie/domain", version: "0.9.1" },
      "packages/transcribe": { name: "@podaerie/transcribe", version: "0.9.1" },
    },
    ...overrides.lock,
  });
  writeJson(join(root, "packages/worker/wrangler.jsonc"), {
    compatibility_date: overrides.workerCompatDate ?? "2026-11-04",
  });
  writeJson(join(root, "packages/worker/wrangler.copier.jsonc"), {
    compatibility_date: overrides.copierCompatDate ?? "2026-11-04",
  });
  writeJson(join(root, "packages/delivery/wrangler.jsonc"), {
    compatibility_date: overrides.deliveryCompatDate ?? "2026-11-04",
  });
  return root;
}

test("passes on a consistent repository fixture", (t) => {
  const root = createFixture(t);
  const result = checkRepoHygiene(root);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.version, "0.9.1");
  assert.equal(result.compatibilityDate, "2026-11-04");
  assert.equal(result.workspaceCount, 5);
});

test("rejects latest dependency specifiers", (t) => {
  const root = createFixture(t, {
    rootPkg: { devDependencies: { vitest: "latest" } },
    workerPkg: { dependencies: { "@podaerie/domain": "*", aws4fetch: "latest" } },
  });
  const result = checkRepoHygiene(root);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("package.json (devDependencies.vitest)")));
  assert.ok(result.errors.some((e) => e.includes("packages/worker/package.json (dependencies.aws4fetch)")));
});

test("rejects mismatched workspace or lockfile versions", (t) => {
  const root = createFixture(t, {
    transcribePkg: { version: "0.9.0" },
    lock: {
      name: "podaerie-monorepo",
      version: "0.9.0",
      packages: {
        "": { name: "podaerie-monorepo", version: "0.9.1" },
        "packages/domain": { name: "@podaerie/domain", version: "0.9.1" },
        "packages/transcribe": { name: "@podaerie/transcribe", version: "0.9.0" },
      },
    },
  });
  const result = checkRepoHygiene(root);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("packages/transcribe/package.json version")));
  assert.ok(result.errors.some((e) => e.includes("package-lock.json version")));
});

test("rejects divergent Worker compatibility_date values", (t) => {
  const root = createFixture(t, { deliveryCompatDate: "2026-12-01" });
  const result = checkRepoHygiene(root);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("compatibility_date values diverge")));
});

test("rejects forbidden runtime dependencies in published packages", (t) => {
  const root = createFixture(t, {
    cliPkg: { dependencies: { "@podaerie/domain": "*", cf: "^1.1.0", "sherpa-onnx-node": "2.0.4" } },
    transcribePkg: { version: "0.9.1", dependencies: { wrangler: "^4.0.0" } },
  });
  const result = checkRepoHygiene(root);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('packages/cli/package.json (dependencies) must not depend on "cf"')));
  assert.ok(result.errors.some((e) => e.includes("sherpa-onnx-node")));
  assert.ok(result.errors.some((e) => e.includes('packages/transcribe/package.json (dependencies) must not depend on "wrangler"')));
});
