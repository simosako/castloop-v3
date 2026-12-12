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
