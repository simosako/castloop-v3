export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly (number | string)[];
  build?: string;
}

const SEMVER_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const NUMERIC_ID = /^\d+$/;

function parseIdentifier(id: string): number | string | null {
  if (!NUMERIC_ID.test(id)) return id;
  if (id.length > 1 && id.startsWith("0")) return null;
  const num = Number(id);
  return Number.isSafeInteger(num) ? num : null;
}

/** Parse a semantic version string (major.minor.patch with optional prerelease/build). Returns null for non-semver values. */
export function parseSemver(value: string): ParsedSemver | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;

  const majorStr = match[1]!;
  const minorStr = match[2]!;
  const patchStr = match[3]!;
  if (
    (majorStr.length > 1 && majorStr.startsWith("0")) ||
    (minorStr.length > 1 && minorStr.startsWith("0")) ||
    (patchStr.length > 1 && patchStr.startsWith("0"))
  ) {
    return null;
  }

  const major = Number(majorStr);
  const minor = Number(minorStr);
  const patch = Number(patchStr);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const prerelease: (number | string)[] = [];
  if (match[4]) {
    for (const rawId of match[4].split(".")) {
      const parsed = parseIdentifier(rawId);
      if (parsed === null) return null;
      prerelease.push(parsed);
    }
  }

  return {
    major,
    minor,
    patch,
    prerelease,
    ...(match[5] ? { build: match[5] } : {}),
  };
}

/** Compare two semantic versions. Returns -1, 0, 1, or null when either input is not valid semver. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;

  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }

  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;

  const minLen = Math.min(leftPre.length, rightPre.length);
  for (let i = 0; i < minLen; i++) {
    const l = leftPre[i]!;
    const r = rightPre[i]!;
    if (l === r) continue;
    const lNum = typeof l === "number";
    const rNum = typeof r === "number";
    if (lNum && rNum) return l < r ? -1 : 1;
    if (lNum) return -1;
    if (rNum) return 1;
    return l < r ? -1 : 1;
  }

  if (leftPre.length === rightPre.length) return 0;
  return leftPre.length < rightPre.length ? -1 : 1;
}
