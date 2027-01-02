import { execFile } from "node:child_process";
import { mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { workspaceGitignore, writeWorkspaceGitignore } from "../src/gitignore";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

async function gitCheckIgnore(cwd: string, path: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["check-ignore", "--quiet", "--no-index", "--", path], { cwd });
    return true;
  } catch (error) {
    const code = (error as { code?: number | string }).code;
    if (code === 1) return false;
    throw error;
  }
}

it("ignores machine-local state, secrets, backups, transcription temp dirs, media, and ONNX caches while keeping portable files trackable", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-gitignore-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await execFileAsync("git", ["init", "--quiet"], { cwd: root });
  await writeWorkspaceGitignore(root);

  const ignoredPaths = [
    ".podaerie/state.json",
    ".podaerie/pending/op.json",
    ".podaerie/abandoned/op.json",
    ".podaerie/reidentify.json",
    ".podaerie/import/inventory.json",
    "credentials.toml",
    ".env",
    ".env.local",
    "cert.pem",
    "private.key",
    "s-aaaaaaaa/show.toml.bak",
    "s-aaaaaaaa/show.toml.bak.1",
    "s-aaaaaaaa/show.toml.tmp",
    "s-aaaaaaaa/cover.jpg",
    "s-aaaaaaaa/cover.original",
    "production/s-aaaaaaaa/episodes/ep01/episode.mp3",
    "podaerie-transcribe-abc/audio.wav",
    "podaerie-transcribe-abc/scratch.txt",
    "model.onnx",
    "model.tar.bz2",
    ".DS_Store",
    "Thumbs.db",
  ];

  const trackablePaths = [
    "AGENTS.md",
    ".gitignore",
    ".podaerie/config.toml",
    ".podaerie/installation.json",
    "s-aaaaaaaa/show.toml",
    "s-aaaaaaaa/e-bbbbbbbb/episode.toml",
    "production/s-aaaaaaaa/GUIDE.md",
    "production/s-aaaaaaaa/glossary.md",
    "production/s-aaaaaaaa/episodes/ep01/draft.md",
    "production/s-aaaaaaaa/episodes/ep01/transcript.md",
    "production/s-aaaaaaaa/episodes/ep01/transcript.json",
  ];

  for (const path of ignoredPaths) {
    expect(await gitCheckIgnore(root, path), `expected ignored: ${path}`).toBe(true);
  }
  for (const path of trackablePaths) {
    expect(await gitCheckIgnore(root, path), `expected trackable: ${path}`).toBe(false);
  }
});

it("preserves existing .gitignore files and live or dangling symlinks and warns safely on write failures", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "podaerie-gitignore-safe-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));

  const ignorePath = join(root, ".gitignore");
  const target = join(root, "target");
  const warn = vi.fn();

  // Creates .gitignore when absent.
  await writeWorkspaceGitignore(root, warn);
  expect(await readFile(ignorePath, "utf8")).toBe(workspaceGitignore);
  expect(warn).not.toHaveBeenCalled();

  // Preserves existing regular file.
  await writeFile(ignorePath, "custom\n");
  await writeWorkspaceGitignore(root, warn);
  expect(await readFile(ignorePath, "utf8")).toBe("custom\n");

  // Preserves dangling symlink without creating target.
  await rm(ignorePath);
  await symlink(target, ignorePath);
  await writeWorkspaceGitignore(root, warn);
  await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });

  // Preserves live symlink and its target contents.
  await writeFile(target, "private");
  await writeWorkspaceGitignore(root, warn);
  expect(await readlink(ignorePath)).toBe(target);
  expect(await readFile(target, "utf8")).toBe("private");
  expect(warn).not.toHaveBeenCalled();

  // Warns without leaking raw paths or secrets when write fails.
  await writeWorkspaceGitignore(join(root, "secret-path"), warn);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(".gitignore"));
  expect(warn.mock.calls[0]?.[0]).not.toContain("secret-path");
});

it("keeps getting-started and operations .gitignore examples synchronized with the generated template", async () => {
  const docs = [
    { path: "docs/getting-started.md", privateHint: /private/i },
    { path: "docs/getting-started_ja.md", privateHint: /プライベート/ },
    { path: "docs/operations.md", privateHint: /private/i },
  ];
  for (const doc of docs) {
    const text = await readFile(join(repoRoot, doc.path), "utf8");
    expect(text, doc.path).toContain("```gitignore\n" + workspaceGitignore + "```");
    expect(text, doc.path).toMatch(doc.privateHint);
    expect(text, doc.path).toContain("git clone");
    expect(text, doc.path).toContain("podaerie doctor");
    expect(text, doc.path).toContain("podaerie pull");
  }
});
