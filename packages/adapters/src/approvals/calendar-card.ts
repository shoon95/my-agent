import { CalendarOperation, CalendarResults } from "@rakazo/contracts";
import type { CardPhrase, WordedText } from "@rakazo/core";
import { cardTitleText, joinWords, previewLine, say } from "@rakazo/core";
import * as z from "zod";
import type { ValueRow } from "./card-rows.js";
import { valueRow } from "./card-rows.js";

/**
 * What the owner's device and connected accounts call the calendars and reminder lists a run has
 * listed, by `nameKey`. A bot can write any name beside an id, so cards take names only from here.
 */
export const CalendarNames = z.record(z.string(), z.string());
export type CalendarNames = z.infer<typeof CalendarNames>;

type Kind = "device" | "connected" | "list";
const nameKey = (kind: Kind, accountId: string, id: string) =>
  JSON.stringify([kind, accountId, id]);

/** The names in the answer to a listing. */
export function listedCalendarNames(operation: CalendarOperation, data: unknown): CalendarNames {
  const names: CalendarNames = {};
  const add = (key: string, { name, accountName }: { name: string; accountName: string }) => {
    names[key] = accountName && accountName !== name ? `${name} (${accountName})` : name;
  };
  if (operation.action === "list_calendars") {
    const listed = CalendarResults.list_calendars.safeParse(data).data?.calendars ?? [];
    for (const info of listed)
      if (look(info.name) && info.source === operation.input.source)
        add(nameKey(info.source, info.accountId, info.calendarId), info);
  } else if (operation.action === "list_reminders") {
    const listed = CalendarResults.list_reminders.safeParse(data).data?.lists ?? [];
    for (const info of listed)
      if (look(info.name)) add(nameKey("list", info.accountId, info.listId), info);
  }
  return names;
}

const singleBlanks = (text: string) => text.replace(/[^\S\r\n\u2028\u2029]+/g, " ");

/** One line, with a sign for each line break and hidden character, and no run of blanks. */
const oneLine = (text: string) => previewLine(singleBlanks(text));

const field = (label: CardPhrase, text: string) => valueRow(say(label), singleBlanks(text));

const textField = (label: CardPhrase, text = "") => (text.trim() ? [field(label, text)] : []);

/** What the eye sees of a name: no invisible characters, and one form for letters stored in several. */
const look = (name: string) =>
  oneLine(name)
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();

/** The name the run listed for a calendar or list, or its ids if none or another reads the same. */
function namedField(label: "calendar" | "list", key: string, names: CalendarNames, ids: object) {
  const isList = (key: string) => key.startsWith('["list"');
  const name = Object.hasOwn(names, key) ? names[key]! : "";
  const alike = Object.entries(names).filter(
    ([k, other]) => isList(k) === isList(key) && look(other) === look(name),
  );
  return field(label, name && alike.length === 1 ? name : JSON.stringify(ids));
}

const EVERY: Record<"daily" | "weekly", CardPhrase> = { daily: "everyDays", weekly: "everyWeeks" };

/**
 * A calendar or reminder request in words, or undefined for one that would not run as written.
 * `rest` holds what the lines leave out, for the card to show as any argument.
 */
export function calendarCard(
  action: string,
  input: Record<string, unknown>,
  names: CalendarNames = {},
):
  | { title: WordedText; top: WordedText[]; rows: ValueRow[]; rest: Record<string, unknown> }
  | undefined {
  const operation = CalendarOperation.safeParse({ action, input }).data;
  if (operation?.action === "create_calendar_event") {
    const { calendar, event, ...rest } = operation.input;
    const { title, timing, recurrence, location, notes, ...more } = event;
    const { source, accountId, calendarId } = calendar;
    const top = [timingLine(timing)];
    if (recurrence) {
      const { frequency, interval, count } = recurrence;
      const every = say(EVERY[frequency], String(interval));
      top.push(joinWords(count ? [every, say("repeatCount", String(count))] : [every], " · "));
    }
    const rows = [
      // Before the bot's own text, which can fill what a card holds.
      namedField("calendar", nameKey(source, accountId, calendarId), names, calendar),
      ...textField("location", location),
      ...textField("notes", notes),
    ];
    return {
      title: say("addEvent", cardTitleText(oneLine(title))),
      top,
      rows,
      rest: { ...rest, ...more },
    };
  }
  if (operation?.action === "create_reminder" || operation?.action === "complete_reminder") {
    const { list } = operation.input;
    const listed = namedField("list", nameKey("list", list.accountId, list.listId), names, list);
    if (operation.action === "complete_reminder") {
      const { list: _, ...rest } = operation.input;
      return { title: say("completeReminder"), top: [], rows: [listed], rest };
    }
    const { list: _, title, due, notes, ...rest } = operation.input;
    const top = due ? [say("moment", due.at, due.timeZone)] : [];
    const rows = [listed, ...textField("notes", notes)];
    return { title: say("addReminder", cardTitleText(oneLine(title))), top, rows, rest };
  }
  return undefined;
}

type EventInput = Extract<CalendarOperation, { action: "create_calendar_event" }>["input"];

function timingLine({ allDay, start, end, timeZone }: EventInput["event"]["timing"]): WordedText {
  if (!allDay) return say("span", start, end, timeZone);
  // The stored end is the day after the last one.
  const last = new Date(Date.parse(end) - 86_400_000).toISOString().slice(0, 10);
  return last === start ? say("day", start, timeZone) : say("days", start, last, timeZone);
}
