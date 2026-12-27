import type { CalendarEntry } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { splitRepeatingRoutines } from "./repeating-routines.js";

const entry = (id: string, source: CalendarEntry["source"], repeats?: boolean) =>
  ({ id, source, repeats }) as CalendarEntry;

it("sets a repeating routine apart even when the range holds one run, not one-time runs", () => {
  const { events, repeating } = splitRepeatingRoutines([
    entry("monthly", "routine", true),
    entry("dentist", "collection"),
    entry("reminder", "routine", false),
    entry("standup", "meeting"),
  ]);
  expect(events.map(({ id }) => id)).toEqual(["dentist", "reminder", "standup"]);
  expect(repeating.map(({ id }) => id)).toEqual(["monthly"]);
});
