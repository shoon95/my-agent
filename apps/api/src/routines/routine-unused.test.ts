import { expect, it } from "vitest";
import { routineUnusedReason } from "./routine-unused.js";

const DAY_MS = 86_400_000;
const now = new Date("2030-06-15T12:00:00.000Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);
const off = {
  active: false,
  crons: ["0 9 * * *"],
  onceAt: null as Date | null,
  lastRunAt: null as Date | null,
  endsAt: null as Date | null,
  failurePaused: false,
  resumeOnRestore: false,
  updatedAt: daysAgo(1),
};
const once = { ...off, crons: ["@once"] };
const paused = { from: daysAgo(3), until: daysAgo(1) };
const pausedForGood = { from: daysAgo(3), until: null };

it.each([
  ["turned off lately", off, null, null],
  ["off for 30 days to the moment", { ...off, updatedAt: daysAgo(30) }, null, null],
  ["off for longer", { ...off, updatedAt: daysAgo(31) }, null, "off"],
  ["stopped by failing runs", { ...off, failurePaused: true }, null, "failing"],
  ["past its end, however it stopped", { ...off, endsAt: now, failurePaused: true }, null, "ended"],
  ["ending later", { ...off, endsAt: daysAgo(-1) }, null, null],
  ["one time that fell in the pause", { ...once, onceAt: daysAgo(2) }, paused, "missed"],
  [
    "one time that fell in a pause still on",
    { ...once, onceAt: daysAgo(2) },
    pausedForGood,
    "missed",
  ],
  ["one time due as the pause ended", { ...once, onceAt: daysAgo(1) }, paused, "past"],
  ["one time before the pause", { ...once, onceAt: daysAgo(4) }, paused, "past"],
  ["one time without a pause", { ...once, onceAt: daysAgo(2) }, null, "past"],
  ["one time still ahead", { ...once, onceAt: daysAgo(-2) }, pausedForGood, null],
  [
    "one time still ahead that ran before",
    { ...once, onceAt: daysAgo(-7), lastRunAt: daysAgo(1) },
    null,
    null,
  ],
  [
    "one time still ahead, off for longer",
    { ...once, onceAt: daysAgo(-60), updatedAt: daysAgo(31) },
    null,
    null,
  ],
  ["one time nobody noted", once, paused, null],
  ["one time nobody noted that ran", { ...once, lastRunAt: daysAgo(2) }, paused, "past"],
  [
    "one time that ran, then missed the next one it was set for",
    { ...once, onceAt: daysAgo(2), lastRunAt: daysAgo(9) },
    paused,
    "missed",
  ],
  [
    "one time that ran, then was paused over",
    { ...once, onceAt: daysAgo(2), lastRunAt: daysAgo(2) },
    paused,
    "past",
  ],
])("%s", (_name, routine, pause, reason) => {
  expect(routineUnusedReason(routine, pause, now)).toBe(reason);
  // On again, it is in use whatever happened before.
  expect(routineUnusedReason({ ...routine, active: true }, pause, now)).toBeNull();
});
