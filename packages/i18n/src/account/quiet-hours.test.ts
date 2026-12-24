import type { QuietHours } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { quietHoursSetting } from "./quiet-hours.js";

const setting = (quietHours: QuietHours, locale = "en") =>
  quietHoursSetting({ timezone: null, chatPreferences: { quietHours } } as never, locale);

it("offers every half hour, and a saved time between two of them", () => {
  const [start, end] = setting({ start: 23 * 60 + 15, end: 7 * 60 }, "ko")!.times;
  expect(end!.choices).toHaveLength(48);
  expect(start!.choices.slice(-3).map((choice) => choice.label)).toEqual([
    "오후 11:00",
    "오후 11:15",
    "오후 11:30",
  ]);
});

it("marks only an end that comes after midnight", () => {
  const [start, end] = setting({ start: 60, end: 7 * 60 })!.times;
  const marked = (row: typeof end) =>
    row!.choices.filter((choice) => choice.label.includes("next day")).map(({ key }) => key);
  expect(marked(start)).toEqual([]);
  expect(marked(end)).toEqual(["0", "30"]);
  expect(end!.pick("60")).toBeNull();
  expect(end!.pick("0")).toEqual({ start: 60, end: 0 });
});
