import { ph, t } from "@lingui/core/macro";
import type { Me, QuietHours } from "@rakazo/contracts";

export const quietHoursTitle = () => t`Quiet hours`;

/** What the setting shows, or null without one: an older server, or no account loaded yet. */
export function quietHoursSetting(
  me: Pick<Me, "chatPreferences" | "timezone"> | undefined,
  locale: string,
) {
  const hours = me?.chatPreferences?.quietHours;
  if (!me || hours === undefined) return null;
  return {
    title: quietHoursTitle(),
    detail: t`Calls still ring. Chat alerts wait and arrive as one when quiet hours end.`,
    on: hours !== null,
    times: hours ? [timeRow(hours, "start", locale), timeRow(hours, "end", locale)] : [],
    sameTime: t`Choose different start and end times.`,
    // The server reads the hours in UTC until the account has a timezone.
    timezone: { label: t`Timezone`, value: (me.timezone ?? "UTC").replaceAll("_", " ") },
  };
}

function timeRow(hours: QuietHours, edge: keyof QuietHours, locale: string) {
  // One format for every choice: a phone is slow to make them.
  const clock = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  const halfHours = Array.from({ length: 48 }, (_, index) => index * 30);
  const minutes = new Set([...halfHours, hours[edge]]);
  return {
    edge,
    label: edge === "start" ? t`Starts` : t`Ends at`,
    value: String(hours[edge]),
    choices: [...minutes]
      .sort((a, b) => a - b)
      .map((minute) => {
        const time = clock.format(new Date(2000, 0, 1, 0, minute));
        const tomorrow = edge === "end" && minute < hours.start;
        return { key: String(minute), label: tomorrow ? t`${ph({ time })} the next day` : time };
      }),
    /** The hours with this choice, or null when they would start and end at the same time. */
    pick(key: string): QuietHours | null {
      const next = { ...hours, [edge]: Number(key) };
      return next.start === next.end ? null : next;
    },
  };
}
