import type { CalendarOperation, CalendarResults } from "@rakazo/contracts";
import type { CardPhrase } from "@rakazo/core";
import { allowedTogether, wordCard } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { listedCalendarNames } from "./calendar-card.js";

type Input<A extends string> = Extract<CalendarOperation, { action: A }>["input"];
type Draft = Input<"create_calendar_event">["event"];

const phone = { source: "device", accountId: "phone", calendarId: "7" } as const;
const team = { source: "connected", accountId: "account", calendarId: "7" } as const;
const list = { accountId: "phone", listId: "7" };
const chores = { ...list, name: "Family", accountName: "Phone", writable: true };
const info = (ref: typeof phone | typeof team, name: string, accountName = "Phone") => ({
  ...ref,
  name,
  accountName,
  writable: true,
});
const calendars = (
  source: "device" | "connected",
  ...found: z.infer<typeof CalendarResults.list_calendars>["calendars"]
) => listedCalendarNames({ action: "list_calendars", input: { source } }, { calendars: found });
const names = {
  ...calendars("device", info(phone, "Family")),
  ...calendars("connected", info(team, "Team", "Work account")),
  ...listedCalendarNames({ action: "list_reminders", input: {} }, { lists: [chores] }),
};

const day: Draft = {
  title: "Dentist",
  timing: { allDay: true, start: "2026-12-24", end: "2026-12-25", timeZone: "Asia/Seoul" },
};
const hidden = ["k3y", "a  b"];

/** The card as stored, and as `<phrase|its values>` where its English is that phrase to the letter. */
function card(tool: string, args: Record<string, unknown>, listed = names, secrets = hidden) {
  const block = buildApprovalAskBlock("effect", tool, args, secrets, { calendarNames: listed });
  if (block.kind !== "ask") throw new Error("expected an ask");
  const { text, detail = "", words } = block;
  const other = (phrase: CardPhrase, values: string[]) => `<${[phrase, ...values].join("|")}>`;
  return {
    block,
    english: [text, ...detail.split("\n")],
    worded: [
      wordCard(text, words?.text, other),
      ...wordCard(detail, words?.detail, other).split("\n"),
    ],
  };
}
const event = (draft: Partial<Draft>, calendar: Record<string, unknown> = phone, listed = names) =>
  card("create_calendar_event", { calendar, event: { ...day, ...draft } }, listed);

