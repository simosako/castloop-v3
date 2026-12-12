import { expect, test } from "bun:test";
import { transitionEpisode, scheduleConflict, selectEpisodes, type EpisodeQuery, type EpisodeSummary } from "../src";

const midnight = Date.parse("2026-01-02T00:00:00+09:00");
function row(n: number, time: number | null): EpisodeSummary {
  return { episode_id: "e-0000000" + n, episode_number: 2, title: "東京 Bun_100%", status: "scheduled",
    published_at_ms: time, sha256: "a".repeat(64) };
}
const rows: EpisodeSummary[] = [row(3, midnight), { ...row(4, null), episode_number: null, title: null, status: "draft" },
  row(1, midnight - 1), row(2, midnight), { ...row(5, midnight + 1), status: "publishing" }];
const list = (q: EpisodeQuery) => selectEpisodes(rows, q, "Asia/Tokyo").map(r => Number(r.episode_id.slice(-1)));

test("intersects literal title, status, number and ID filters before limiting", () => {
  expect(list({ search: "京 bUN_100%", episode_number: 2, status: "scheduled", limit: 2 })).toEqual([2, 3]);
  expect(list({ search: "Bun%100" })).toEqual([]);
  expect(list({ episode_id: "e-00000003", episode_number: 2 })).toEqual([3]);
  expect(list({ episode_id: "e-00000003", status: "published" })).toEqual([]);
  expect(list({ sort: "oldest", status: "scheduled", limit: 1 })).toEqual([1]);
});

test("undated records sort last, ties sort by ID and input order is preserved", () => {
  expect(list({})).toEqual([5, 2, 3, 1, 4]);
  expect(list({ sort: "oldest" })).toEqual([1, 2, 3, 5, 4]);
  expect(rows[0]!.episode_id).toBe("e-00000003");
});

test("date-only and offset filters exclude endpoints and omit undated records", () => {
  expect(list({ before: "2026-01-02" })).toEqual([1]);
  expect(list({ after: "2026-01-01" })).toEqual([5, 2, 3]);
  expect(list({ after: "2026-01-01T15:00:00Z" })).toEqual([5]);
  expect(list({ before: "2026-01-02T00:00:00+09:00" })).toEqual([1]);
});

test("publication requires a start, interrupted work can recover and withdrawal remains possible", () => {
  expect(transitionEpisode("scheduled", "start")).toBe("publishing");
  expect(() => transitionEpisode("scheduled", "complete")).toThrow();
  expect(transitionEpisode("publishing", "complete")).toBe("published");
  expect(transitionEpisode("published", "start")).toBe("published");
  expect(transitionEpisode("publishing", "fail")).toBe("error");
  expect(transitionEpisode("error", "recover")).toBe("publishing");
  expect(transitionEpisode("publishing", "cancel")).toBe("unpublished");
  expect(() => transitionEpisode("publishing", "reserve")).toThrow();
});

test("force applies only to withdrawal of published Episodes", () => {
  expect(scheduleConflict("scheduled", 11, 10, false, false)).toBeNull();
  expect(scheduleConflict("published", 11, 10, false, false)).toBe("force_required");
  expect(scheduleConflict("published", 11, 10, true, false)).toBeNull();
  expect(scheduleConflict("published", 11, 11, true, false)).toBe("invalid_time");
  expect(scheduleConflict("publishing", 11, 10, true, false)).toBe("delivery_unresolved");
  expect(scheduleConflict("error", 11, 10, true, true)).toBe("delivery_unresolved");
});
