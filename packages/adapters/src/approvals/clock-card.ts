import { CLOCK_WEEKDAYS, ClockOperation } from "@rakazo/contracts";
import type { WordedText } from "@rakazo/core";
import { row, say } from "@rakazo/core";
import type { calendarCard } from "./calendar-card.js";
import { valueRow } from "./card-rows.js";

const FROM_MONDAY = [...CLOCK_WEEKDAYS.slice(1), CLOCK_WEEKDAYS[0]];
const shortDay = (day: string) => day.charAt(0).toUpperCase() + day.slice(1, 3);

/** 5,400 as `1 hour 30 minutes`, whose parts apps count in their own language. */
function lengthText(seconds: number): string {
  const count = (many: number, unit: string) =>
    many ? [`${many} ${unit}${many > 1 ? "s" : ""}`] : [];
  const minutes = Math.floor(seconds / 60);
  return [
    ...count(Math.floor(minutes / 60), "hour"),
    ...count(minutes % 60, "minute"),
    ...count(seconds % 60, "second"),
  ].join(" ");
}

/**
 * A request to the clock app of the owner's phone in words, or undefined for one that the phone
 * would not get. Its time is the phone's own, so no zone turns it into another.
 */
export function clockCard(
  action: string,
  input: Record<string, unknown>,
): ReturnType<typeof calendarCard> {
  const operation = ClockOperation.safeParse({ action, input }).data;
  if (!operation) return undefined;
  // The last line keeps every card from being empty, which a watch would not show.
  const card = (title: WordedText, ...lines: WordedText[]) => {
    return { title, top: [...lines, say("clockApp")], rows: [], rest: {} };
  };
  if (operation.action === "open_phone_clock")
    return card(say(operation.input.tab === "alarms" ? "openAlarms" : "openTimers"));
  const { label } = operation.input;
  const labels = label ? [row(say("label"), valueRow("", label).text)] : [];
  if (operation.action === "start_phone_timer")
    return card(say("startTimer", lengthText(operation.input.seconds)), ...labels);
  const { time, date, repeat = [] } = operation.input;
  const days = FROM_MONDAY.filter((day) => repeat.includes(day)).map(shortDay);
  const day = date && `${shortDay(CLOCK_WEEKDAYS[new Date(date).getUTCDay()]!)} ${date}`;
  const when = day
    ? row(say("date"), say("phoneDay", day))
    : row(say("repeats"), say("weekdays", days.length === 7 ? "Every day" : days.join(", ")));
  return card(say("setAlarm", time), when, ...labels);
}
