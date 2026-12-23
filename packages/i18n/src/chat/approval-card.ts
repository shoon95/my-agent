import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { MessageBlock } from "@rakazo/contracts";
import type { CardPhrase } from "@rakazo/core";
import {
  localTimezone,
  plainCardTitle,
  sameTimeZone,
  settledApprovalTitle,
  wordCard,
} from "@rakazo/core";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

const DAY = { weekday: "long", year: "numeric", month: "long", day: "numeric" } as const;
const DAY_MS = 86_400_000;

/** Engines differ in what they make of no date at all, and one can write 1970. */
function instantOf(iso: string): number {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) throw new RangeError(`Not a date: ${iso}`);
  return at;
}

/** Whole days, which are the same wherever the device is, and their zone if it is another. */
function allDay(dates: string, zone: string, ...days: string[]): string {
  const format = new Intl.DateTimeFormat(dates, { ...DAY, timeZone: "UTC" });
  const shown = days.map((day) => format.format(instantOf(day))).join(" – ");
  return `${shown} · ${t`All day`}${sameTimeZone(zone, localTimezone()) ? "" : ` (${zone})`}`;
}

/** Times on the device's clock, then on the zone's own if it is another. */
function clock(dates: string, zone: string, ...times: string[]): string {
  const instants = times.map(instantOf);
  if (instants.some((at) => at % 1000)) return "";
  const inZone = (timeZone: string) => {
    const show = (at: number, options: Intl.DateTimeFormatOptions, locale = dates) =>
      new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(at);
    const offset = (at: number) =>
      /GMT.*/.exec(show(at, { timeZoneName: "shortOffset" }, "en"))?.[0];
    // Near a clock change the same time can come twice, so each says which one it is.
    const changes = offset(instants[0]! - DAY_MS) !== offset(instants.at(-1)! + DAY_MS);
    const time: Intl.DateTimeFormatOptions = {
      hour: "numeric",
      minute: "2-digit",
      ...(instants.some((at) => at % 60_000) ? { second: "2-digit" } : {}),
      ...(changes ? { timeZoneName: "shortOffset" } : {}),
    };
    const sameDay = (at: number) => show(at, DAY) === show(instants[0]!, DAY);
    return instants
      .map((at, index) => show(at, index && sameDay(at) ? time : { ...DAY, ...time }))
      .join(" – ");
  };
  const here = localTimezone();
  return sameTimeZone(zone, here) ? inZone(here) : `${inZone(here)} (${zone}: ${inZone(zone)})`;
}

/** `CARD_PHRASES` to the letter, for the catalogs. */
const PHRASES: Record<CardPhrase, (v: [string, string, string], dates: string) => string> = {
  allow: (v) => t`Allow ${v[0]}?`,
  createSpace: (v) => t`Create space “${v[0]}”?`,
  spaceApart: () =>
    t`Bots, groups, chats, files, memory, and integrations in this space stay separate from other spaces.`,
  command: () => t`Command`,
  name: () => t`Name`,
  addEvent: (v) => t`Add calendar event “${v[0]}”?`,
  addReminder: (v) => t`Add reminder “${v[0]}”?`,
  completeReminder: () => t`Complete reminder?`,
  day: (v, dates) => allDay(dates, v[1], v[0]),
  days: (v, dates) => allDay(dates, v[2], v[0], v[1]),
  moment: (v, dates) => clock(dates, v[1], v[0]),
  span: (v, dates) => clock(dates, v[2], v[0], v[1]),
  everyDays: (v) => t`Repeats every ${v[0]} day(s)`,
  everyWeeks: (v) => t`Repeats every ${v[0]} week(s)`,
  repeatCount: (v) => t`${v[0]} occurrences`,
  location: () => t`Location`,
  calendar: () => t`Calendar`,
  list: () => t`List`,
  notes: () => t`Notes`,
  sendEmail: (v) => t`Allow Send email → ${v[0]}?`,
  // Not the end of a range of dates, which is a `To` as well.
  to: () => t({ message: "To", context: "recipient" }),
  text: () => t({ message: "Text", context: "email" }),
  cc: () => t`Cc`,
  bcc: () => t`Bcc`,
  subject: () => t`Subject`,
  body: () => t`Body`,
  fetch: (v) => t`Fetch ${v[0]}?`,
  updateRoutine: (v) => t`Update “${v[0]}”?`,
};

/**
 * The card with its known sentences in the app's language, and the rest as the server wrote it.
 * `dates` is the locale whose dates and clock the device uses.
 */
export function wordAsk(ask: Ask, dates = i18n.locale): Ask {
  if (!ask.words) return ask;
  // The card holds the whole English sentence by now, so every value it takes is there.
  const word = (phrase: CardPhrase, values: string[]) => {
    try {
      return PHRASES[phrase](values as [string, string, string], dates);
    } catch {
      // A date or zone this device cannot read stays as the server wrote it.
      return "";
    }
  };
  return {
    ...ask,
    text: wordCard(ask.text, ask.words.text, word),
    detail: ask.detail && wordCard(ask.detail, ask.words.detail, word),
  };
}

/** What an answered card says beside its answer: the action it named, or what it asked. */
export function settledAskTitle(ask: Ask): string {
  const asked = wordAsk(ask).text;
  if (asked === ask.text || ask.words?.text?.[0]?.say === "allow")
    return settledApprovalTitle(ask.text);
  return plainCardTitle(asked);
}
