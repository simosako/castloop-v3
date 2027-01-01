import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const skills = join(root, "skills");
const names = ["podaerie", "podaerie-editorial", "podaerie-migrate", "podaerie-onboarding", "podaerie-produce", "podaerie-setup"];
const docs = "https://github.com/simosako/podaerie/blob/main/docs/";
const categories = "references/apple-categories.json";

test("ships the six lifecycle skills", () => {
  const directories = readdirSync(skills, { withFileTypes: true }).filter(entry => entry.isDirectory());
  expect(directories.map(entry => entry.name).sort()).toEqual(names);
});

test.each(["README.md", "README_ja.md", "docs/installation.md", "docs/installation_ja.md"])("%s documents all six skills and npx skills installation", file => {
  const text = readFileSync(join(root, file), "utf8");
  expect(text).toContain("npx skills add simosako/podaerie");
  expect(text).toContain("npx skills update");
  for (const name of names) expect(text).toContain(name);
});

test.each(names)("%s is self-contained", name => {
  const dir = realpathSync(join(skills, name));
  const skill = readFileSync(join(dir, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
  // These skills use two single-line YAML plain scalars.
  const header = /^---\nname: ([\w-]+)\ndescription: ([A-Za-z][^\n]*)\n---\n/.exec(skill);
  expect(header?.[1]).toBe(name);
  expect(header?.[2]).not.toMatch(/:\s|:$|\s#|^(?:true|false|null)\s*$/i);

  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    const text = readFileSync(path, "utf8");
    expect(text, path).not.toMatch(/\.\.\/|castloop|bun run setup/i);
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (target.startsWith("#")) continue;
      const [link] = target.split(/[?#]/);
      const isDoc = link.startsWith(docs);
      if (!isDoc && /^https?:\/\//.test(link)) continue;
      const base = isDoc ? join(root, "docs") : dir;
      const relative = decodeURIComponent(isDoc ? link.slice(docs.length) : link);
      const dest = realpathSync(resolve(isDoc ? base : dirname(path), relative));
      expect(dest.startsWith(base + sep), target).toBe(true);
      expect(statSync(dest).isFile(), target).toBe(true);
    }
  }

  if (name === "podaerie-migrate" || name === "podaerie-onboarding") {
    expect(skill).toContain(`](${categories})`);
    const source = join(root, "packages/domain/src/apple-categories.json");
    expect(readFileSync(join(dir, categories)), `Sync ${name}/${categories} from ${source}`).toEqual(readFileSync(source));
  }
});
