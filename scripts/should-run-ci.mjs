import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOCS_ONLY_EXACT = new Set([
  "README.md",
  "README_ja.md",
  "AGENTS.md",
]);

const DOCS_ONLY_PREFIXES = [
  "docs/",
  "openspec/",
  "reviews/",
];

export function isDocsOnlyPath(filePath) {
  if (typeof filePath !== "string") return false;
  const normalized = filePath.trim().replace(/^\/+/, "");
  if (!normalized) return false;
  if (DOCS_ONLY_EXACT.has(normalized)) return true;
  return DOCS_ONLY_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Decide whether full CI must run for the given list of changed repository-relative paths.
 * Defaults to true (safe side) when the list is empty or any non-documentation file changed.
 */
export function shouldRunCi(changedFiles) {
  const files = changedFiles.map((file) => String(file).trim()).filter(Boolean);
  if (files.length === 0) return true;
  return files.some((file) => !isDocsOnlyPath(file));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const stdin = readFileSync(0, "utf8");
  const files = stdin.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  process.stdout.write(`${shouldRunCi(files)}\n`);
}
