import type { MessageBlock } from "@rakazo/contracts";
import type { CardPhrase, NamedValue, WordedText } from "@rakazo/core";
import {
  explainsItself,
  explanation,
  joinWords,
  plainCardTitle,
  plainDetail,
  say,
} from "@rakazo/core";
import type { WhyAsked } from "./why-asked.js";

type Ask = Extract<MessageBlock, { kind: "ask" }>;

/**
 * The names of values that a person decides by: who and what a call reaches, when it happens, and
 * which setting it changes. A name that is not here stays folded, so `instructions`, `command`,
 * `file`, `headers` and `input` never show before the details are opened.
 */
const IN_SIGHT: ReadonlySet<CardPhrase> = new Set<CardPhrase>([
  ...(["name", "to", "cc", "bcc", "subject", "body", "text", "title", "reason", "kind"] as const),
  ...(["amount", "attachment", "location", "calendar", "list", "notes", "category"] as const),
  ...(["goal", "language", "mayShare", "date", "meetingLength", "shownHours"] as const),
  ...(["repeats", "label", "priority", "owner", "bot", "group", "members"] as const),
  ...(["schedule", "runAt", "nextRun", "starts", "ends", "watches", "checkEvery"] as const),
  ...(["triggers", "whoStarts", "onlyContains", "eventField", "webhook"] as const),
  ...(["notifies", "checksDaily", "readsAloud", "voice", "shortTexts", "teamChats"] as const),
  ...(["memory", "computer", "model", "thinking", "addsBots", "removesBots"] as const),
  ...(["disablesTools", "seenByBots", "whoOpens", "sendsToApp"] as const),
]);

/** Names that connected apps give to who a call reaches, what it costs or when it happens. */
const APP_NAMES =
  /^(?:(?:to|recipient|owner|repo|repository|channel|guest|attendee|invitee|phone|email|user)s?(?: (?:name|number|address|email)e?s?)?|(?:max(?:imum)? )?(?:amount|price|cost|total)(?: [a-z]{3})?|currency|message|content|comment|summary|description|caption|location|date|time|(?:start|end)(?: (?:date|time))?|due(?: date)?|quantity)$/i;

/** What was written for people. Links and numbers in it are part of what they read. */
const PROSE: ReadonlySet<CardPhrase> = new Set<CardPhrase>([
  ...(["to", "cc", "bcc", "subject", "body", "text", "notes", "goal", "mayShare"] as const),
  "attachment",
]);

/** An address of a page or file, data in code, or an id, which say nothing to most people. */
const RAW = [
  /^[~/.][\w./~-]*\/\S*$/,
  /^(?=\S*\d)(?=\S*[a-z])[\w:-]{12,}$/i,
  /^[a-z0-9]+(?:_[a-z0-9]+)+$/i,
  /^\S+\.(?:py|[cm]?js|ts|sh|json|ya?ml|html?|log)$/i,
];
const isId = (name: string, value: string) =>
  /^\d{7,}$/.test(value) && !/phone|number|amount|price|cost|total|quantity/i.test(name);

/** Text in brackets, such as `[Notice] Lunch [moved]`, is not data. */
function isData(text: string): boolean {
  if (!/^[[{]/.test(text)) return false;
  try {
    return typeof JSON.parse(text) === "object";
  } catch {
    return false;
  }
}

/** The site of an address, or who a list written as data names: the part that people can check. */
function plainValue(value: string, title: string): string | undefined {
  const text = value.trim();
  const data = isData(text);
  const people = data && [...new Set(text.match(/[^\s"'<>,:]+@[^\s"'<>,]+/g))].join(", ");
  if (people) return people;
  const site = /^\w+:\/\/(?:[^\s/?#]*@)?([^\s/?#"]+)/.exec(
    data ? (/"(\w+:\/\/[^"]+)"/.exec(text)?.[1] ?? "") : text,
  )?.[1];
  if (site) return title.includes(site) ? undefined : site;
  return data ? undefined : value;
}

/** What a card shows of a value before its details are opened, or nothing. */
function shownValue(named: NamedValue, title: string): string | undefined {
  // A message is shown as written, also one that starts with a link. Only data in it is not.
  if (named.phrase && PROSE.has(named.phrase) && !isData(named.value.trim())) return named.value;
  const value = plainValue(named.value, title);
  if (value === undefined) return undefined;
  return value !== named.value || inSight(named, title) ? value : undefined;
}

function inSight({ name, phrase, value }: NamedValue, title: string): boolean {
  if (phrase && PROSE.has(phrase)) return true;
  // The question says it already.
  if ((phrase === "name" || phrase === "title") && title.includes(value)) return false;
  // Who a call reaches, whatever the app calls it.
  if (/^\S+@\S+\.\S+$/.test(value)) return true;
  const text = value.trim();
  if (RAW.some((shape) => shape.test(text)) || isId(name, text)) return false;
  return phrase ? IN_SIGHT.has(phrase) : APP_NAMES.test(name);
}

/** A file, a folder, a name from code or an id inside a sentence. */
const RAW_IN_TEXT =
  /\b[\w-]+\.(?:py|[cm]?js|ts|sh|json|ya?ml|html?|log)\b|(?:^|[\s"'`(])[~.]{0,2}\/[\w.-]+\/|\b[a-z0-9]+_\w+|\b(?=\w*\d)(?=\w*[a-z])\w{12,}\b/i;

/**
 * Why a card asks, as a model wrote it. The model is told to leave out addresses and names from
 * code but at times writes them, so an address becomes its site and a reason with the rest is folded.
 */
export function plainReason(reason: string): WordedText {
  const text = reason.replace(/\b\w+:\/\/(?:[^\s/?#@]*@)?([\w.-]*\w)[\w/?#=&%.~:+@-]*/g, "$1");
  const raw = RAW_IN_TEXT.test(text.replace(/[^\s@]+@[\w.-]+/g, ""));
  return raw ? joinWords([reason]) : explanation(text);
}

/** Tools whose values are commands, addresses and parts of a page, whatever they are called. */
export type Folds = { technical: boolean; why?: WhyAsked };

/**
 * The last step of every approval card: only plain words stay in sight, and the rest waits behind
 * its details button. A card that would then say nothing says why it asks.
 */
export function plainCard(block: Ask, { technical, why }: Folds): Ask {
  // A draft and a receipt show what goes out and what it costs in a form of their own.
  if (block.outgoingDraft || block.receipt) return block;
  const title = plainCardTitle(block.text);
  const given: WordedText = { text: block.detail ?? "", marks: block.words?.detail ?? [] };
  const plain = given.text
    ? plainDetail(given, (value) => (technical ? undefined : shownValue(value, title)))
    : given;
  const detail =
    why && !explainsItself(plain)
      ? joinWords([explanation(say(why)), ...(plain.text ? [plain] : [])], "\n")
      : plain;
  if (!detail.text) return block;
  return {
    ...block,
    detail: detail.text,
    detailFolded: true,
    ...(detail.marks.length ? { words: { ...block.words, detail: detail.marks } } : {}),
  };
}
