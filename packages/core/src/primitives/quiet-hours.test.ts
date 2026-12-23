import { describe, expect, it } from "vitest";
import cases from "./quiet-hours.cases.json" with { type: "json" };
import { quietHoursEnd } from "./quiet-hours.js";

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

// The phone app reads the same table: [name, start, end, now, end of the quiet hours or null].
describe.each(Object.entries(cases))("%s", (timezone, rows) => {
  it.each(rows as Array<[string, string, string, string, string | null]>)(
    "%s",
    (_name, start, end, now, until) => {
      expect(
        quietHoursEnd({ start: minutes(start), end: minutes(end) }, timezone, new Date(now)),
      ).toEqual(until === null ? null : new Date(until));
    },
  );
});

it("reads the hours in UTC without a time zone, and is never quiet without hours", () => {
  const now = new Date("2026-12-22T23:30:00Z");
  const night = { start: minutes("23:00"), end: minutes("07:00") };
  expect(quietHoursEnd(night, null, now)).toEqual(new Date("2026-12-23T07:00:00Z"));
  expect(quietHoursEnd(null, "Asia/Seoul", now)).toBeNull();
});
