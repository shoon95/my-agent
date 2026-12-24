import type { RoutineEventTrigger } from "@rakazo/contracts";
import type { WordedText } from "@rakazo/core";
import {
  ENGLISH_CRON_LABELS,
  formatCron,
  isEndOfZonedDay,
  joinWords,
  messagingProviderName,
  redactSecrets,
  row,
  say,
  wallClock,
} from "@rakazo/core";
import type { FleetCardSummary } from "../../approvals/approval-ask.js";
import { valueRow } from "../../approvals/card-rows.js";
import type { RoutineEvents } from "../../routines/routine-triggers.js";
import type { CardValues } from "./fleet-fields.js";
import { fleetCard, singleLine } from "./fleet-fields.js";

type RoutineAsked = {
  name: string;
  botName: string;
  prompt: string;
  timezone: string;
  /** Absent when only events start it. */
  schedule: { cron: string; nextRunAt: Date; oneShot: boolean } | undefined;
  endsAt: Date | null;
  events: RoutineEvents;
  /** Of the owner's own address. An email trigger can take mail from everyone there. */
  ownerDomain: string;
};

const pad = (part: number) => String(part).padStart(2, "0");

/** An instant on the clock of `zone`, to the minute as routines show their times. */
function moment(at: Date, zone: string): WordedText {
  const minute = Math.floor(at.getTime() / 60_000);
  const clock = wallClock(new Date(minute * 60_000), zone);
  const offset = Date.parse(`${clock}Z`) / 60_000 - minute;
  const [hours, minutes] = [Math.floor(Math.abs(offset) / 60), Math.abs(offset) % 60].map(pad);
  return say("moment", `${clock}${offset < 0 ? "-" : "+"}${hours}:${minutes}`, zone);
}

/** When it runs, always with its zone in the same row, or a phone could fold the zone alone. */
function scheduleRow(cron: string, oneShot: boolean, zone: string): CardValues[number] {
  if (oneShot) return ["schedule", say("oneTime"), ` (${zone})`];
  const given = singleLine(cron);
  // Schedules that no words fit come back as given.
  const words = formatCron(given, { ...ENGLISH_CRON_LABELS, cron: "" });
  if (words === given) return ["schedule", `${given} (${zone})`];
  return ["schedule", say("cron", words, given, zone)];
}

/** The secrets go before the quotes, which would hide one that has a quote in it. */
const quotable = (text: string, secrets: readonly string[]) =>
  redactSecrets(text, secrets).replace(/[\\"]/g, "\\$&");

/** What else starts it, with who and what each trigger takes. Any one of a row's values will do. */
function eventRows(
  events: RoutineEvents,
  ownerDomain: string,
  secrets: readonly string[],
): CardValues {
  const { messageProvider: app, emailSenders, eventFilters } = events;
  const triggers: [RoutineEventTrigger, WordedText][] = [];
  if (events.webhookEnabled) triggers.push(["webhook", say("webhook")]);
  if (events.githubEnabled) triggers.push(["git", say("gitEvent")]);
  if (app) triggers.push(["chat", say("chatMessage", messagingProviderName(app))]);
  if (emailSenders) triggers.push(["email", say("emailTrigger")]);
  if (!triggers.length) return [];

  const anyOf = (values: string[]) =>
    values.map((value) => `"${quotable(value, secrets)}"`).join(" / ");
  const names = triggers.map(([, name]) => name);
  const rows: CardValues = [["triggers", joinWords(names, ", ")]];
  for (const [trigger, name] of triggers) {
    // Each row names its trigger, so none reads as a condition of another.
    const of = [name, " · "];
    const contains = say("onlyContains");
    if (trigger === "email") {
      const who = emailSenders === "owner" ? say("onlyMe") : say("anyoneAt", ownerDomain);
      rows.push([[...of, say("whoStarts")], who]);
    }
    const filter = eventFilters[trigger];
    if (filter?.contains) rows.push([[...of, contains], anyOf(filter.contains)]);
    for (const [field, values] of Object.entries(filter?.where ?? {})) {
      if (trigger === "webhook") {
        // Its fields have names the asking bot wrote, so they stand with the values. No word on how
        // they compare: a text has to contain one, but a number or yes/no has to equal one.
        rows.push([[name], `${quotable(field, secrets)}: ${anyOf(values)}`]);
        continue;
      }
      const from = trigger === "git" ? "user" : "sender";
      const label = say("eventField", field === "from" ? from : field);
      const isText = trigger === "email" && field === "subject";
      rows.push([[...of, label, ...(isText ? [" · ", contains] : [])], anyOf(values)]);
    }
  }
  return rows;
}

/** The card for a routine that another bot will run. Apps write out its times and schedule. */
export function routineCard(
  { name, botName, prompt, timezone, schedule, endsAt, events, ownerDomain }: RoutineAsked,
  secrets: readonly string[],
): { summary: FleetCardSummary; length: number } {
  const rows: CardValues = [];
  if (schedule) {
    rows.push(scheduleRow(schedule.cron, schedule.oneShot, timezone));
    rows.push(["nextRun", moment(schedule.nextRunAt, timezone)]);
  }
  if (endsAt) {
    const lastDay = wallClock(endsAt, timezone).slice(0, 10);
    const day = isEndOfZonedDay(endsAt, timezone) && say("oneDay", lastDay, timezone);
    rows.push(["ends", day || moment(endsAt, timezone)]);
  }
  rows.push(...eventRows(events, ownerDomain, secrets));
  const names: Parameters<typeof fleetCard>[1] = [
    ["name", name],
    ["bot", botName],
  ];
  const { summary, length } = fleetCard("scheduleFor", names, rows, secrets);
  // Last, with its own lines: where a card has no room for all, the rows above stay in sight.
  const { text } = valueRow("", redactSecrets(prompt, secrets));
  const lines = [...summary.lines, row(say("instructions"), text)];
  return { summary: { ...summary, lines }, length: length + prompt.length };
}
