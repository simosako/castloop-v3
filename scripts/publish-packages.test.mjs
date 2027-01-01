import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./publish-packages.mjs", import.meta.url));
const cli = "@podaerie/cli";
const transcribe = "@podaerie/transcribe";

function release(t, { override = {}, tag = "v0.9.0", registry = {} } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "release-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [dir, name] of [[".", "root"], ["dist/npm", cli], ["dist/npm-transcribe", transcribe]]) {
    mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, dir, "package.json"), JSON.stringify({ name, version: "0.9.0", ...override[name] }));
  }
  writeFileSync(join(cwd, "calls"), "");
  // Restrict PATH to the fixture so no test can invoke the real npm.
  writeFileSync(join(cwd, "npm"), `#!${process.execPath}
    const args = process.argv.slice(2);
    require("node:fs").appendFileSync("calls", args.join(" ") + "\\n");
    if (args[0] === "view") {
      const value = JSON.parse(process.env.REGISTRY)[args[1]] ?? "E404";
      if (value === "present") console.log(JSON.stringify("0.9.0"));
      else {
        console.log(JSON.stringify({error: {code: value}}));
        process.exitCode = 1;
      }
    }
  `, { mode: 0o755 });
  const result = spawnSync(process.execPath, [script], {
    cwd, encoding: "utf8", env: { PATH: cwd, GITHUB_REF_NAME: tag, REGISTRY: JSON.stringify(registry) },
  });
  const calls = readFileSync(join(cwd, "calls"), "utf8").trim().split("\n").filter(Boolean);
  return { ...result, calls };
}

test("rejects wrong tag or either manifest before registry access", t => {
  for (const options of [
    { tag: "v0.9.1" },
    ...[cli, transcribe].flatMap(name => [{ name: "podaerie" }, { version: "0.8.0" }]
      .map(change => ({ override: { [name]: change } }))),
  ]) {
    const result = release(t, options);
    assert.equal(result.status, 1);
    assert.deepEqual(result.calls, []);
  }
});

for (const installed of [[], [cli], [transcribe], [cli, transcribe]]) {
  test(`only publish missing versions with ${installed.join(", ") || "nothing"} installed`, t => {
    const registry = Object.fromEntries(installed.map(name => [name + "@0.9.0", "present"]));
    const result = release(t, { registry });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls, [
      "view @podaerie/cli@0.9.0 version --json",
      "view @podaerie/transcribe@0.9.0 version --json",
      ...(!installed.includes(cli) ? ["publish ./dist/npm --provenance --access public"] : []),
      ...(!installed.includes(transcribe) ? ["publish ./dist/npm-transcribe --provenance --access public"] : []),
    ]);
  });
}

test("an inconclusive second lookup prevents both publishes", t => {
  for (const code of ["E401", "ETIMEDOUT"]) {
    const result = release(t, { registry: { "@podaerie/transcribe@0.9.0": code } });
    assert.equal(result.status, 1);
    assert.equal(result.calls.length, 2);
    assert.ok(result.calls.every(call => call.startsWith("view ")));
  }
});
