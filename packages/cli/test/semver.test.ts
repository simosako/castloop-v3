import { describe, expect, it } from "vitest";
import { compareSemver, parseSemver } from "../src/semver";

describe("semver", () => {
  it("parses release, prerelease, build metadata, and leading v", () => {
    expect(parseSemver("0.9.2")).toEqual({
      major: 0,
      minor: 9,
      patch: 2,
      prerelease: [],
    });
    expect(parseSemver("v1.2.3-rc.1+build.42")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ["rc", 1],
      build: "build.42",
    });
    expect(parseSemver(" 1.0.0-alpha.0 ")).toEqual({
      major: 1,
      minor: 0,
      patch: 0,
      prerelease: ["alpha", 0],
    });
  });

  it("rejects non-semver strings and leading zeros", () => {
    for (const invalid of ["", "dev", "unknown", "1.2", "01.2.3", "1.02.3", "1.2.03", "1.2.3-01", "1.2.3-alpha..1", "latest"]) {
      expect(parseSemver(invalid)).toBeNull();
    }
  });

  it("compares releases and prereleases per SemVer 2.0.0 precedence", () => {
    expect(compareSemver("0.9.1", "0.9.2")).toBe(-1);
    expect(compareSemver("0.9.2", "0.9.1")).toBe(1);
    expect(compareSemver("0.9.2", "0.9.2")).toBe(0);
    expect(compareSemver("0.9.2", "0.10.0")).toBe(-1);
    expect(compareSemver("0.9.2", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1);
    expect(compareSemver("1.0.0-alpha.beta", "1.0.0-beta")).toBe(-1);
    expect(compareSemver("1.0.0-beta", "1.0.0-beta.2")).toBe(-1);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.11")).toBe(-1);
    expect(compareSemver("1.0.0-beta.11", "1.0.0-rc.1")).toBe(-1);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareSemver("1.0.0+build.1", "1.0.0+build.2")).toBe(0);
  });

  it("returns null when either operand is non-semver", () => {
    expect(compareSemver("dev", "0.9.2")).toBeNull();
    expect(compareSemver("0.9.2", "dev")).toBeNull();
    expect(compareSemver("unknown", "dev")).toBeNull();
  });
});
