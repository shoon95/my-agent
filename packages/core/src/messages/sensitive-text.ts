import type { SensitiveKind } from "@rakazo/contracts";
import { cardBrand, luhnValid } from "@rakazo/contracts";
import { credentialsIn } from "../agent-import/credentials.js";
import { REDACTED_MARKER, redactedRanges } from "./events.js";

export interface SensitiveFinding {
  kind: SensitiveKind;
  /** Without separators, so two texts can be told to hold the same one. */
  value: string;
  /** What a person may be shown. */
  masked: string;
  /** Each way it was written, and what to show in its place. */
  written: Map<string, string>;
}

const HIDDEN = "••••••••";
/** How far back a label can be, markup included. */
const LABEL_REACH = 400;
/** The blanks between a label and its value: bounded, so a blank text is still read in linear time. */
const GAP = String.raw`\s{0,100}`;
/** What joins a label to its value. */
const JOIN = String.raw`["'*]{0,2}(?:${GAP}(?:은|는|이|가|is\b))?(?:${GAP}[:=])?${GAP}["'*]{0,2}`;
/** The same where a label alone could be about anything; `\v` stands for a table cell or a tag. */
const SEPARATOR = String.raw`${GAP}(?:[:=]|은|는|이|가|is\b)|[^\S\v]{0,100}\v`;
const PASSWORD_LABEL =
  "비밀번호|비번|패스워드|암호|(?<![a-z])(?:password|passwd|passcode|pwd|pw)(?![a-z])";

const RESIDENT_LABEL =
  /(?:(?:주민|외국인) ?(?:등록 ?)?번호|resident (?:registration )?number|\brrn)\D{0,12}$/i;
const CARD_LABEL = /(?:카드|card)\D{0,16}$/i;
/** Right before the number: "주문자 홍길동" or "승인 부탁드려요" says nothing about the next one. */
const attached = (label: string) =>
  new RegExp(`(?:${label})["'*]? ?(?:은|는|이|가|is)? ?[:=#]? ?["'([-]?$`, "i");
/** Numbers that can look like one of these by chance. */
const OTHER_NUMBER_LABEL = attached(
  [
    "(?:주문|송장|접수|예약|결제|거래|승인|관리|문서|티켓|전표|상품|모델|사업자|법인) ?(?:등록 ?)?번호",
    "바코드|모델명?|barcode|isbn|sku|model|serial",
    "(?:order|invoice|tracking|booking|reservation|reference|confirmation|ticket|transaction|model|serial)" +
      "(?: ?(?:no\\.?|number|code|id)| ?(?=[:=#]))",
  ].join("|"),
);
const ID_LABEL = attached("(?<![a-z])ids?");

/** Bold and code marks, unless they sit inside a word, as in a password. */
const MARKS =
  /(?:(?<!\*)\*\*(?!\*)|(?<!_)__(?!_)|`)(?:(?![a-z\d])|(?<![a-z\d](?:\*\*|__|`)))|(?<=:)\*(?=\s)/gi;
const CELLS_AND_TAGS = /\||<\/?[a-z][^<>]{0,500}>/gi;

/** Fullwidth digits, the many dashes and markup, one character for one, so positions keep. */
export const plainNumbers = (text: string) =>
  text
    .replace(/[０-９：＝]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[‐-―−－]/g, "-")
    .replace(/[\u00a0\u2009\u202f\u3000]/g, " ")
    .replace(MARKS, (marks) => " ".repeat(marks.length));

const mostly = (value: string, head: number, tail: number) =>
  `${value.slice(0, head)}${"•".repeat(value.length - head - tail)}${value.slice(-tail)}`;

