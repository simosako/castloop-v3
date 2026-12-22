import { expect, test } from "bun:test";
import { parseToml, resolveListBound, resolvePublicationTime, Temporal } from "../src";

function date(value: string): Temporal.PlainDateTime | Temporal.ZonedDateTime {
  return parseToml(`date = ${value}`).date as Temporal.PlainDateTime | Temporal.ZonedDateTime;
}

test("resolves local times and checks explicit offsets in every zone", () => {
  expect(resolvePublicationTime(date("2026-01-10T12:00:00"), "Asia/Tokyo"))
    .toBe(resolvePublicationTime(date("2026-01-10T12:00:00+09:00"), "Asia/Tokyo"));
  expect(() => resolvePublicationTime(date("2026-01-10T12:00:00Z"), "Asia/Tokyo")).toThrow();
});

test("rejects New York gaps and ambiguous local times; offsets select overlap", () => {
  expect(() => resolvePublicationTime(date("2026-03-08T02:30:00"), "America/New_York")).toThrow();
  expect(() => resolvePublicationTime(date("2026-11-01T01:30:00"), "America/New_York")).toThrow("specify offset -04:00 or -05:00");
  const first = resolvePublicationTime(date("2026-11-01T01:30:00-04:00"), "America/New_York");
  const second = resolvePublicationTime(date("2026-11-01T01:30:00-05:00"), "America/New_York");
  expect(second - first).toBe(3_600_000);
  expect(() => resolvePublicationTime(date("2026-11-01T01:30:00-06:00"), "America/New_York")).toThrow();
});

test("day bounds exclude the complete Show-local date across DST transitions", () => {
  const zone = "America/New_York";
  for (const [day, hours] of [["2026-03-08", 23], ["2026-11-01", 25]] as const) {
    expect(resolveListBound(day, zone, "after") - resolveListBound(day, zone, "before")).toBe(hours * 3600000);
  }
  expect(resolveListBound("2026-12-31", "Asia/Tokyo", "after")).toBe(Date.parse("2026-12-31T15:00Z"));
  expect(resolveListBound("2026-03-08T10:00:00.0001+09:00", zone, "before")).toBe(Date.parse("2026-03-08T01:00:00.001Z"));
});

test("RSS offsets retain both occurrences of the same local hour through TOML", async () => {
  const { rssPublicationTime, stringifyToml } = await import("../src");
  for (const offset of ["-0400","-0500"]) {
    const source = "Sun, 01 Nov 2026 01:30:00 " + offset;
    const value = rssPublicationTime(source, "America/New_York");
    const serialized = stringifyToml({ date: value });
    expect(serialized).toContain("01:30:00" + offset.slice(0,3) + ":00");
    expect(resolvePublicationTime(date(serialized.split(" = ")[1]), "America/New_York")).toBe(Date.parse(source));
  }
  for (const bad of ["", "01 Nov 2026 01:30:00", "31 Feb 2026 01:30:00 GMT"])
    expect(() => rssPublicationTime(bad, "Asia/Tokyo")).toThrow();
});
