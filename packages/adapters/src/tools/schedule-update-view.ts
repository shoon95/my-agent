import type { CardPhrase, WordedText } from "@rakazo/core";
import {
  actionName,
  diffLines,
  explanation,
  formatCron,
  joinWords,
  previewLine,
  redactSecrets,
  row,
  say,
  sliceWellFormed,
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
  /** What it watches and what narrows that, where an update edits it. */
  watch?: Record<string, unknown>;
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
    "watch",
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
  watch?: object;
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

/** Room for old and new instructions, which together stay below what a card's details hold. */
const PROMPTS_LENGTH = 3_600;
const NEW_PROMPT_LENGTH = 3_000;

/** The sentences of instructions, and the words of one that runs on without an end. */
const pieces = (text: string) =>
  text
    .split(/(?<=[.!?。]\s|\n)/)
    .flatMap((part) => (part.length > 300 ? (part.match(/\S{1,40}\s*|\s+/g) ?? []) : [part]));

/** Two instructions, or where both would not fit, only what changed between them, in order. */
function changedText(before: string, after: string) {
  if (before.length + after.length <= PROMPTS_LENGTH) return { before, after };
  const lines = diffLines(pieces(before), pieces(after));
  // The start of what stands next to a change stays, as it tells where a sentence moved or went.
  const near = (at: number) =>
    [lines[at - 1], lines[at + 1]].some((line) => line && line.sign !== " ");
  const nextTo = (text: string) => (text.length > 60 ? `${sliceWellFormed(text, 50)}\0` : text);
  const only = (sign: "-" | "+", around: boolean) => {
    const kept = lines.map((line, at) => {
      if (line.sign === " ") return around && near(at) ? nextTo(line.text) : "\0";
      return line.sign === sign ? line.text : "";
    });
    return kept.join("").replace(/\0+/g, "… ").trim();
  };
  const both = (around: boolean) => ({ before: only("-", around), after: only("+", around) });
  const full = both(true);
  if (full.before.length + full.after.length <= PROMPTS_LENGTH) return full;
  // The changes themselves come before what stands next to them.
  const bare = both(false);
  const cut = (text: string, room: number) =>
    text.length > room ? `${sliceWellFormed(text, room)}…` : text;
  const next = cut(
    bare.after,
    Math.max(NEW_PROMPT_LENGTH, PROMPTS_LENGTH - bare.before.length - 1),
  );
  return { before: cut(bare.before, PROMPTS_LENGTH - next.length), after: next };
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
  const named = (key: string) => argumentName("schedule_create", key, actionName(key).text);
  // What a new watch leaves unsaid is a change for a saved one: going quiet, or a condition less.
  const [was, now] = [changes.watch?.before, changes.watch?.after].map(
    (value) => (value ?? {}) as Record<string, unknown>,
  ) as [Record<string, unknown>, Record<string, unknown>];
  const others = [
    ...Object.entries(given.rest)
      .filter(([key]) => key !== "loud")
      .map(([key, value]) => row(named(key), clean(value))),
    ...(Boolean(was.loud) === Boolean(now.loud)
      ? []
      : [row(named("loud"), say(now.loud ? "on" : "off"))]),
    ...["contains", "where"]
      .filter((key) => key in was && !(key in now))
      .map((key) => row(named(key), say("none"))),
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
      ...(prompt ? rowsOf({ prompt: changedText(clean(prompt.before), clean(prompt.after)) }) : []),
    ],
  };
}
