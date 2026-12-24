import { expect, it } from "vitest";
import {
  CalendarEntrySchema,
  CreateCalendarEntryInput,
  UpdateCalendarEntryInput,
} from "./calendar.js";

const event = { title: "Dentist", startsAt: "2026-12-26T01:00:00.000Z" };
const created = (location: unknown) => CreateCalendarEntryInput.parse({ ...event, location });

it("keeps an event's place on one line and reads an empty one as none", () => {
  expect(created("  110 Sejong-daero,\r\n Seoul ").location).toBe("110 Sejong-daero, Seoul");
  expect(created(` ${"a".repeat(300)} `).location).toHaveLength(300);
  expect(() => created("a".repeat(301))).toThrow();
  for (const none of ["", " \n ", null]) expect(created(none).location).toBeNull();
});

it("tells leaving the place alone from clearing it", () => {
  const changed = (more: object) => UpdateCalendarEntryInput.parse({ recordId: "r1", ...more });
  expect(changed({ title: "Dentist" }).location).toBeUndefined();
  expect(changed({ location: null }).location).toBeNull();
});

it("reads events from a server that does not send a place", () => {
  const { location } = CalendarEntrySchema.parse({
    ...event,
    id: "rec:r1",
    source: "collection",
    endsAt: null,
    allDay: false,
    status: "planned",
    notes: null,
    editable: true,
    collectionId: "c1",
    recordId: "r1",
    routineId: null,
    botId: null,
    meetingSessionId: null,
  });
  expect(location).toBeNull();
});
