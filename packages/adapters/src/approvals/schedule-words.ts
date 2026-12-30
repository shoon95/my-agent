import type { WordedText } from "@rakazo/core";
import { ENGLISH_CRON_LABELS, formatCron, isEndOfZonedDay, say, wallClock } from "@rakazo/core";

const pad = (part: number) => String(part).padStart(2, "0");

export const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** An instant on the clock of `zone`, to the minute as routines show their times, or to `step`. */
export function moment(at: Date, zone: string, step = MINUTE): WordedText {
  const shown = Math.floor(at.getTime() / step) * step;
  const clock = wallClock(new Date(shown), zone);
  const offset = (Date.parse(`${clock}Z`) - shown) / MINUTE;
  const [hours, minutes] = [Math.floor(Math.abs(offset) / 60), Math.abs(offset) % 60].map(pad);
  return say("moment", `${clock}${offset < 0 ? "-" : "+"}${hours}:${minutes}`, zone);
}

/** When a routine ends: its last day where it runs until that day is over. */
export function endWords(endsAt: Date, zone: string): WordedText {
  const lastDay = wallClock(endsAt, zone).slice(0, 10);
  return isEndOfZonedDay(endsAt, zone) ? say("oneDay", lastDay, zone) : moment(endsAt, zone);
}

/** A schedule, always with its zone in the same row, or a phone could fold the zone alone. */
export function cronWords(cron: string, zone: string): string | WordedText {
  // Schedules that no words fit come back as given.
  const words = formatCron(cron, { ...ENGLISH_CRON_LABELS, cron: "" });
  return words === cron ? `${cron} (${zone})` : say("cron", words, cron, zone);
}
