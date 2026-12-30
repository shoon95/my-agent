import { RoutineWatchSchema, TimeZoneSchema } from "@rakazo/contracts";
import type { CardPhrase, WordedText } from "@rakazo/core";
import {
  cronFromPreset,
  explanation,
  joinWords,
  messagingProviderName,
  previewLine,
  redactSecrets,
  row,
  say,
  zonedDateTime,
} from "@rakazo/core";
import { cronWords, moment, SECOND } from "./schedule-words.js";
import { urlHost } from "./url-host.js";

type Args = Record<string, unknown>;
type Unit = "minutes" | "hours" | "days";

const isCronIntervalUnit = (unit: unknown): unit is Unit =>
  unit === "minutes" || unit === "hours" || unit === "days";
type Said = { name: CardPhrase; words: string | WordedText };

/** What a watch can hold, apart from its kind and how often it checks. */
const WATCH_VALUES: ReadonlySet<string> = new Set([
  ...["command", "paths", "tool", "args", "url", "mcpEvent", "track", "variant", "maxPrice"],
  ...["loud", "contains", "where"],
]);

const without = (args: Args, keys: string[]): Args =>
  Object.fromEntries(Object.entries(args).filter(([key]) => !keys.includes(key)));

/** An object an argument holds, also as the JSON text that some models send. */
export function objectOf(value: unknown): Args | undefined {
  let given = value;
  if (typeof given === "string") {
    try {
      given = JSON.parse(given);
    } catch {
      return undefined;
    }
  }
  return given && typeof given === "object" && !Array.isArray(given) ? (given as Args) : undefined;
}

/** When a new routine runs, where words fit it. `keys` are the arguments that say it. */
function runTime(
  { cron, every, unit, runAt, delayMinutes, delaySeconds }: Args,
  zone: string | undefined,
): (Said & { keys: string[] }) | undefined {
  if (typeof cron === "string" && cron.trim() && zone)
    // A cron that no words fit stands as given, with its zone.
    return {
      name: "schedule",
      words: cronWords(previewLine(cron.trim()), zone),
      keys: ["cron", "timezone"],
    };
  if (typeof every === "number" && isCronIntervalUnit(unit) && zone) {
    // As the schedule it is saved with, whose zone an app shows wherever it is not the device's.
    const words = cronWords(cronFromPreset({ freq: "Interval", n: every, unit }), zone);
    return { name: "schedule", words, keys: ["every", "unit", "timezone"] };
  }
  const at = typeof runAt === "string" && zone && zonedDateTime(runAt.trim(), zone);
  if (at) return { name: "runAt", words: moment(at, zone, SECOND), keys: ["runAt", "timezone"] };
  const minutes = typeof delayMinutes === "number" && say("minutes", `${delayMinutes}`);
  const later = minutes || (typeof delaySeconds === "number" && say("seconds", `${delaySeconds}`));
  const keys = [minutes ? "delayMinutes" : "delaySeconds"];
  return later ? { name: "runAt", words: joinWords(["+", later]), keys } : undefined;
}

/** A day or time that a routine starts or ends at. */
function boundary(value: unknown, zone: string | undefined): WordedText | undefined {
  if (typeof value !== "string" || !zone) return undefined;
  const text = value.trim();
  const at = zonedDateTime(text, zone);
  if (!at) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? say("oneDay", text, zone) : moment(at, zone, SECOND);
}

/** What a watch looks at and how often, and its other values, each a row of its own. */
function watchWords(given: unknown, secrets: string[]): { said: Said[]; rest: Args } | undefined {
  const raw = objectOf(given);
  // The price is text here, which the saved form does not take.
  const { data: watch } = RoutineWatchSchema.safeParse({ ...raw, maxPrice: undefined });
  if (!raw || !watch) return undefined;
  const named = (text: string) => previewLine(redactSecrets(text, secrets));
  const { kind } = watch;
  const target =
    kind === "command"
      ? say("ownCheck")
      : kind === "files"
        ? named(watch.paths!.join(", "))
        : kind === "tool"
          ? named(watch.tool!)
          : kind === "mcp"
            ? named(watch.mcpEvent!.name)
            : (urlHost(watch.url, secrets) ?? "");
  return {
    said: [
      { name: "watches", words: target },
      { name: "checkEvery", words: say("minutes", `${watch.everyMinutes}`) },
    ],
    rest: without(raw, ["kind", "everyMinutes", ...(raw.loud ? [] : ["loud"])]),
  };
}

/** The events that start a routine, by name. What narrows them stays among the values. */
export function eventNames(given: unknown): Said[] {
  const on = objectOf(given);
  if (!on) return [];
  const app = typeof on.chat === "string" ? on.chat : (objectOf(on.chat)?.app ?? "");
  const names = [
    ...(on.webhook ? [say("webhook")] : []),
    ...(on.git ? [say("gitEvent")] : []),
    ...(on.chat ? [say("chatMessage", previewLine(messagingProviderName(String(app))))] : []),
    ...(on.email ? [say("emailTrigger")] : []),
  ];
  return names.length ? [{ name: "triggers", words: joinWords(names, ", ") }] : [];
}

/**
 * A watch's other values, each a row of its own. One that a watch does not have, or that is named
 * like an argument, stays inside the watch, so it cannot pass for what the routine is saved with.
 */
function besides(args: Args, watch: Args = {}): Args {
  const inside = Object.keys(watch).filter((key) => key in args || !WATCH_VALUES.has(key));
  if (!inside.length) return watch;
  const kept = Object.fromEntries(inside.map((key) => [key, watch[key]]));
  return { ...without(watch, inside), watch: kept };
}

/**
 * What a new routine does, in lines that stand above the card's values: when it runs or what it
 * watches, and when it ends. The arguments they say in full are not in `rest`.
 */
export function newRoutineWords(
  args: Args,
  accountZone: string | undefined,
  secrets: string[],
): { top: WordedText[]; rest: Args } {
  const zone = TimeZoneSchema.safeParse(args.timezone || accountZone).data;
  const time = runTime(args, zone);
  const watch = watchWords(args.watch, secrets);
  const starts = boundary(args.startAt, zone);
  const ends = boundary(args.endAt, zone);
  const said: Said[] = [
    ...(time ? [time] : []),
    ...(watch?.said ?? []),
    ...eventNames(args.on),
    ...(starts ? [{ name: "starts" as const, words: starts }] : []),
    ...(ends ? [{ name: "ends" as const, words: ends }] : []),
  ];
  const keys = [
    ...(time?.keys ?? []),
    ...(watch ? ["watch"] : []),
    ...(starts ? ["startAt", "timezone"] : []),
    ...(ends ? ["endAt", "timezone"] : []),
    // Most routines run apart from the chat, so only one that runs in it says where.
    ...(args.inChat === false ? ["inChat"] : []),
  ];
  return {
    top: said.map(({ name, words }) => explanation(row(say(name), words))),
    rest: { ...without(args, keys), ...besides(args, watch?.rest) },
  };
}