function isResidentNumber(digits: string, text: string, before: string): boolean {
  const century = "1256".includes(digits[6]!) ? 1900 : 2000;
  const [year, month, day] = [0, 2, 4].map((at) => Number(digits.slice(at, at + 2)));
  const born = new Date(Date.UTC(century + year!, month! - 1, day));
  const real = born.getUTCMonth() === month! - 1 && born.getUTCDate() === day;
  if (!real || born.getTime() > Date.now() || OTHER_NUMBER_LABEL.test(before)) return false;
  if (RESIDENT_LABEL.test(before)) return true;
  // A date and an amount side by side, as in rows pasted from a sheet, look the same.
  if (/^\d+[^\S\r\n]\d/.test(text)) return false;
  if (text === digits && (ID_LABEL.test(before) || isBarcode(digits) || isLinkTime(digits, before)))
    return false;
  // Births since October 2020 have none, so those count only with a label.
  let sum = 0;
  for (let at = 0; at < 12; at++) sum += Number(digits[at]) * ((at % 8) + 2);
  // A foreign resident's number adds two.
  const base = digits[6]! >= "5" ? 13 : 11;
  return (base - (sum % 11)) % 10 === Number(digits[12]);
}

function isBarcode(digits: string): boolean {
  let sum = 0;
  for (let at = 0; at < 13; at++) sum += Number(digits[at]) * (at % 2 ? 3 : 1);
  return digits.startsWith("880") && sum % 10 === 0;
}

/** Milliseconds a page adds to a link, as in "?_=1811078712115". */
const isLinkTime = (digits: string, before: string) =>
  /^1[6-9]/.test(digits) && /[?&][\w-]{0,20}=$/.test(before);

const CARD_LENGTHS: Record<string, number> = { Amex: 15, "Diners Club": 14 };
/** An order number that starts with the time, as 261222093000 does. */
const STARTS_WITH_TIME =
  /^2\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d[0-5]\d/;

function isCardNumber(digits: string, text: string, before: string): boolean {
  const brand = cardBrand(digits);
  if (digits.length !== (CARD_LENGTHS[brand] ?? 16) || !luhnValid(digits)) return false;
  const grouped = text !== digits;
  if (!grouped && (OTHER_NUMBER_LABEL.test(before) || ID_LABEL.test(before))) return false;
  if (CARD_LABEL.test(before)) return true;
  return brand !== "Card" && (grouped || !STARTS_WITH_TIME.test(digits));
}

