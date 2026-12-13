import { expect, test } from "bun:test";
import { scheduleConflict } from "../src";

test("force applies only to withdrawal of published Episodes", () => {
  expect(scheduleConflict("scheduled", 11, 10, false, false)).toBeNull();
  expect(scheduleConflict("published", 11, 10, false, false)).toBe("force_required");
  expect(scheduleConflict("published", 11, 10, true, false)).toBeNull();
  expect(scheduleConflict("published", 11, 11, true, false)).toBe("invalid_time");
  expect(scheduleConflict("publishing", 11, 10, true, false)).toBe("delivery_unresolved");
  expect(scheduleConflict("error", 11, 10, true, true)).toBe("delivery_unresolved");
});
