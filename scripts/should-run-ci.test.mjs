import assert from "node:assert/strict";
import test from "node:test";
import { isDocsOnlyPath, shouldRunCi } from "./should-run-ci.mjs";

test("skips CI when only documentation, planning, or review files change", () => {
  assert.equal(shouldRunCi(["docs/backlog.md"]), false);
  assert.equal(shouldRunCi(["docs/designs/castloop-mvp.md", "openspec/specs/cli-upgrade-workflow/spec.md"]), false);
  assert.equal(shouldRunCi(["README.md", "README_ja.md", "AGENTS.md", "reviews/old.md"]), false);
  assert.equal(isDocsOnlyPath("docs/verification.md"), true);
});

test("runs CI when code, skills, scripts, package manifests, or workflows change", () => {
  for (const file of [
    "packages/cli/src/main.ts",
    "packages/worker/src/index.ts",
    "skills/podaerie/SKILL.md",
    "scripts/check-repo-hygiene.mjs",
    "package.json",
    "package-lock.json",
    ".github/workflows/ci.yml",
    ".gitignore",
  ]) {
    assert.equal(shouldRunCi([file]), true, `Expected CI to run for ${file}`);
    assert.equal(shouldRunCi(["docs/backlog.md", file]), true, `Expected CI to run for mixed docs + ${file}`);
  }
});

test("defaults to running CI when changed file list is empty or unknown", () => {
  assert.equal(shouldRunCi([]), true);
  assert.equal(shouldRunCi(["", "   "]), true);
});