/** Dates, times, lengths, links, placeholders, code and password managers. */
const NOT_A_PASSWORD = [
  // The "(" is what is read of "12/22(화)".
  /^(?:\d{1,2}[-~./]\d{1,2}|(?:\d{2}|\d{4})[-./]\d{1,2}[-./]\d{1,2})\(?$/,
  /^\d{1,2}:\d{2}(?:[-~]\d{1,2}:\d{2})?$/,
  /^(?:https?:|[<[]|\{\{|\$[{(A-Z]|[*•x_.?-]+$)/,
  /^(?:[a-z_$][\w$.]*\(|(?:process|import|os)\.|1password|bitwarden|lastpass|keepass)/i,
];

/** Right before a meeting's own passcode, which is made to be handed out: its ID or join link. */
const MEETING =
  /(?:(?:회의|meeting) ?id ?:? ?\d[\d ]{7,17}|https?:\/\/(?:[\w-]+\.)*(?:zoom\.us\/(?:j|my)|teams\.(?:microsoft|live)\.com\/(?:l\/meetup-join|meet))\/\S*)[\s,/|(·-]{0,4}(?:회의 |meeting )?$/i;
const MEETING_PASSCODE_LENGTH = 10;

function isPassword(
  value: string,
  { label = "", separator = "" }: Record<string, string | undefined>,
  before: string,
  after: string,
): boolean {
  const korean = /^[가-힣]/.test(label);
  if (value.length < 4 || (!korean && !separator)) return false;
  // "8자 이상", or a word the sentence goes on about: "1Password에 저장", "Slack에서".
  if (/^(?:년|자|글자|회|개|에(?!요)|를|을|의|와|과)/.test(after)) return false;
  if (/:\/\/[^\s()<>"'가-힣]*$/.test(before)) return false;
  if (NOT_A_PASSWORD.some((pattern) => pattern.test(value))) return false;
  if (
    value.length <= MEETING_PASSCODE_LENGTH &&
    MEETING.test(before.slice(0, before.lastIndexOf(label)))
  )
    return false;
  // "비밀번호: letmein" gives one; "Password: required" describes a field.
  return /[\d!@#$%^&*+?~]/.test(value) || (korean && /[:=]/.test(separator));
}

type Rule = {
  kind: SensitiveKind;
  /** The value is the `value` group, or the whole match without one. */
  pattern: RegExp;
  accept?: (value: string, text: string, before: string, match: RegExpExecArray) => boolean;
  mask: (value: string) => string;
  /** Its separators mean nothing. */
  digits?: true;
};

const RULES: Rule[] = [
  {
    kind: "resident_number",
    pattern: /(?<![\w.]|\w-)\d{6}(?: ?- ?|\r\n|[\s./~ㅡ])?[1-8]\d{6}(?!\w|[-.]\d)/g,
    accept: isResidentNumber,
    mask: (value) => `${value.slice(0, 6)}-•••••••`,
    digits: true,
  },
  {
    kind: "card_number",
    pattern:
      /(?<![\w.]|\w-)(?:\d{4}([ -])\d{4}\1\d{4}\1\d{4}|\d{4}([ -])\d{6}\2\d{4,5}|\d{14,16})(?!\w|[-.]\d)/g,
    accept: isCardNumber,
    mask: (value) => `•••• ${value.slice(-4)}`,
    digits: true,
  },
  {
    kind: "passport_number",
    pattern: new RegExp(
      `(?:여권|passport)(?: ?(?:번호|no\\.?|number|#))?${JOIN}(?<value>[A-Z]{1,2}\\d{6,8}|[A-Z]\\d{3}[A-Z]\\d{4}|\\d{9})(?!\\w)`,
      "gi",
    ),
    mask: (value) => mostly(value, 1, 2),
  },
  {
    kind: "passport_number",
    pattern: /(?<![\w-])[MS]\d{3}[A-Z]\d{4}(?![\w-])/g,
    accept: (_value, _text, before) => !OTHER_NUMBER_LABEL.test(before),
    mask: (value) => mostly(value, 1, 2),
  },
  {
    kind: "driver_license",
    pattern: /(?<![\w.]|\w-)(?:1[1-9]|2[0-8])-\d{2}-\d{6}-\d{2}(?!\w|-\d)/g,
    mask: (value) => mostly(value, 2, 2),
    digits: true,
  },
  {
    kind: "driver_license",
    pattern: new RegExp(
      `(?:면허증?(?: ?번호)?|licen[cs]e number)${JOIN}(?<value>\\d{2}-?\\d{2}-?\\d{6}-?\\d{2})(?!\\w|-\\d)`,
      "gi",
    ),
    mask: (value) => mostly(value, 2, 2),
    digits: true,
  },
  {
    kind: "password",
    // After "아이디/비밀번호:" the second of the two values is the password.
    pattern: new RegExp(
      `(?<label>${PASSWORD_LABEL})["'*]{0,2}(?:(?<separator>${SEPARATOR})${GAP}|\\s{1,100})["'*]{0,2}` +
        `(?:(?<=(?:아이디|계정|이메일|(?<![a-z])(?:id|e-?mail|user(?:name)?)) ?[/·,&] ?(?:${PASSWORD_LABEL})${GAP}[:=]${GAP})[!-~]{1,64}?\\s?[/,]\\s?)?` +
        "(?<value>[!-~]{4,64}(?<![\"'`.,;)\\]}>]))",
      "gi",
    ),
    accept: (value, _text, before, { groups, index, input, 0: { length } }) =>
      isPassword(value, groups!, before, input.slice(index + length)),
    mask: () => HIDDEN,
  },
  {
    kind: "api_key",
    pattern: new RegExp(
      `(?:api[ _-]?key|api ?키|secret[ _-]?key|access[ _-]?token|client[ _-]?secret|시크릿 ?키|액세스 ?토큰)["'*]{0,2}(?:${SEPARATOR})${GAP}["'*]{0,2}(?<value>[\\w./+=-]{16,})`,
      "gi",
    ),
    accept: (value) => /\d/.test(value),
    mask: () => HIDDEN,
  },
];

/** Findings by what they are, so a text full of them is still read in linear time. */
class Findings {
  private readonly byValue = new Map<string, SensitiveFinding>();

  add(finding: SensitiveFinding) {
    const key = `${finding.kind}:${finding.value}`;
    const same = this.byValue.get(key);
    if (!same) this.byValue.set(key, finding);
    else for (const [form, shown] of finding.written) same.written.set(form, shown);
  }

  list = () => [...this.byValue.values()];
}

/**
 * The personal numbers and credentials in a text, by their shape alone: nothing is sent anywhere to
 * be judged. A number counts with its own check digit or a label that names it, so order, phone and
 * business numbers are not taken for one.
 */
export function findSensitiveText(text: string): SensitiveFinding[] {
  const found = new Findings();
  const named = new Map<string, SensitiveKind>();
  const source = plainNumbers(text);
  // Labels are read past table cells and tags, which join like a colon; a link inside a tag is not.
  const labeled = source.replace(CELLS_AND_TAGS, (mark) => "\v".repeat(mark.length));
  for (const { kind, pattern, accept, mask, digits } of RULES) {
    const read = pattern.source.includes("(?<value>") ? labeled : source;
    for (const match of read.matchAll(pattern)) {
      const written = match.groups?.value ?? match[0];
      const at = match.index + match[0].length - written.length;
      const value = digits ? written.replace(/\D/g, "") : written;
      const before = labeled.slice(Math.max(0, at - LABEL_REACH), at).replace(/\s+/g, " ");
      if (accept && !accept(value, written, before, match)) continue;
      const shown = text.slice(at, at + written.length);
      // "Password: sk-…" is one thing to name, not two.
      if ((named.get(shown) ?? kind) !== kind) continue;
      for (const form of digits ? [shown] : [shown, ...credentialsIn(shown)]) named.set(form, kind);
      const masked = mask(value);
      found.add({ kind, value, masked, written: new Map([[shown, masked]]) });
    }
  }
  for (const value of credentialsIn(text)) {
    // A slug such as sk-learn-tutorial-2026 has the shape too.
    if (named.has(value) || (value.startsWith("sk-") && !/[A-Z]|[a-z\d]{20}/.test(value))) continue;
    const masked = `${/^\w{0,3}/.exec(value)}${HIDDEN}`;
    found.add({ kind: "api_key", value, masked, written: new Map([[value, masked]]) });
  }
  return found.list();
}

/** The object a text holds as JSON, as some tools take their arguments. */
function jsonIn(text: string): object | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text) as object;
  } catch {
    return undefined;
  }
}

/** A number typed over several fields, to be shown field by field. */
function byField(finding: SensitiveFinding, fields: string[]): SensitiveFinding {
  const written = new Map<string, string>();
  for (const [form, masked] of finding.written) {
    if (fields.some((field) => field.includes(form))) {
      written.set(form, masked);
      continue;
    }
    let at = 0;
    for (const part of form.split(/\s/)) {
      const shown = part.replace(/\d/g, (digit) => {
        const readable = finding.kind === "card_number" ? at >= finding.value.length - 4 : at < 6;
        at++;
        return readable ? digit : "•";
      });
      // A card can repeat a part; the first is always hidden.
      if (!written.has(part)) written.set(part, shown);
    }
  }
  return { ...finding, written };
}

const PASSWORD_KEY = /(?:password|passwd|passcode|pwd|비밀번호)$/i;

/** The same over a tool call's arguments: an argument's name says what its value is. */
export function findSensitiveArgs(args: unknown): SensitiveFinding[] {
  const found = new Findings();
  const walk = (node: unknown, key: string) => {
    if (typeof node === "string" || typeof node === "number") {
      const text = String(node);
      const json = jsonIn(text);
      if (json) return walk(json, key);
      if (PASSWORD_KEY.test(key) && isPassword(text, { label: "비밀번호", separator: ":" }, "", ""))
        found.add({
          kind: "password",
          value: text,
          masked: HIDDEN,
          written: new Map([[text, HIDDEN]]),
        });
      const label = key.replace(/(?<=[a-z\d])(?=[A-Z])|[_-]+/g, " ");
      for (const finding of findSensitiveText(label ? `${label}: ${text}` : text))
        found.add(finding);
    } else if (Array.isArray(node)) {
      // A form can split one number over several fields, filled one after the other.
      const fields = node
        .map((item) => item?.text ?? item?.value)
        .filter((field) => typeof field === "string");
      // Blanks join a card's parts; a line break also joins the two halves of a resident number.
      if (fields.length > 1)
        for (const between of [" ", "\n"])
          for (const finding of findSensitiveText(fields.join(between)))
            found.add(byField(finding, fields));
      for (const item of node) walk(item, key);
    } else if (node && typeof node === "object") {
      for (const [name, child] of Object.entries(node)) walk(child, name);
    }
  };
  walk(args, "");
  return found.list();
}

const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g;

/**
 * One text about to be shown, with each finding masked and each secret redacted. Both are looked for
 * in the text as written: hiding one first leaves the rest of another that overlaps it. A text that
 * is JSON keeps its spelling, since writing it out again rounds a long number; a part that only
 * shows what it holds once read, such as `\u0031`, is hidden whole.
 */
export function hideInText(
  text: string,
  found: readonly SensitiveFinding[],
  secrets: readonly string[] = [],
  marker?: string,
): string {
  const forms = new Map(
    found.flatMap(({ kind, written }) =>
      [...written].map(([form, shown]) => [form, { kind, shown }] as const),
    ),
  );
  const values = [...forms.keys(), ...secrets];
  const hide = (source: string): string => {
    const secretRanges = redactedRanges(source, secrets);
    const hidden: Array<[start: number, end: number, shown: string]> = [];
    for (const [start, end] of redactedRanges(source, values)) {
      const secret = secretRanges.some(([from, to]) => from < end && to > start);
      const form = forms.get(source.slice(start, end));
      // A short password such as 1234 can be part of an address or a word, which stays readable.
      const partOfWord = /[\w@]/.test(`${source[start - 1] ?? ""}${source[end] ?? ""}`);
      if (!secret && form?.kind === "password" && end - start < 16 && partOfWord) continue;
      hidden.push([start, end, secret ? REDACTED_MARKER : (marker ?? form?.shown ?? HIDDEN)]);
    }
    if (values.length && jsonIn(source))
      for (const { 0: token, index } of source.matchAll(JSON_TOKEN))
        if (holdsMore(token))
          hidden.push([index, index + token.length, JSON.stringify(marker ?? HIDDEN)]);
    let output = "";
    let offset = 0;
    for (const [start, end, shown] of hidden.sort((a, b) => a[0] - b[0])) {
      if (start >= offset) output += source.slice(offset, start) + shown;
      offset = Math.max(offset, end);
    }
    return output + source.slice(offset);
  };
  /** Whether a JSON string or number still holds something once what its spelling shows is hidden. */
  const holdsMore = (token: string): boolean => {
    const plain = String(JSON.parse(token));
    if (token === plain || token === `"${plain}"`) return false;
    try {
      const value = String(JSON.parse(hide(token)));
      return hide(value) !== value;
    } catch {
      return true;
    }
  };
  return hide(text);
}

/** `node` with each finding shown masked, or as `marker` when one is given. */
export function hideSensitive<T>(node: T, found: readonly SensitiveFinding[], marker?: string): T {
  if (!found.length) return node;
  const hide = (text: string) => hideInText(text, found, [], marker);
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") {
      const json = jsonIn(value);
      return json ? JSON.stringify(walk(json)) : hide(value);
    }
    if (typeof value === "number") {
      const shown = hide(String(value));
      return shown === String(value) ? value : shown;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, walk(child)]));
    return value;
  };
  return walk(node) as T;
}
