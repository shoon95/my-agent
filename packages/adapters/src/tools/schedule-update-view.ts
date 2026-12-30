import type { CardPhrase, WordedText } from "@rakazo/core";
import {
  actionName,
  explanation,
  formatCron,
  joinWords,
  previewLine,
  redactSecrets,
  row,
  say,
} from "@rakazo/core";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { plainLines } from "../approvals/card-rows.js";
import { argumentName } from "../approvals/own-tool-words.js";
import { eventNames, newRoutineWords } from "../approvals/routine-words.js";
import { cronWords, endWords, moment } from "../approvals/schedule-words.js";
import type { routineEventsView } from "../routines/routine-triggers.js";
import { localDateTime } from "../runs/assembly/current-time.prompt.js";
import { cardName } from "./fleet/fleet-fields.js";

/** The stored timing as the bot should report it: in the routine's timezone, with the next run and end. */
export function describeRoutineTiming(row: {
  crons: string[];
  timezone: string;
  nextRunAt: Date | null;
  endsAt?: Date | null;
}) {
  const local = (at: Date) => localDateTime(at, row.timezone) ?? at.toISOString();
  return {
    timezone: row.timezone,
    ...(row.crons.length ? { schedule: row.crons.map((cron) => formatCron(cron)).join("; ") } : {}),
    nextRun: row.nextRunAt ? local(row.nextRunAt) : null,
    ...(row.endsAt ? { endAt: local(row.endsAt) } : {}),
  };
}

/** How a routine reads in a change report: the fields the schedule tools compare. */
export type RoutineView = {
  name: string;
  prompt: string;
  sendToMessagingApp: boolean;
  inChat: boolean;
  active: boolean;
  timezone: string;
  schedule?: string;
  nextRun: string | null;
  endAt?: string;
  everyMinutes?: number;
  on: ReturnType<typeof routineEventsView>;
};

/** Before and after for each field an update changed; a field that kept its value is left out. */
export function routineChanges(before: RoutineView, after: RoutineView) {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of [
    "name",
    "prompt",
    "sendToMessagingApp",
    "inChat",
    "active",
    "timezone",
    "schedule",
    "nextRun",
    "endAt",
    "everyMinutes",
    "on",
  ] as const) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      changes[key] = { before: before[key] ?? null, after: after[key] ?? null };
    }
  }
  return changes;
}

/** What a preview of an update answers, as far as its card needs it. */
type RoutinePlan = {
  name: string;
  active: boolean;
  crons: string[];
  oneShot: boolean;
  timezone: string;
  nextRunAt: string | null;
  endsAt?: Date | null;
  everyMinutes?: number;
  /** What it watches once saved, where the call edits that: also what the call left as it was. */
  watch?: { loud?: boolean };
  changes: ReturnType<typeof routineChanges>;
};

/** Changes whose new value the card's table says, so that its details add only the old one. */
const RETIMED = new Map<string, CardPhrase>([
  ["schedule", "schedule"],
  ["everyMinutes", "checkEvery"],
  ["endAt", "ends"],
  ["nextRun", "nextRun"],
]);
const DETAIL_NAMES = new Map<string, CardPhrase>([
  ["prompt", "instructions"],
  ["inChat", "inChat"],
  ["sendToMessagingApp", "sendsToApp"],
  ["on", "triggers"],
]);

/** Room for old and new instructions together, below what a card's details hold. */
const PROMPTS_LENGTH = 3_000;
const BEFORE_CHANGE = 100;

/** Two instructions from shortly before they part, where both in full would not fit. */
function fromChange(before: string, after: string) {
  if (before.length + after.length <= PROMPTS_LENGTH) return { before, after };
  let same = 0;
  while (same < after.length && before[same] === after[same]) same += 1;
  const from = same - BEFORE_CHANGE;
  const cut = (text: string) => (from > 0 ? `…${text.slice(from)}` : text);
  return { before: cut(before), after: cut(after) };
}

/**
 * An update's card: turning a routine on or off is asked as that, with when it runs and when it
 * ends. What the bot is told to do each time is its note to itself, so it waits in the details, and
 * the card only says that it changes.
 */
