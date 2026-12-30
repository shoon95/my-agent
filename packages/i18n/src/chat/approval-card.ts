import { i18n } from "@lingui/core";
import { ph, plural, t } from "@lingui/core/macro";
import type { Bot, MessageBlock, ReplyPreview } from "@rakazo/contracts";
import { ThinkingLevelSchema } from "@rakazo/contracts";
import type { CardPhrase, CardRow } from "@rakazo/core";
import {
  askMarks,
  cardRows,
  formatCron,
  localTimezone,
  plainCardTitle,
  sameTimeZone,
  settledApprovalTitle,
  wordCard,
} from "@rakazo/core";
import { cronLabels } from "../cron.js";
import { toolDisplayName } from "../korean-catalog.js";
import { routineMessageTriggerLabel } from "../routine-event.js";
import { routineEventFieldMessage } from "../routine-event-messages.js";
import { thinkingLevelLabel } from "../thinking-level.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

const DAY = { weekday: "long", year: "numeric", month: "long", day: "numeric" } as const;
const TIME = { hour: "numeric", minute: "2-digit" } as const;
const DAY_MS = 86_400_000;

/** Engines differ in what they make of no date at all, and one can write 1970. */
function instantOf(iso: string): number {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) throw new RangeError(`Not a date: ${iso}`);
  return at;
}

/** Whole days, which are the same wherever the device is. */
function dayRange(dates: string, ...days: string[]): string {
  const format = new Intl.DateTimeFormat(dates, { ...DAY, timeZone: "UTC" });
  return days.map((day) => format.format(instantOf(day))).join(" – ");
}

/** The zone after a date, if it is not the device's. */
const away = (zone: string) => (sameTimeZone(zone, localTimezone()) ? "" : ` (${zone})`);

const allDay = (dates: string, zone: string, ...days: string[]) =>
  `${dayRange(dates, ...days)} · ${t`All day`}${away(zone)}`;

