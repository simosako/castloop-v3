import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bumpRepoVersion } from "./bump-version.mjs";
import { checkRepoHygiene } from "./check-repo-hygiene.mjs";

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bump-version-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const dir of ["cli", "delivery", "domain", "transcribe", "worker"]) {
    mkdirSync(join(root, "packages", dir), { recursive: true });
  }

  writeJson(join(root, "package.json"), { name: "podaerie-monorepo", version: "0.9.1" });
  writeJson(join(root, "packages/cli/package.json"), { name: "@podaerie/cli", dependencies: { "@podaerie/domain": "*" } });
  writeJson(join(root, "packages/domain/package.json"), { name: "@podaerie/domain", version: "0.9.1" });
  writeJson(join(root, "packages/transcribe/package.json"), { name: "@podaerie/transcribe", version: "0.9.1" });
  writeJson(join(root, "packages/worker/package.json"), { name: "@podaerie/worker" });
  writeJson(join(root, "packages/delivery/package.json"), { name: "@podaerie/delivery" });
  writeJson(join(root, "package-lock.json"), {
    name: "podaerie-monorepo",
    version: "0.9.1",
    packages: {
      "": { name: "podaerie-monorepo", version: "0.9.1" },
      "packages/cli": { name: "@podaerie/cli" },
      "packages/domain": { name: "@podaerie/domain", version: "0.9.1" },
      "packages/transcribe": { name: "@podaerie/transcribe", version: "0.9.1" },
    },
  });
  writeJson(join(root, "packages/worker/wrangler.jsonc"), { compatibility_date: "2026-11-04" });
  writeJson(join(root, "packages/worker/wrangler.copier.jsonc"), { compatibility_date: "2026-11-04" });
  writeJson(join(root, "packages/delivery/wrangler.jsonc"), { compatibility_date: "2026-11-04" });
  return root;
}

test("bumps root, versioned workspaces, and package-lock.json in lockstep", (t) => {
  const root = createFixture(t);
  const result = bumpRepoVersion(root, "0.10.0");

  assert.equal(result.previousVersion, "0.9.1");
  assert.equal(result.version, "0.10.0");
  assert.deepEqual(result.updatedFiles, [
    "package.json",
    "packages/domain/package.json",
    "packages/transcribe/package.json",
    "package-lock.json",
  ]);

  assert.equal(readJson(join(root, "package.json")).version, "0.10.0");
  assert.equal(readJson(join(root, "packages/cli/package.json")).version, undefined);
  assert.equal(readJson(join(root, "packages/domain/package.json")).version, "0.10.0");
  assert.equal(readJson(join(root, "packages/transcribe/package.json")).version, "0.10.0");

  const lock = readJson(join(root, "package-lock.json"));
  assert.equal(lock.version, "0.10.0");
  assert.equal(lock.packages[""].version, "0.10.0");
  assert.equal(lock.packages["packages/cli"].version, undefined);
  assert.equal(lock.packages["packages/domain"].version, "0.10.0");
  assert.equal(lock.packages["packages/transcribe"].version, "0.10.0");

  const hygiene = checkRepoHygiene(root);
  assert.equal(hygiene.ok, true, hygiene.errors.join("\n"));
  assert.equal(hygiene.version, "0.10.0");
});

test("rejects invalid semver input", (t) => {
  const root = createFixture(t);
  assert.throws(() => bumpRepoVersion(root, "v0.10.0"), /Invalid semver/);
  assert.throws(() => bumpRepoVersion(root, "not-a-version"), /Invalid semver/);
});
