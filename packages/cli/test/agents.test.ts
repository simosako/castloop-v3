import { mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { workspaceGuide, writeWorkspaceGuide } from "../src/agents";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

it("documents portable commands, skill selection and administrator safeguards", () => {
  for (const phrase of [
    "podaerie --help", "podaerie show list", "npx skills add simosako/podaerie",
    "production/<show-id>/GUIDE.md",
    "production/<show-id>/episodes/<episode-key>/",
    "`podaerie-setup` for Cloudflare deployment and Worker updates",
    "`podaerie-onboarding` for the first Show and Episode",
    "`podaerie-migrate` for RSS import and host transfer",
    "`podaerie` for routine operations, schedules and recovery",
    "`podaerie-editorial` for Show editorial guidance (`production/<show-id>/GUIDE.md`)",
    "`podaerie-produce` for Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`)",
    "--dry-run", "explicit administrator approval before publishing, scheduling or deleting",
    "credentials out of chat, logs and version control", "Do not edit `.podaerie/`",
  ]) expect(workspaceGuide).toContain(phrase);
});

it("keeps getting-started AGENTS.md examples synchronized with the generated guide", async () => {
  for (const doc of ["docs/getting-started.md", "docs/getting-started_ja.md"]) {
    const text = await readFile(join(repoRoot, doc), "utf8");
    expect(text, doc).toContain("```markdown\n" + workspaceGuide + "```");
  }
});

it("preserves instructions and both live and dangling links", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "guide-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const guide = join(root, "AGENTS.md");
  const target = join(root, "target");
  const warn = vi.fn();
  await writeFile(guide, "custom");
  await writeWorkspaceGuide(root, warn);
  expect(await readFile(guide, "utf8")).toBe("custom");
  await rm(guide);
  await symlink(target, guide);
  await writeWorkspaceGuide(root, warn);
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(target, "private");
  await writeWorkspaceGuide(root, warn);
  expect(await readlink(guide)).toBe(target);
  expect(await readFile(target, "utf8")).toBe("private");
  expect(warn).not.toHaveBeenCalled();
  await writeWorkspaceGuide(join(root, "secret-path"), warn);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("AGENTS.md"));
  expect(warn.mock.calls[0][0]).not.toContain("secret-path");
});
