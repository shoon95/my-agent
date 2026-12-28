import { ph, t } from "@lingui/core/macro";
import type { Routine, RoutineEventTrigger, UnusedRoutine } from "@rakazo/contracts";
import type { CronLabels } from "@rakazo/core";
import { formatCron, formatRoutineEnd, isOneShotRoutineCrons } from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { routineEventFilterText, routineMessageTriggerLabel } from "@rakazo/i18n/routine-event";
import { watchLabel } from "@rakazo/i18n/watch-price";
import { dateLocaleForUi, getActiveUiLocale } from "../i18n/i18n";
import { personalServer } from "../settings/personal-server";
import { scheduleWords } from "./schedule-day";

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
    ...(routine.watch
      ? [{ key: "watch" as const, label: watchLabel(routine.watch.maxPrice, dateLocaleForUi()) }]
      : []),
  ];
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

/** 개인 앱에서는 말로 옮길 수 없는 반복 규칙을 그대로 보여 주지 않는다. */
function cronWords(cron: string, labels: CronLabels): string {
  if (!personalServer()) return formatCron(cron, labels);
  return scheduleWords(cron, labels) ?? t`특별한 규칙으로 반복해요`;
}

function routineTriggers(routine: Routine): string {
  const labels = cronLabels(getActiveUiLocale());
  const end = routine.endsAt
    ? formatRoutineEnd(routine.endsAt, routine.timezone, dateLocaleForUi())
    : null;
  return [
    ...routine.crons.map((cron) => cronWords(cron, labels)),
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
    ...routine.crons.map((cron) => `${cronWords(cron, labels)}${zone}`),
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

/** The device's IANA time zone, or undefined when the runtime can't tell. */
export function deviceTimeZone(): string | undefined {
  try {
    return globalThis.Intl?.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
