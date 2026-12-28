import { cronFromPreset, presetFromCron } from "@rakazo/core";
import { expect, it } from "vitest";
import { scheduleDay, withScheduleDay } from "./schedule-day";

it.each([
  ["30 18 * * 2", { freq: "Every week", day: 2, time: "6:30 PM" }],
  ["0 9 * * 0", { freq: "Every week", day: 0, time: "9:00 AM" }],
  ["0 9 * * 1", { freq: "Every week", day: 1, time: "9:00 AM" }],
  ["0 9 25 * *", { freq: "Every month", day: 25, time: "9:00 AM" }],
  ["0 9 1 * *", { freq: "Every month", day: 1, time: "9:00 AM" }],
] as const)("%s를 고른 날로 읽고 그대로 되돌린다", (cron, day) => {
  const preset = presetFromCron(cron);
  expect(scheduleDay(preset)).toEqual(day);
  expect(cronFromPreset(withScheduleDay(preset, day))).toBe(cron);
});

it.each([
  "0 9 * * 1-5",
  "0 9 * * 1,3",
  "0 9 13 * 5",
  "*/5 * * * *",
  "0 9 * 3 2",
  "0 25 * * 2",
  "0 9 32 * *",
])("%s는 하루를 고른 일정이 아니다", (cron) =>
  expect(scheduleDay(presetFromCron(cron))).toBeNull(),
);