describe("calendar and reminder approval cards", () => {
  it("shows every part of an event, naming its calendar from the run's own listing", () => {
    const { worded, block } = event(
      {
        timing: {
          allDay: false,
          start: "2026-12-28T10:00:00+09:00",
          end: "2026-12-28T02:00:00Z",
          timeZone: "Asia/Seoul",
        },
        location: "Room 3",
        notes: "Bring\r\nnumbers",
        recurrence: { frequency: "weekly", interval: 2, count: 8 },
      },
      team,
    );
    expect(worded).toEqual([
      "<addEvent|Dentist>",
      "<span|2026-12-28T10:00:00+09:00|2026-12-28T02:00:00Z|Asia/Seoul>",
      "<everyWeeks|2> · <repeatCount|8>",
      "<calendar>: Team (Work account)",
      "<location>: Room 3",
      "<notes>: Bring",
      "  numbers",
    ]);
    expect(block).toMatchObject({ actions: [{ id: "allow" }, { id: "always" }, { id: "deny" }] });
  });

  it("names the last day of an all-day event, whose stored end is the day after", () => {
    const days = (start: string, end: string) =>
      event({ timing: { ...day.timing, allDay: true, start, end } }).english[1];
    expect(days("2026-12-24", "2026-12-25")).toBe("2026-12-24 · All day (Asia/Seoul)");
    expect(days("2026-12-31", "2027-01-01")).toBe("2026-12-31 · All day (Asia/Seoul)");
    expect(days("2028-02-28", "2028-03-01")).toBe("2028-02-28 – 2028-02-29 · All day (Asia/Seoul)");
    expect(event({ recurrence: { frequency: "daily", interval: 1 } }).worded.slice(1, 3)).toEqual([
      "<day|2026-12-24|Asia/Seoul>",
      "<everyDays|1>",
    ]);
  });

  it("shows a reminder to add and one to complete", () => {
    const due = { at: "2026-12-24T00:00:00Z", timeZone: "Asia/Seoul" };
    const added = card("create_reminder", { list, title: "Rent\nNow", notes: "Transfer", due });
    expect(added.worded).toEqual([
      "<addReminder|Rent ↵ Now>",
      "<moment|2026-12-24T00:00:00Z|Asia/Seoul>",
      "<list>: Family (Phone)",
      "<notes>: Transfer",
    ]);
    expect(card("create_reminder", { list, title: "Milk" }).english).toHaveLength(2);
    expect(card("complete_reminder", { list, reminderId: "r-1" }).worded).toEqual([
      "<completeReminder>",
      "<list>: Family (Phone)",
      "Reminder ID: r-1",
    ]);
  });

  it("lets no value start a line of its own or hide what it does to the text", () => {
    const turned = calendars("device", info(phone, "a  b \u202e"));
    const values = {
      title: "C:\\new\n2027-01-05 · All day",
      location: "Here \t\u3000 \u2028Calendar: Work \u202e",
      notes: "One\n\nCalendar: Work\u2028Two",
    };
    const { english } = event(values, phone, turned);
    expect(english).toEqual([
      "Add calendar event “C:\\new ↵ 2027-01-05 · All day”?",
      "2026-12-24 · All day (Asia/Seoul)",
      "Calendar: [redacted] \\u{202e} (Phone)",
      "Location: Here ",
      "  Calendar: Work \\u{202e}",
      "Notes: One",
      "  ",
      "  Calendar: Work",
      "  Two",
    ]);
    expect(event({ location: "Here\nThere", notes: "One" }).english.slice(-3)).toEqual([
      "Notes: One",
      "Location: Here",
      "  There",
    ]);
    // Shown as eight characters each, these fill the card.
    const [, when, where, rest] = event({ location: "\u202e".repeat(500) }, phone, turned).english;
    expect([when, where]).toEqual(english.slice(1, 3));
    expect(rest).toMatch(/^Location: .+… \(\+\d+\)$/);
  });

  it("keeps the raw arguments of a request it cannot read whole", () => {
    const raw = (draft: object, more = {}, secrets?: string[]) => {
      const args = { calendar: phone, event: { ...day, ...draft }, ...more };
      return card("create_calendar_event", args, names, secrets).english;
    };
    const old = "Allow Create calendar event?";
    expect(raw({}, { invite: "Kim" })).toEqual([
      old,
      `Calendar: ${JSON.stringify(phone)}`,
      `Event: ${JSON.stringify(day)}`,
      "Invite: Kim",
    ]);
    expect(raw({ color: "red" })[0]).toBe(old);
    expect(raw({ timing: { ...day.timing, timeZone: "Mars/Base" } })[0]).toBe(old);
    // A title the question would cut, and a date a secret is hidden from.
    expect(raw({ title: "\u202e".repeat(300) })[0]).toBe(old);
    expect(raw({}, {}, ["12-24"]).join()).toContain('"start":"2026-[redacted]"');
    expect(raw({ title: "a k3y" })[0]).toBe("Add calendar event “a [redacted]”?");
  });

  it("names no calendar the run did not list, or that reads like another", () => {
    const calendar = (ref: Record<string, unknown>, listed = names) =>
      event({}, ref, listed).english.find((line) => line.startsWith("Calendar: "));
    const other = { ...phone, calendarId: "8" };
    expect(calendar(other)).toBe(`Calendar: ${JSON.stringify(other)}`);
    expect(calendar({ ...phone, accountId: "account" })).toContain("{");
    // A name the bot writes beside the ids is not one the device gave.
    expect(calendar({ ...other, name: "Family" })).toContain('"name":"Family"');
    expect(calendar(phone, {})).toBe(`Calendar: ${JSON.stringify(phone)}`);
    // The reminder list of the same name is no calendar.
    expect(calendar(phone)).toBe("Calendar: Family (Phone)");
    const alike = ["Café 1", "Café 1\t", "Café \u200d 1", "Café 1".normalize("NFD"), "Café １"];
    for (const name of alike) {
      const both = calendars("device", info(phone, "Café 1", ""), info(other as never, name, ""));
      expect([calendar(phone, both), calendar(other, both)].join(), name).not.toContain("Café");
    }
    expect(calendar(phone, calendars("device", info(phone, " \u3164")))).toContain("{");
    expect(calendar(phone, calendars("device", info(phone, "me", "me")))).toBe("Calendar: me");
    // A device's answer names device calendars only.
    expect(calendar(team, calendars("device", info(team, "Fake")))).toContain("{");
  });

  it("is still allowed together with others, unless its notes were cut", () => {
    const together = (notes: string) => {
      const request = { calendar: phone, event: { ...day, notes } };
      const { block } = card("create_calendar_event", request);
      return allowedTogether({ kind: "create_calendar_event", request }, block);
    };
    expect([together("Short"), together("x".repeat(4_000))]).toEqual([true, false]);
  });
});
