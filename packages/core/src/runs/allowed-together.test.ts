import { CalendarActions, EventDraft } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { allowedTogether } from "./approval/allowed-together.js";

const card = { text: "Allow Create reminder?", detail: "Title: Milk" };

const call = (kind: string, request: unknown = {}) => ({ kind, request });

it("allows several at once only for new things of the owner's", () => {
  for (const tool of ["create_reminder", "create_space"])
    expect(allowedTogether(call(tool), card), tool).toBe(true);
  // Restoring an archived bot leaves off its one-time routines and the runs that were stopped.
  for (const tool of ["archive_bot", "shell", "gmail_send_email", "request_payment", "later", ""])
    expect(allowedTogether(call(tool), card), tool).toBe(false);
  expect(allowedTogether(call("create_space"), { text: "Create space “Home”?" })).toBe(true);
});

it("allows an event along with others only on the device, which names its calendar and asks", () => {
  const on = (calendar?: unknown) =>
    allowedTogether(call("create_calendar_event", { calendar }), card);
  expect(on({ source: "device", accountId: "a", calendarId: "c" })).toBe(true);
  // A connected account's calendar can be another person's or a team's.
  expect(on({ source: "connected", accountId: "a", calendarId: "c" })).toBe(false);
  for (const unreadable of [undefined, null, "device", ["device"], {}])
    expect(on(unreadable)).toBe(false);
  expect(allowedTogether(call("create_calendar_event", null), card)).toBe(false);
});

it("leaves out a card that does not show all it would do", () => {
  const { text, detail } = card;
  for (const shown of [
    { text: "Allow Create reminder…", detail },
    { text, detail: "Notes: buy…" },
    { text: "Allow Create reminder → [redacted]?", detail },
    { text, detail: "Title: [redacted]\nNotes: milk" },
  ])
    expect(allowedTogether(call("create_reminder"), shown), JSON.stringify(shown)).toBe(false);
});

it("relies on an event that can name no guests to invite", () => {
  // A field that reaches other people takes create_calendar_event off the list.
  const fields = ["location", "notes", "recurrence", "timing", "title"];
  expect(Object.keys(EventDraft.shape).sort()).toEqual(fields);
  const input = Object.keys(CalendarActions.create_calendar_event.shape);
  expect(input.sort()).toEqual(["calendar", "event"]);
});