/** Days such as `Mon 2026-12-28`, without the name that the format gives them. */
const datesOf = (dates: string, zone: string, ...days: string[]) =>
  dayRange(dates, ...days.map((day) => day.replace(/^[A-Z][a-z]{2} /, ""))) + away(zone);

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The same wherever the device is. */
const written = (dates: string, at: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(dates, { ...options, timeZone: "UTC" }).format(instantOf(at));

/** `Every day`, or names such as `Mon, Wed`. */
function weekdays(dates: string, days: string): string {
  if (days === "Every day") return t`Every day`;
  // A day that is not in the week makes no date. The first of January 2024 was a Monday.
  const weekday = (day: string) =>
    written(dates, `2024-01-0${WEEK.indexOf(day) + 1}`, { weekday: "short" });
  return days.split(", ").map(weekday).join(", ");
}

/** A time such as `18:30`. The midnight that ends a day reads like the one that starts it. */
const wallTime = (dates: string, at: string) =>
  written(dates, `2024-01-01T${at === "24:00" ? "00:00" : at}Z`, TIME);

/** Days of the week and the hours of each, on the clock of the zone that the card names. */
function weekHours(dates: string, days: string, from: string, to: string): string {
  const shown = weekdays(dates, days);
  if (from === "00:00" && to === "24:00") return `${shown} · ${t`All day`}`;
  return `${shown} ${wallTime(dates, from)} – ${wallTime(dates, to)}`;
}

const COUNTED: Record<string, (v: string[]) => string> = {
  hour: (v) => plural(Number(v[0]), { one: "# hour", other: "# hours" }),
  minute: (v) => plural(Number(v[0]), { one: "# minute", other: "# minutes" }),
  second: (v) => plural(Number(v[0]), { one: "# second", other: "# seconds" }),
};

/** Each part of a length such as `1 hour 30 minutes`, as the language counts it. */
const lengthOf = (text: string) =>
  text.replace(/(\d+) (hour|minute|second)s?/g, (_, count, unit) => COUNTED[unit]!([count]));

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
      ...TIME,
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

/** A schedule in the words of the routine list, on the clock of `zone`. */
function repeating(dates: string, cron: string, zone: string): string {
  // Without a word for them, schedules that no words fit come back as given.
  const words = formatCron(cron, { ...cronLabels(i18n.locale, dates), cron: "" });
  return words === cron ? "" : words + away(zone);
}

/** A rule that a card would save, by its English. Another one stays as the server wrote it. */
function ruleWord(rule: string): string {
  if (rule === "Always allow") return t`Always allow`;
  if (rule === "Always ask") return t`Always ask`;
  if (rule === "Block") return t`Block`;
  throw new RangeError(`Not a rule: ${rule}`);
}

/** An answer to a connection request, by its English. */
function answerWord(answer: string): string {
  if (answer === "Approve") return t`Approve`;
  if (answer === "Decline") return t`Decline`;
  throw new RangeError(`Not an answer: ${answer}`);
}

/** What a built-in tool does, by the name that its card has for it. */
const OWN_ACTIONS = new Map<string, () => string>([
  ["Attach file", () => t`Attach file`],
  ["Save memory", () => `${t`Memory`}: ${t`Save`}`],
  ["Schedule create", () => t`Create routine`],
  ["Ticket create", () => t`New task`],
  ["Message bot", () => t`Message`],
  ["Cloud agent launch", () => `${t`Cloud agent`}: ${t`Start`}`],
  ["Cloud agent reply", () => `${t`Cloud agent`}: ${t`Reply`}`],
  ["Skill create", () => t`New skill`],
  ["Cloud agent cancel", () => `${t`Cloud agent`}: ${t`Stop`}`],
]);

/** The action, then what it goes to. An arrow would point back where text runs right to left. */
function ownAction(asked: string): string {
  const [name = "", ...target] = asked.split(" → ");
  const action = OWN_ACTIONS.get(name);
  if (!action) throw new RangeError(`Not a tool: ${name}`);
  return target.length ? `${action()}: ${target.join(" → ")}` : action();
}

/** A built-in tool by the name that settings have for it, then what it goes to. */
function toolAction(asked: string): string {
  const [name = "", ...target] = asked.split(" → ");
  const action = toolDisplayName(name.replaceAll(" ", "_"), name);
  return target.length ? `${action}: ${target.join(" → ")}` : action;
}

/** How often a routine runs, in the words of the routine list. */
function interval(every: string, unit: string): string {
  if (unit !== "minutes" && unit !== "hours" && unit !== "days") return "";
  const { lead, detail } = cronLabels(i18n.locale).interval(Number(every), unit);
  return [lead, detail].filter(Boolean).join(" ");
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
  oneDay: (v, dates) => datesOf(dates, v[1], v[0]),
  someDays: (v, dates) => datesOf(dates, v[2], v[0], v[1]),
  weekHours: (v, dates) => weekHours(dates, ...v),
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
  resumeRoutine: (v) => t`Turn “${v[0]}” back on?`,
  pauseRoutine: (v) => t`Pause “${v[0]}”?`,
  whyUnexplained: () =>
    t`Nothing here could put this change in plain words. If you're not sure, deny it.`,
  changesWork: () => t`Changes what the bot does each time.`,
  newAddresses: () => t`New addresses in it`,
  sendsToApp: () => t`Send replies to linked messaging app`,
  payOn: (v) => t`Pay on ${v[0]}?`,
  payHere: () => t`Complete a payment on this page?`,
  sendOn: (v) => t`Send this on ${v[0]}?`,
  sendHere: () => t`Send this from the page?`,
  sendUnchecked: () => t`Read from the page. The bot has not checked it.`,
  payWith: (v) => t`Pay with ${v[0]} on ${v[1]}?`,
  signIn: (v) => t`Sign in to ${v[0]} with ${v[1]}?`,
  typesCode: () => t`This types the login's authenticator code.`,
  newKey: (v) => t`Create a key on ${v[0]} and save it as ${v[1]}?`,
  registerApp: (v) => t`Register this app with ${v[0]} for you?`,
  registeredFor: (v) => t`Lets you connect by signing in: ${v[0]}`,
  agreeTo: (v) => t`You agree to: ${v[0]}`,
  replacesRegistration: () =>
    t`This replaces the registration saved before. Apps already connected keep working.`,
  keyPermissions: (v) => t`Permissions: ${v[0]}`,
  keySelected: (v) => t`Selected on the page: ${v[0]}`,
  keyButton: (v) => t`Button to press: ${v[0]}`,
  keySentTo: (v) => t`Used only at ${v[0]}`,
  keyForCommands: () => t`Used by commands this bot runs`,
  connectMail: (v) => t`Connect ${v[0]}?`,
  mailReads: () => t`Reads received and sent mail. Never sends, changes or deletes it.`,
  mailPassword: (v) =>
    t`Creates an app password on ${v[0]} for this connection. Nobody sees it, and the server keeps it encrypted.`,
  mailChecks: () => t`Checks new mail four times a day and tells you what matters.`,
  mailTurnsOnChecks: () => t`Turns your assistant's own suggestions back on. They are off now.`,
  codeFor: (v) => t`Code for ${v[0]}`,
  runOnComputer: () => t`Run on your computer?`,
  useApp: (v) => t`Use ${v[0]} on your computer?`,
  runShell: () => t`Allow Shell?`,
  connectKeys: () => t`Connect this bot to the service that keeps your API keys?`,
  call: (v) => t`Call ${v[0]} at ${v[1]}?`,
  goal: () => t`Goal`,
  language: () => t`Language`,
  mayShare: (v) => t`May share ${v[0]}`,
  saysAi: () => t`Says it is an AI assistant calling for you. The call is transcribed.`,
  hangsUp: (v) => t`Hangs up after ${v[0]} minutes at most.`,
  newNumber: () => t`Sets up a phone number for your calls.`,
  callsKorea: () => t`Calls South Korea. International rates may apply.`,
  nationwide: () => t`A nationwide number like this one may not connect from abroad.`,
  shareScreen: () => t`Allow sharing a screenshot of the bot's full display in this chat?`,
  archiveBot: (v) => t`Allow Archive bot (${v[0]})?`,
  typeOn: (v) => t`Type this on ${v[0]}?`,
  typeHere: () => t`Type this on the page?`,
  askForTime: (v) => t`Ask ${v[0]} for a shared time?`,
  tellsSchedule: () =>
    t`There is little time to choose from, so they could guess most of your schedule then.`,
  seesFreeTimes: () => t`They may see a few times when your calendar is free.`,
  tellsDecline: () =>
    t`If you declined their request in the last two days, they will be able to tell.`,
  date: () => t`Date`,
  meetingLength: () => t`Meeting length`,
  minutes: (v) => (Number(v[0]) ? COUNTED.minute!(v) : ""),
  shownHours: () => t`Days and hours you show them`,
  setAlarm: (v, dates) => t`Set an alarm for ${wallTime(dates, v[0])} on your phone?`,
  startTimer: (v) => t`Start a timer for ${lengthOf(v[0])} on your phone?`,
  openAlarms: () => t`Open the alarm list on your phone?`,
  openTimers: () => t`Open the timer list on your phone?`,
  phoneDay: (v, dates) => datesOf(dates, localTimezone(), v[0]),
  repeats: () => t`Repeats`,
  weekdays: (v, dates) => weekdays(dates, v[0]),
  label: () => t`Label`,
  clockApp: () =>
    t`The bot can't change or delete alarms and timers. You can do that in the clock app.`,
  changeSettings: (v) => t`Change ${v[0]}’s settings?`,
  seenByBots: () => t`How other bots see it`,
  notifies: () => t`Get notified when this Bot finishes or needs input`,
  checksDaily: () => t`Daily check-ins on unfinished work`,
  avatar: () => t`Avatar`,
  readsAloud: () => t`Read replies aloud`,
  voice: () => t`Voice`,
  accountVoice: () => t`Account default`,
  shortTexts: () => t`Reply in short texts`,
  teamChats: () => t`Reads in team chats`,
  everyMessage: () => t`Every message`,
  mentionsOnly: () => t`Mentions only`,
  memory: () => t`Memory`,
  sharedMemory: () => t`Shared`,
  ownMemory: () => t`Isolated`,
  disablesTools: () => t`Disable a tool`,
  computer: () => t`Computer`,
  ownComputer: () => t`Own computer`,
  teamComputer: () => t`Team Computer`,
  teamChatRules: () => t`Team chat rules`,
  on: () => t`On`,
  off: () => t`Off`,
  changeModel: (v) => t`Change the model of ${v[0]}?`,
  model: () => t`Model`,
  defaultModel: () => t`Default model`,
  thinking: () => t`Thinking`,
  thinkingLevel: (v) => {
    const { data } = ThinkingLevelSchema.safeParse(v[0]);
    return data ? thinkingLevelLabel(data) : "";
  },
  default: () => t`Default`,
  createGroup: (v) => t`Create group “${v[0]}”?`,
  updateGroup: (v) => t`Update group “${v[0]}”?`,
  members: () => t`Members`,
  bot: () => t`Bot`,
  group: () => t`Group`,
  addsBots: () => t`Add to group`,
  removesBots: () => t`Remove from group`,
  createRoutine: (v) => t`Create routine “${v[0]}”?`,
  watches: () => t`What to watch`,
  checkEvery: () => t`Check every`,
  ownCheck: () => t`A check the bot made`,
  scheduleFor: (v) => t`Schedule “${v[0]}” for ${v[1]}?`,
  schedule: () => t`Schedule`,
  oneTime: () => cronLabels(i18n.locale).oneTime,
  cron: (v, dates) => repeating(dates, v[1], v[2]),
  nextRun: () => t`Next run`,
  ends: () => t`Ends`,
  triggers: () => t`Triggers`,
  webhook: () => t`Webhook`,
  gitEvent: () => t`Git event`,
  chatMessage: (v) => routineMessageTriggerLabel(v[0]),
  emailTrigger: () => t({ message: "Email", context: "routine trigger" }),
  whoStarts: () => t`Who can start it`,
  onlyMe: () => t`Only me`,
  anyoneAt: (v) => t`Anyone at @${ph({ domain: v[0] })}`,
  onlyContains: () => t`Only when it contains`,
  eventField: (v) => {
    const message = routineEventFieldMessage(v[0]);
    return message ? i18n._(message) : "";
  },
  instructions: () => t`Instructions`,
  generateImage: () => t`Allow Generate image?`,
  generateVideo: () => t`Allow Generate video?`,
  checkVideo: () => t`Check on the video?`,
  seconds: (v) => (v[0] && !Number.isNaN(Number(v[0])) ? COUNTED.second!(v) : ""),
  createNote: (v) => t`Allow Create note → ${v[0]}?`,
  sendMacMessage: () => t`Allow Send mac message?`,
  forgetMemory: () => t`Allow Forget memory?`,
  title: () => t`Title`,
  description: () => t`Description`,
  reason: () => t`Reason`,
  image: () => t`Image`,
  attachment: () => t`Attachment`,
  reply: () => t`Reply`,
  yes: () => t`Yes`,
  no: () => t`No`,
  paidRequest: (v) => t`Request ${v[0]}?`,
  headers: () => t`Headers`,
  draftMail: (v) => t`Allow Draft mac mail → ${v[0]}?`,
  claimEmail: () => t`Allow Claim email address?`,
  sendFeedback: () => t`Send feedback`,
  bug: () => t`Bug`,
  feedback: () => t`Feedback`,
  deleteEmail: () => t`Allow Delete email?`,
  delete: (v) => t`Delete "${v[0]}"?`,
  forGood: () => t`This can't be undone.`,
  kind: () => t`Kind`,
  memoryDocument: () => t`Shared memory`,
  secret: () => t`Secret`,
  skill: () => t`Skill`,
  mcpServer: () => t`MCP server`,
  updatePage: (v) => t`Update shared page “${v[0]}”?`,
  whoOpens: () => t`Who can open this page`,
  anyoneWithLink: () => t`Anyone with the link`,
  somePeople: () => t`Specific people`,
  pinPage: () => t`Pin to sidebar`,
  unpinPage: () => t`Unpin from sidebar`,
  click: () => t`Click`,
  typeText: () => t`Type text`,
  change: () => t`Change`,
  pressKey: () => t`Press key`,
  scroll: () => t`Scroll`,
  menuBar: () => t`Menu bar`,
  wait: () => t`Wait`,
  setRule: (v) => t`Set “${v[0]}” to “${ruleWord(v[1])}”?`,
  removeRule: (v) => t`Remove your rule for “${v[0]}”?`,
  accountRule: () =>
    t`Applies to your bots in every Space that follows your account approvals, until you change it in Settings → Approvals.`,
  spaceRule: () =>
    t`Applies to your bots in this Space, until you change it in Settings → Approvals.`,
  siteRule: () =>
    t`The rule covers fetching, paid requests and new routines that watch this site. Browser pages are not affected.`,
  siteAllowed: () =>
    t`The rule covers fetching, paid requests and the review of browser pages. Routines that watch this site still ask.`,
  current: () => t`Current`,
  alwaysAllow: () => t`Always allow`,
  alwaysAsk: () => t`Always ask`,
  block: () => t`Block`,
  blocked: () => t`Blocked`,
  none: () => t`None`,
  allowOwn: (v) => t`Allow ${ownAction(v[0])}?`,
  allowTool: (v) => t`Allow ${toolAction(v[0])}?`,
  openPage: (v) => t`Open ${v[0]}?`,
  usePage: () => t`Let the bot press and type on this web page?`,
  useBotComputer: () => t`Let the bot press and type on its own computer?`,
  openBotApp: () => t`Let the bot open an app on its own computer?`,
  whySettings: () => t`Your settings have the bot ask before it does this.`,
  whyAlways: () => t`The bot always asks before it does this.`,
  whyUnsure: () => t`The safety check wasn't sure about this, so the bot asks you first.`,
  whyUnchecked: () => t`The safety check couldn't finish, so the bot asks you first.`,
  whyTooLong: () => t`This is too long for the safety check, so the bot asks you first.`,
  whyNoChecker: () =>
    t`The safety check couldn't run, so the bot asks you first. You can choose its approval model in Settings → Models.`,
  answerConnection: (v) => t`${answerWord(v[0])} connection with “${v[1]}”?`,
  childInstructions: (v) => t`Replace the instructions of ${v[0]}?`,
  updateInstructions: () => t`Update instructions?`,
  secretRequest: (v) => t`Send a request to ${v[0]} with your secret “${v[1]}”?`,
  paidService: (v) => t`Use the paid service “${v[0]}” for up to ${v[1]}?`,
  category: () => t`Category`,
  file: () => t`File`,
  input: () => t`Input`,
  message: () => t`Message`,
  pullRequest: () => t`Pull request`,
  routine: () => t`Routine`,
  timeZone: () => t`Time zone`,
  runAt: () => t`Run at`,
  interval: (v) => interval(v[0], v[1]),
  inChat: () => t`In this chat`,
  starts: () => t`Starts`,
  owner: () => t`Owner`,
  priority: () => t`Priority`,
  low: () => t`Low`,
  normal: () => t`Normal`,
  high: () => t`High`,
  urgent: () => t`Urgent`,
  amount: () => t`Amount`,
};

/** The phrases with dates as the device writes them. The card holds every value a phrase takes. */
const words = (dates: string) => (phrase: CardPhrase, values: string[]) => {
  try {
    return PHRASES[phrase](values as [string, string, string], dates);
  } catch {
    // A date or zone this device cannot read stays as the server wrote it.
    return "";
  }
};

/**
 * The card with its known sentences in the app's language, and the rest as the server wrote it.
 * `dates` is the locale whose dates and clock the device uses.
 */
export function wordAsk(ask: Ask, dates = i18n.locale): Ask {
  const asked = askMarks(ask);
  if (!asked && !ask.words) return ask;
  return {
    ...ask,
    text: wordCard(ask.text, asked, words(dates)),
    detail: ask.detail && wordCard(ask.detail, ask.words?.detail, words(dates)),
  };
}

export type ChatPreview = Pick<Bot, "preview" | "previewCard">;

/** 카드의 물음을 앱 언어로 한 줄에. 이름은 카드 제목처럼 적힌 그대로다. */
function askedLine(card: NonNullable<ReplyPreview["card"]>, dates: string): string {
  const asked = plainCardTitle(wordCard(card.text, card.words, words(dates)));
  return asked.replace(/\s+/g, " ").trim();
}

/** A chat's last message for a list: the question of a card in the app's language, on one line. */
export function chatPreview(chat: ChatPreview, dates = i18n.locale): string {
  return chat.previewCard ? askedLine(chat.previewCard, dates) : chat.preview;
}

type Reply = { replyQuote?: string | null; replyPreview?: ReplyPreview | null };

/**
 * 카드에 단 답장이 인용하는 물음을 앱 언어로 바꾼다. 손으로 단 답장에는 서버가 물음을 인용으로도 남기므로
 * 함께 바꾼다. 다른 말에 단 답장은 그대로다.
 */
export function wordReply(reply: Reply, dates = i18n.locale): Reply {
  const preview = reply.replyPreview;
  if (!preview?.card) return reply;
  const text = askedLine(preview.card, dates);
  return {
    replyQuote: reply.replyQuote === preview.text ? text : reply.replyQuote,
    replyPreview: { ...preview, text },
  };
}

/** A row, and what to call it where a card does not show it. A `notice` always shows. */
export type AskRow = CardRow & { label?: string; notice?: true };

/** Sentences that say when something happens, which stand above the named values. */
const TIMES = new Set(["moment", "day", "days", "span", "everyDays", "everyWeeks"]);

/** What someone else gets to know, which nobody can take back, and how far a saved rule goes. */
const NOTICES = new Set([
  ...["tellsSchedule", "seesFreeTimes", "tellsDecline"],
  ...["accountRule", "spaceRule", "siteRule", "siteAllowed"],
]);

/** The card's detail, worded, in rows that keep a value from passing for a name. */
export function askRows(ask: Ask, dates = i18n.locale): AskRow[] {
  const rows: AskRow[] = cardRows(ask.detail ?? "", ask.words?.detail, words(dates));
  // A command or web address stands first, without a name. A card has the site of any address that
  // can be reached, and calls an argument `url` the same.
  const address = ask.site ? "URL" : undefined;
  // A card from before rows is one text, which its time alone would not name.
  const timed =
    rows.filter((row) => !row.explains).length > 1 &&
    ask.words?.detail?.some(({ say }) => TIMES.has(say));
  const when = timed ? t`Time` : undefined;
  // Other text up there has no name, and still counts as one.
  const first =
    ask.detailFormat === "code" ? PHRASES.command(["", "", ""], dates) : (address ?? when ?? "");
  const tells = ask.words?.detail?.some(({ say }) => NOTICES.has(say));
  // An explanation stands apart, so what comes after it is still the first value.
  const start = rows.findIndex((row) => !row.explains);
  return rows.map((row, index) => {
    if (row.explains) return row;
    // A warning under the values, which would fold away with nothing to say so.
    const below = row.sentence ? t`Details` : undefined;
    const alone = row.action ? t`Tools` : index > start ? below : first;
    const notice = tells && row.name === undefined && !row.action;
    return { ...row, label: row.name ?? alone, ...(notice ? { notice } : {}) };
  });
}

/**
 * The line right above the answers of a card that does not show all its rows. How many are out of
 * sight comes before their names, so it stays where the line itself is cut.
 */
export function showAllLabel(unseen: AskRow[]): string {
  const labels = new Map<string, number>();
  for (const { label } of unseen)
    if (label !== undefined) labels.set(label, (labels.get(label) ?? 0) + 1);
  const last = unseen.at(-1);
  // The card's own last line counts the values that it had no room for.
  const ending = last?.name || last?.action ? "" : (last?.text ?? "");
  const left = Number(/(?:^|\n)\+(\d+) …$/.exec(ending)?.[1] ?? 0);
  const count = [...labels.values()].reduce((all, times) => all + times, left);
  const all = count > 1 ? `${t`Show all`} (${count})` : t`Show all`;
  const names = [...labels].flatMap(([label, times]) =>
    label ? (times > 1 && times < count ? `${label} (${times})` : label) : [],
  );
  return names.length ? `${all}: ${names.join(", ")}` : all;
}

/** What an answered card says beside its answer: the action it named, or what it asked. */
export function settledAskTitle(ask: Ask, dates = i18n.locale): string {
  const asked = wordAsk(ask, dates).text;
  if (asked === ask.text || ask.words?.text?.[0]?.say === "allow")
    return settledApprovalTitle(ask.text);
  return plainCardTitle(asked);
}

/** What a card shows before its details are opened, as text for a list of cards. */
export function askSummary(ask: Ask, dates = i18n.locale): string {
  if (!ask.detailFolded) return wordAsk(ask, dates).detail ?? "";
  const shown = askRows(ask, dates).filter((row) => row.explains);
  // A value's own lines stay inside it, so that none reads as another value.
  return shown
    .map(({ name, text }) => (name ? `${name}: ${text.replaceAll("\n", "\n  ")}` : text))
    .join("\n");
}

/** A fact that reads as text, such as a message, which stands under its name and not beside it. */
export const isLongFact = (text: string) =>
  // Korean, Chinese and Japanese characters take the room of two.
  text.includes("\n") || text.length + (text.match(/[\u1100-\uffdc]/g)?.length ?? 0) > 38;

/**
 * How a card's detail is laid out: why it asks always shows. Folded, no other row shows until the
 * card's button opens all `rows`; otherwise the button stands for those past the ones that fit.
 */
export function detailLayout<Row extends CardRow>(all: Row[], folded = false) {
  const rows = all.filter((row) => !row.explains);
  return {
    explains: all.filter((row) => row.explains),
    rows,
    inCard: folded ? [] : rows,
    hiddenAfter: (fitting: number) => (folded ? rows : rows.slice(fitting)),
  };
}
