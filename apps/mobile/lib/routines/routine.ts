import { ph, t } from "@lingui/core/macro";
import type { Routine, RoutineEventTrigger, UnusedRoutine } from "@rakazo/contracts";
import {
  formatCron,
  formatMinorAmount,
  formatRoutineEnd,
  isOneShotRoutineCrons,
} from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { routineEventFilterText, routineMessageTriggerLabel } from "@rakazo/i18n/routine-event";
import { dateLocaleForUi, getActiveUiLocale } from "../i18n/i18n";

/** Triggers set up on web. Mobile lists them and can remove them; of these it adds only a webhook. */
export type RoutineWebTrigger = "webhookEnabled" | "githubEnabled" | "messageProvider" | "watch";

/** The routine's web-only triggers with their names, in the order the routine lists them. */
export function routineWebTriggers(
  routine: Pick<Routine, RoutineWebTrigger>,
): Array<{ key: RoutineWebTrigger; label: string }> {
  return [
    ...(routine.webhookEnabled ? [{ key: "webhookEnabled" as const, label: t`Webhook` }] : []),
    ...(routine.githubEnabled ? [{ key: "githubEnabled" as const, label: t`Git event` }] : []),
    ...(routine.messageProvider
      ? [
          {
            key: "messageProvider" as const,
            label: routineMessageTriggerLabel(routine.messageProvider),
          },
        ]
      : []),
    ...(routine.watch ? [{ key: "watch" as const, label: watchLabel(routine.watch) }] : []),
  ];
}

function watchLabel({ maxPrice }: NonNullable<Routine["watch"]>): string {
  if (!maxPrice) return t`When something changes`;
  const price = formatMinorAmount(maxPrice.amount, maxPrice.currency, dateLocaleForUi());
  return t`When the price is ${price} or less`;
}

const EVENT_TRIGGER: Partial<Record<RoutineWebTrigger, RoutineEventTrigger>> = {
  webhookEnabled: "webhook",
  githubEnabled: "git",
  messageProvider: "chat",
  watch: "watch",
};

/** The triggers that aren't schedules, by name, each with what narrows its events. */
export function routineTriggerNames(routine: Routine): string[] {
  const locale = getActiveUiLocale();
  const narrowed = (label: string, trigger: RoutineEventTrigger | undefined) => {
    const words = trigger
      ? routineEventFilterText(trigger, routine.eventFilters[trigger], locale)
      : "";
    return words ? t`${label} with ${words}` : label;
  };
  const web = routineWebTriggers(routine);
  const named = (keys: RoutineWebTrigger[]) =>
    web
      .filter((trigger) => keys.includes(trigger.key))
      .map((trigger) => narrowed(trigger.label, EVENT_TRIGGER[trigger.key]));
  return [
    ...named(["webhookEnabled", "githubEnabled", "messageProvider"]),
    ...(routine.emailSenders ? [narrowed(t`When an email arrives`, "email")] : []),
    ...named(["watch"]),
  ];
}

function routineTriggers(routine: Routine): string {
  const labels = cronLabels(getActiveUiLocale());
  const end = routine.endsAt
    ? formatRoutineEnd(routine.endsAt, routine.timezone, dateLocaleForUi())
    : null;
  return [
    ...routine.crons.map((cron) => formatCron(cron, labels)),
    ...routineTriggerNames(routine),
    ...(end ? [t`until ${end}`] : []),
  ].join(", ");
}

/** Triggers with their zone in parentheses, or whichever of the two exists. */
function routineSchedule(routine: Routine, zone: string | undefined): string {
  const triggers = routineTriggers(routine);
  return triggers && zone ? `${triggers} (${zone})` : triggers || zone || "";
}

