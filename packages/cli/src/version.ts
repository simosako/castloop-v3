import { readFileSync } from "node:fs";

declare const __PODAERIE_VERSION__: string | undefined;

function readRootPackageVersion(): string {
  const pkgPath = new URL("../../../package.json", import.meta.url);
  const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
  if (typeof parsed.version === "string" && parsed.version.trim()) return parsed.version.trim();
  return "0.0.0";
}

export const PODAERIE_VERSION: string =
  typeof __PODAERIE_VERSION__ === "string" ? __PODAERIE_VERSION__ : readRootPackageVersion();
