import type { CalendarEntry } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { splitRepeatingRoutines } from "./repeating-routines.js";

const entry = (id: string, source: CalendarEntry["source"], routineId: string | null = null) =>
  ({ id, source, routineId }) as CalendarEntry;

it("sets repeating routines apart and keeps one-time runs with the events", () => {
  const { events, repeating } = splitRepeatingRoutines([
    entry("brief-1", "routine", "brief"),
    entry("dentist", "collection"),
    entry("brief-2", "routine", "brief"),
    entry("reminder", "routine", "once"),
    entry("standup", "meeting"),
  ]);
  expect(events.map(({ id }) => id)).toEqual(["dentist", "reminder", "standup"]);
  expect(repeating.map(({ id }) => id)).toEqual(["brief-1", "brief-2"]);
});