/** One line per trigger for a routine's detail; schedules name their zone when it isn't the device's. */
export function routineTriggerRows(routine: Routine, deviceTimeZone: string | undefined): string[] {
  const labels = cronLabels(getActiveUiLocale());
  const zone = routine.timezone === deviceTimeZone ? "" : ` (${routine.timezone})`;
  return [
    ...routine.crons.map((cron) => `${formatCron(cron, labels)}${zone}`),
    ...routineTriggerNames(routine),
  ];
}

/**
 * A list row: the schedule, its zone only when it isn't the device's, "Paused" only when paused,
 * and its owner's name only when it is another member's.
 */
export function routineRowDetail(routine: Routine, deviceTimeZone: string | undefined): string {
  return [
    routineSchedule(routine, routine.timezone === deviceTimeZone ? undefined : routine.timezone),
    routine.active ? (routine.scheduleDelayed ? t`Schedule delayed` : "") : t`Paused`,
    routine.runsAs && !routine.runsAs.isViewer ? routine.runsAs.name : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Why the server lists a routine as unused, under when it was to run. */
export function unusedRoutineDetail(
  routine: Routine,
  { reason }: UnusedRoutine,
  deviceTimeZone: string | undefined,
): string {
  const reasons: Record<UnusedRoutine["reason"], string> = {
    missed: t`Its time passed while routines were paused`,
    past: t`Its time has passed`,
    ended: t`Its end date has passed`,
    failing: t`Stopped after repeated failures`,
    off: t`Off for more than 30 days`,
  };
  const at = isOneShotRoutineCrons(routine.crons) ? (routine.onceAt ?? routine.lastRunAt) : null;
  const when = at
    ? new Date(at).toLocaleString(dateLocaleForUi(), { dateStyle: "medium", timeStyle: "short" })
    : routineSchedule(routine, routine.timezone === deviceTimeZone ? undefined : routine.timezone);
  return [when, reasons[reason]].filter(Boolean).join("\n");
}

/** A list row's name for screen readers, with whether its switch is on. */
export function routineRowLabel(routine: Routine): string {
  return routine.active
    ? t`${ph({ name: routine.name })}, On`
    : t`${ph({ name: routine.name })}, Off`;
}

/**
 * When a price watch last checked its page and what it saw there, in no words of the page's own.
 * Null before a first check, as after its price changes.
 */
export function priceCheckText({ watch, watchState }: Routine): string | null {
  if (!watch?.maxPrice || !watchState) return null;
  const checkedAt = new Date(watchState.checkedAt).toLocaleString(dateLocaleForUi(), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return t`Last check ${checkedAt}: ${seenPrice(watchState, watch.maxPrice.currency)}`;
}

function seenPrice(
  { outcome, detail, restock }: NonNullable<Routine["watchState"]>,
  wanted: string,
): string {
  // A failed check keeps what an earlier one saw, so only its reason is about this check.
  const seen = outcome === "failed" ? undefined : restock;
  const price =
    seen?.amount && formatMinorAmount(seen.amount.amount, seen.amount.currency, dateLocaleForUi());
  if (seen?.availability === "unavailable") return t`Out of stock` + (price ? `, ${price}` : "");
  if (price && seen?.amount?.currency === wanted) return price;

  const reason = (outcome === "failed" && detail) || "";
  const page = /^(?:Product page check returned status (\d+)|Could not check the product page)\.$/;
  const closed = page.exec(reason);
  if (closed) return t`Could not open the product page` + (closed[1] ? ` (${closed[1]})` : "");
  const other = seen?.amount?.currency ?? /: it is in ([A-Z]{3}), not /.exec(reason)?.[1];
  if (other) {
    const currency = other.toUpperCase();
    return t`The page only shows a price in ${currency}, so it could not be compared`;
  }
  if (reason && !reason.startsWith("Could not compare the price on this page:")) return reason;
  return t`Could not read a price on the page`;
}

/** The device's IANA time zone, or undefined when the runtime can't tell. */
export function deviceTimeZone(): string | undefined {
  try {
    return globalThis.Intl?.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