export function routineUpdateCard(
  plan: RoutinePlan,
  storedName: string,
  args: Record<string, unknown>,
  secrets: readonly string[],
): FleetCardSummary {
  const { changes, timezone, crons } = plan;
  const clean = (value: unknown) =>
    plainLines(redactSecrets(typeof value === "string" ? value : JSON.stringify(value), secrets));
  const title = previewLine(cardName(redactSecrets(storedName, secrets)));
  const turned = changes.active && (changes.active.after ? "resumeRoutine" : "pauseRoutine");
  const fact = (name: CardPhrase, words: string | WordedText) => explanation(row(say(name), words));
  const at = plan.nextRunAt && moment(new Date(plan.nextRunAt), timezone);
  // What a call sets that no change names: a delay, a first run, and what a watch looks at.
  const { delayMinutes, delaySeconds, startAt } = args;
  const watch = args.watch == null ? undefined : (plan.watch ?? args.watch);
  const set = Object.entries({ delayMinutes, delaySeconds, startAt, watch }).filter(
    ([, value]) => value != null && value !== "",
  );
  const given = newRoutineWords(Object.fromEntries(set), timezone, [...secrets]);
  const watches = watch && !("watch" in given.rest);
  // A delay counts from when the approved call runs, so its time is not known yet.
  const delayed = set.some(([name]) => name.startsWith("delay"));
  const when = plan.everyMinutes
    ? watches
      ? []
      : [fact("checkEvery", say("minutes", String(plan.everyMinutes)))]
    : plan.oneShot
      ? at && !delayed
        ? [fact("runAt", at)]
        : []
      : crons.map((cron) => fact("schedule", cronWords(cron, timezone)));
  // The card has room for some thousand characters, so the prompt, the longest, comes last.
  const { prompt, nextRun, ...rest } = changes;
  // The next run moves with most changes. Only a call that sets the first run says where it was.
  const moved = nextRun && startAt;
  const short = { ...rest, ...(moved ? { nextRun } : {}) };
  const rowsOf = (some: typeof changes) =>
    Object.entries(some).flatMap(([field, { before, after }]) => {
      const retimed = RETIMED.get(field);
      const phrase = retimed ?? DETAIL_NAMES.get(field);
      if (!phrase) return [];
      const name = say(phrase);
      const shown = (value: unknown) =>
        typeof value === "boolean"
          ? say(value ? "on" : "off")
          : value == null
            ? say("none")
            : field === "everyMinutes"
              ? say("minutes", String(value))
              : clean(value);
      const old = row(joinWords([say("current"), " · ", name]), shown(before));
      if (retimed) return before == null ? [] : [old];
      return [row(name, shown(after)), old];
    });
  // A new watch is quiet unless it says so. For a saved one, going quiet is a change.
  const quiet = plan.watch?.loud === false ? { loud: false } : {};
  // What narrowed the events and is gone once saved.
  const asked = typeof args.watch === "string" ? args.watch : JSON.stringify(args.watch ?? {});
  const cleared = ["contains", "where"].filter(
    (key) => plan.watch && asked.includes(`"${key}"`) && !(key in plan.watch),
  );
  const named = (key: string) => argumentName("schedule_create", key, actionName(key).text);
  const others = [
    ...Object.entries({ ...given.rest, ...quiet }).map(([key, value]) =>
      row(named(key), clean(value)),
    ),
    ...cleared.map((key) => row(named(key), say("none"))),
  ];
  return {
    redacted: true,
    title: say(turned ?? "updateRoutine", title),
    lines: [
      ...(changes.name ? [fact("name", previewLine(clean(changes.name.after)))] : []),
      ...when,
      ...given.top,
      ...(changes.endAt && !plan.endsAt ? [fact("ends", say("none"))] : []),
      ...(plan.endsAt ? [fact("ends", endWords(plan.endsAt, timezone))] : []),
      ...eventNames(args.on).map(({ name, words }) => fact(name, words)),
      ...(prompt ? [explanation(say("changesWork"))] : []),
      ...rowsOf(short),
      ...others,
      ...(prompt ? rowsOf({ prompt: fromChange(clean(prompt.before), clean(prompt.after)) }) : []),
    ],
  };
}
