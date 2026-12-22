import { expect, it } from "vitest";
import { ClockActions } from "./personal-clock.js";

const alarm = (input: object) =>
  ClockActions.set_phone_alarm.safeParse({ time: "07:00", ...input });

it("takes either the day an alarm rings or the days it repeats", () => {
  expect(alarm({ date: "2026-12-24" }).success).toBe(true);
  expect(alarm({ repeat: ["monday"] }).success).toBe(true);
  for (const input of [{}, { date: "2026-12-24", repeat: ["monday"] }])
    expect(alarm(input).error?.issues[0]?.message).toContain("date");
});

it("reads the same days in any order as the same alarm", () => {
  const repeat = ["sunday", "saturday"];
  expect(alarm({ repeat: ["saturday", "sunday", "saturday"] }).data).toEqual({
    time: "07:00",
    repeat,
  });
  expect(alarm({ repeat }).data).toEqual({ time: "07:00", repeat });
});
