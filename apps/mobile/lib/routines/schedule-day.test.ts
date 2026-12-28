import { cronFromPreset, ENGLISH_CRON_LABELS, presetFromCron } from "@rakazo/core";
import { expect, it } from "vitest";
import { scheduleDay, scheduleWords, toggledDays, withScheduleDay } from "./schedule-day";

it.each([
  ["30 18 * * 2", { freq: "Every week", days: [2], time: "6:30 PM" }],
  ["0 9 * * 0", { freq: "Every week", days: [0], time: "9:00 AM" }],
  ["0 9 * * 1", { freq: "Every week", days: [1], time: "9:00 AM" }],
  ["0 9 * * 1,3", { freq: "Every week", days: [1, 3], time: "9:00 AM" }],
  ["0 9 * * 0,6", { freq: "Every week", days: [0, 6], time: "9:00 AM" }],
  ["0 9 25 * *", { freq: "Every month", day: 25, time: "9:00 AM" }],
  ["0 9 1 * *", { freq: "Every month", day: 1, time: "9:00 AM" }],
] as const)("%s를 고른 날로 읽고 그대로 되돌린다", (cron, day) => {
  const preset = presetFromCron(cron);
  expect(scheduleDay(preset)).toEqual(day);
  expect(cronFromPreset(withScheduleDay(preset, day))).toBe(cron);
});

it.each([
  "0 9 * * 1-5",
  "0 9,18 * * 1,3",
  "0 9 * * */2",
  "0 9 13 * 5",
  "*/5 * * * *",
  "0 9 * 3 2",
  "0 25 * * 2",
  "0 9 32 * *",
])("%s는 요일이나 날짜를 고른 일정이 아니다", (cron) =>
  expect(scheduleDay(presetFromCron(cron))).toBeNull(),
);

it("주중을 하나씩 다 골라도 요일을 고른 일정으로 남는다", () => {
  const four = presetFromCron("0 9 * * 1-4");
  const all = withScheduleDay(four, { freq: "Every week", days: [5, 4, 3, 2, 1], time: "9:00 AM" });
  expect(cronFromPreset(all)).toBe("0 9 * * 1,2,3,4,5");
  expect(scheduleDay(presetFromCron(cronFromPreset(all)))?.freq).toBe("Every week");
});

it("칸 사이 공백이 여러 개여도 고른 요일을 읽는다", () =>
  expect(scheduleDay(presetFromCron("0  9 *\t* 1,3"))).toEqual({
    freq: "Every week",
    days: [1, 3],
    time: "9:00 AM",
  }));

it("요일을 켜고 끄되 마지막 하나는 남긴다", () => {
  expect(toggledDays([1], 3)).toEqual([1, 3]);
  expect(toggledDays([1, 3], 1)).toEqual([3]);
  expect(toggledDays([3], 3)).toEqual([3]);
});

it("말로 옮길 수 없는 규칙은 null이다", () => {
  expect(scheduleWords("0 9,18 * * *", ENGLISH_CRON_LABELS)).toBe(
    "Every day at 9:00 AM and 6:00 PM",
  );
  expect(scheduleWords("*/10 9-18 * * 1-5", ENGLISH_CRON_LABELS)).toBeNull();
});
