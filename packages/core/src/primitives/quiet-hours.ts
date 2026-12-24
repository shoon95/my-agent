import type { QuietHours } from "@rakazo/contracts";
import { DAY_MS, instantOfWallTime, validTimezoneOrUtc, wallTime } from "./time.js";

const MINUTE_MS = 60_000;

/** What turning quiet hours on starts with: 11 PM to 7 AM. */
export const DEFAULT_QUIET_HOURS: QuietHours = { start: 23 * 60, end: 7 * 60 };

/**
 * When the quiet hours running at `now` end, or null outside them. The start counts as quiet and
 * the end does not. Every client agrees through quiet-hours.cases.json.
 */
export function quietHoursEnd(
  hours: QuietHours | null | undefined,
  timezone: string | null | undefined,
  now: Date,
): Date | null {
  if (!hours) return null;
  const zone = validTimezoneOrUtc(timezone ?? "UTC");
  const today = Math.floor(wallTime(now.getTime(), zone) / DAY_MS) * DAY_MS;
  // The stretch that began yesterday can still be running after midnight.
  for (const day of [today - DAY_MS, today]) {
    const start = instantOfWallTime(day + hours.start * MINUTE_MS, zone);
    const endDay = hours.end > hours.start ? day : day + DAY_MS;
    const end = instantOfWallTime(endDay + hours.end * MINUTE_MS, zone);
    if (start <= now.getTime() && now.getTime() < end) return new Date(end);
  }
  return null;
}
