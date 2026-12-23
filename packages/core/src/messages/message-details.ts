import { DAY_MS, instantOfWallTime, wallTime } from "../primitives/time.js";
import { plainTextFromMarkdown } from "./markdown-plain.js";

/** Something in a message that a tap can act on. `text` is exactly what the message shows. */
export type MessageDetail = { text: string } & (
  | { kind: "phone"; number: string }
  | { kind: "date"; startsAt: Date; endsAt: Date; title: string }
  | { kind: "address" }
  | { kind: "parcel"; url: string }
);

type MessageDetailClock = {
  /** When the message was written: a date without a year is the next one from here. */
  sentAt: number;
  now: number;
  /** The zone both the message and the phone are in. Without one, no dates are read. */
  timeZone?: string;
};

/** A line, or one cell of a table row, with the words that name what stands in it. */
type Passage = { text: string; names: readonly string[] };

const MAX_DETAILS = 100;
const endOf = (text = "") => text.slice(-60);
// Text that may not show the way it is read here: characters and scripts that reorder a line,
// characters that do not show, wide digits, and HTML entities, which can stand for any of them.
const UNCERTAIN_TEXT =
  /[\u00AD\u061C\u200B\u200C\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\uFF10-\uFF19\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]|&#?\w+;/u;

/**
 * The phone numbers, dated times, Korean addresses and parcel numbers in a message's Markdown.
 * What opens is what the message shows: the same digits, the same day and time. Where the text
 * around one could change that it is left out, and so is one that also appears where it was not
 * recognized (as an account number, say). What a message is about is not guessed at.
 */
export function findMessageDetails(markdown: string, clock: MessageDetailClock): MessageDetail[] {
  if (UNCERTAIN_TEXT.test(markdown)) return [];
  const shown = markdown.replace(/^(?: {0,3}> ?)+/gm, "").replace(/\\([!-/:-@[-`{-~])/g, "$1");
  let found = findDates(shown, clock);
  const paysInto = /계좌|입금|송금|이체|예금주/.test(shown);
  // What the lines above say about this one: the last lines without a digit and without a longer
  // number name it, a table's first row names its columns, and a carrier can stand just before.
  let heading = "";
  let label = "";
  let columns: string[] = [];
  let previous = "";
  let carriers: ReturnType<typeof carriersIn> = [];
  let faxes = false;
  for (const line of shown.split("\n")) {
    if (found.length >= MAX_DETAILS) break;
    if (!line.trim()) continue;
    if (!line.includes("|")) columns = [];
    else if (/^[\s|:-]+$/.test(line)) columns = previous.split("|");
    const own = carriersIn(line);
    const cells = columns.length ? line.split("|") : [line];
    const fax = cells.some((cell) => FAX.test(cell) && cell.search(PHONE) < 0);
    // A line that says fax and has no number speaks of the ones below it.
    if (fax && !line.includes("|")) faxes = true;
    if (/\d/.test(line)) {
      const key = cells[0]?.trim() || cells[1];
      const passages = cells.map((text, index) => ({
        text,
        names: (columns.length ? [key, columns[index]] : [heading, label]).map(endOf),
      }));
      const nearby = NOT_A_PARCEL.test(line) ? [] : own.length ? own : carriers;
      found = [
        ...found,
        ...(fax || faxes ? [] : passages.flatMap((passage) => findPhones(passage, paysInto))),
        ...passages.flatMap((passage) => findParcels(passage, nearby)),
        ...[...line.matchAll(ADDRESS)].map(([text]) => ({ kind: "address" as const, text })),
      ];
    } else heading = line;
    if (!/\d{3}/.test(line)) label = line;
    previous = line;
    carriers = own;
  }
  const details = found.slice(0, MAX_DETAILS);
  const kept = new Map<string, MessageDetail>();
  for (const detail of details) {
    const same = details.filter(({ text }) => text === detail.text);
    if (same.length !== shown.split(detail.text).length - 1) continue;
    kept.set(detail.text, detail.kind === "date" && same[1] ? { ...detail, title: "" } : detail);
  }
  return [...kept.values()];
}

const PARTICLE = "(?:에|으?로|이|가|은|는|을|를|의|와|과|도|예|입|부터|까지|만|고)";
const NUMBER_START = "(?<=^|[\\s(*_:|\"'“‘~>가-힣]|[^\\d],)(?<!\\d[ ,])";
const NUMBER_END = `(?=$|[\\s),.!?|*_:;"'”’~(]|번?${PARTICLE})(?![*_]*[-.,]?\\d)`;
// How far around a number the words that name it are looked for.
const NEAR = 30;
const JOINED = "[\\s:*_|().-]*";

const AREA = "0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80|50[2-8])";
// 119 and 112 stand alone only where the sentence says to report something to them.
const PHONE = new RegExp(
  `${NUMBER_START}(?:${[
    "\\+82[- ]?\\d{1,3}([- ]?)\\d{3,4}\\1\\d{4}",
    "010([-.]?)\\d{4}\\2\\d{4}",
    "01[16-9]([-.])\\d{3,4}\\3\\d{4}",
    `(?:\\(${AREA}\\) ?|${AREA}(?:\\) ?|-))\\d{3,4}-\\d{4}`,
    `${AREA}\\.\\d{3,4}\\.\\d{4}`,
    "1[568]\\d\\d-\\d{4}",
    "11[29](?=(?:에|로) ?(?:(?:바로|즉시|먼저|꼭) )?신고[하해])",
  ].join("|")})${NUMBER_END}`,
  "g",
);
const DIRECT_NUMBER = new RegExp(`^(?:010\\d{8}|01[16-9]\\d{7,8}|${AREA}\\d{7,8})$`);
// The prefixes in use for nationwide company numbers.
const SHARED_NUMBER =
  /^(?:15(?:22|33|44|66|77|88|99)|16(?:00|01|04|44|6[0168]|70|88)|18(?:00|11|33|55|77|99))/;
const CALLED = new RegExp(
  `(?:전화|연락|문의|고객 ?센터|콜 ?센터|대표|휴대폰|핸드폰|직통|안심|tel|phone)(?: ?번호|처)?(?:은|는)?${JOINED}$`,
  "i",
);
const ABOUT_CALLING = /전화|연락|문의|상담|센터|대표|신고/;
// Any "…번호" but a phone's names something else: an order, a member, a password.
const OTHER_NUMBER =
  /(?<!(?:전화|연락|문의|센터|대표|휴대폰|핸드폰|직통|안심) ?)번호|[사학군]번|은행|뱅크|농협|신협|금고|통장|토스|페이|카드|비번|암호|코드|아이디|계정|와이파이|내선|모델|시리얼|버전|제품|주문|송장|\b(?:IBK|KB|NH|ID|PIN|OTP|wi-?fi|order|account|invoice)\b/i;

const FAX = /팩[스시]|\bfax|\bF\b/i;
// A fax word after a number is about that number, unless the next one follows it.
const FAX_AFTER = new RegExp(
  `^(?:[^,./|\\d]*(?:${FAX.source})|[^.\\d]*(?:${FAX.source})\\D*$)`,
  "i",
);

function findPhones({ text: passage, names }: Passage, paysInto: boolean): MessageDetail[] {
  const found: MessageDetail[] = [];
  const fax = FAX.test(names.join(" ")) ? 0 : passage.search(FAX);
  for (const match of passage.matchAll(PHONE)) {
    const text = match[0];
    const end = match.index + text.length;
    if (fax >= 0 && (fax < end || FAX_AFTER.test(passage.slice(end)))) continue;
    const before = passage.slice(Math.max(0, match.index - NEAR), match.index);
    const after = passage.slice(end, end + NEAR);
    const called = names.some((name) => CALLED.test(`${name}\n${before}`));
    const near = `${names.join(" ")} ${before}#${/^[^,./|내]{0,15}/.exec(after)}`;
    if (!called && (paysInto || OTHER_NUMBER.test(near))) continue;
    const digits = text.replace(/\D/g, "");
    const international = text.startsWith("+");
    const domestic = international ? `0${digits.slice(2).replace(/^0/, "")}` : digits;
    if (digits.length === 8) {
      // Without a word right before it, 1800-1850 could be two years or an amount.
      const ending = Number(digits.slice(4));
      const range = (ending >= 1000 && ending <= 2400) || ending % 50 === 0;
      if (!SHARED_NUMBER.test(digits) || !(called || (!range && ABOUT_CALLING.test(near))))
        continue;
    } else if (digits.length !== 3 && !DIRECT_NUMBER.test(domestic)) continue;
    found.push({ kind: "phone", text, number: international ? `+82${domestic.slice(1)}` : digits });
  }
  return found;
}

// Only carriers whose own page is known to take the number from its address.
const CARRIERS: [name: RegExp, lengths: number[], page: string][] = [
  [/^(?:CJ|대한통운)/i, [10, 12], "https://trace.cjlogistics.com/next/tracking.html?wblNo="],
  [/^우체국/, [13], "https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1="],
  [/^로젠/, [11], "https://www.ilogen.com/web/personal/trace/"],
];
const CARRIER =
  "(?:CJ ?(?:대한통운|택배|로지스틱스)|대한통운|우체국|로젠|한진|롯데|경동|일양|건영|쿠팡|로켓|[가-힣A-Za-z\\d]{2,6} ?택배|GS ?25|DHL|FedEx|UPS|EMS|USPS)";
const CARRIER_NAMES = new RegExp(CARRIER, "gi");
// The number of a parcel follows "송장", "택배" and the like with nothing but the carrier between.
const PARCEL_NAMED = new RegExp(
  `(?:송장|등기|택배사?|배송)(?: ?(?:조회|번호))*(?:은|는)?${JOINED}(?:${CARRIER}(?: ?택배)?${JOINED})?$`,
  "i",
);
const PARCEL = new RegExp(
  `${NUMBER_START}(?:\\d{3,5}([- ]?)\\d{4}\\1\\d{4}|\\d{10})${NUMBER_END}(?! \\d)`,
  "g",
);
const NOT_A_PARCEL = /본인|OTP|인증|쿠폰|보험|증권|주문|아니|아님|말고/i;
// Six digits of a birthday and one for the century and sex begin a resident registration number.
const RESIDENT_NUMBER = /^\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[1-8]\d{6}$/;

/** The carriers a line names, each once; one whose page is not known counts as undefined. */
function carriersIn(line: string) {
  const names = line.match(CARRIER_NAMES) ?? [];
  return [...new Set(names.map((name) => CARRIERS.find(([carrier]) => carrier.test(name))))];
}

/** A number leaves the phone for the carrier's site, so nothing about it may be a guess. */
function findParcels(
  { text: passage, names }: Passage,
  carriers: ReturnType<typeof carriersIn>,
): MessageDetail[] {
  const found: MessageDetail[] = [];
  const [, lengths, page] = (carriers.length === 1 && carriers[0]) || [];
  if (!lengths || NOT_A_PARCEL.test(names.join(" "))) return found;
  for (const { 0: text, index } of passage.matchAll(PARCEL)) {
    const before = passage.slice(Math.max(0, index - NEAR), index);
    const digits = text.replace(/\D/g, "");
    const named = names.find((name) => PARCEL_NAMED.test(`${name}\n${before}`));
    if (named === undefined || !lengths.includes(digits.length)) continue;
    if (RESIDENT_NUMBER.test(digits) || DIRECT_NUMBER.test(digits)) continue;
    // Ten digits after "배송" could as well be the order.
    if (digits.length > 10 || /송장/.test(named + before))
      found.push({ kind: "parcel", text, url: `${page}${digits}` });
  }
  return found;
}

const TIME =
  "(?:(?:(오전|오후|아침|새벽|낮|점심|저녁|밤) ?)?" +
  "(?:(\\d{1,2})시(?: ?(?:(\\d{1,2})분|(반)))?|(\\d{1,2}):(\\d{2})(?![\\d:]))|(정오))";
// Only a particle or a break ends a time, and what comes next, past any spaces and marks, must not
// be more of it: "3시 **30분**", "3시 10분 전", "03:00 (오후)", "15:00 JST". The next line can go on
// with it too, unless it is a new list item.
const TIME_END =
  "(?=$|[\\s),.!?|*_:;\"'”’\\]]|에|부터(?! ?(?:오[전후] ?)?\\d{1,2}(?::|시(?!간)))|까지|으?로|이(?:[고며에라]|(?![가-힣]))|예|입|은|는|의|를|가|쯤|경|정각)" +
  "(?!(?:[^\\S\\n]|[*_`\\[])*(?:[~–-] ?(?:오[전후] )?\\S{0,9}\\d|(?:\\n[^\\S\\n]*(?!\\d+[.)] )[*_`\\[]*)?" +
  "(?:[\\d(（]|반|분(?![가-힣])|[이삼사오]?십|이?[전후뒤](?:에|엔|으?로|까지|부터|(?![가-힣]))|간격|동안|거리|이내|소요" +
  "|오[전후]|\\+\\d|[AaPp]\\.?[Mm](?![A-Za-z])|Z\\b|UTC|[A-Z]{1,4}T\\b)))";
const DATE_TIME = new RegExp(
  `(?<![\\dA-Za-z가-힣./-]|[작내]년 )(?:(?<ahead>[월화수목금토일])요일,? )?(?:` +
    [
      "(?:(?<year>\\d{4})년 ?)?(?<month>\\d{1,2})월 ?(?<day>\\d{1,2})일",
      "(?<isoYear>\\d{4})(?<separator>[-./]) ?(?<isoMonth>\\d{1,2})\\k<separator> ?(?<isoDay>\\d{1,2})\\.?",
      `(?<slashMonth>\\d{1,2})/(?<slashDay>\\d{1,2})(?= ?\\([월화수목금토일])`,
    ].join("|") +
    `)(?: ?\\(?(?<weekday>[월화수목금토일])(?:요일)?\\)?)?,? ?(?<start>${TIME})(?:(?: ?[~–-] ?|부터 ?)(?<end>${TIME}))?${TIME_END}`,
  "g",
);
const TIME_ALONE = new RegExp(TIME);
// The hours, on a 24-hour clock, each word can mean. A time that fits none is ambiguous.
const PERIODS: [words: RegExp, first: number, last: number][] = [
  [/오전|새벽|아침/, 1, 11],
  [/낮|점심/, 11, 17],
  [/오후/, 12, 23],
  [/저녁|밤/, 17, 23],
];

/** Minutes into the day, or undefined when the time does not say which half of the day it is in. */
function minutesOf(time: string, after?: number): number | undefined {
  const [, period, hourText, minuteText, half, clockHour, clockMinute, noon] =
    TIME_ALONE.exec(time) ?? [];
  if (noon) return 12 * 60;
  const written = clockHour ?? hourText ?? "";
  const hour = Number(written);
  const minute = half ? 30 : Number(clockMinute ?? minuteText ?? 0);
  if (hour > 23 || minute > 59) return undefined;
  const choices = (hour < 12 ? [hour, hour + 12] : [hour]).map((each) => each * 60 + minute);
  if (period) {
    const [, first, last] = PERIODS.find(([words]) => words.test(period)) ?? [/^/, 24, 24];
    return choices.find((choice) => choice >= first * 60 && choice < (last + 1) * 60);
  }
  if (hour > 12 || (clockHour && written.length === 2 && hour > 0)) return choices[0];
  // A range that ends at 0:00 ends on the next day.
  return after === undefined || hour === 0 ? undefined : choices.find((choice) => choice > after);
}

const YEARS = /(?<![\d-])(\d{2,4})년|(?<!\d)((?:19|20)\d\d)[-./] ?\d{1,2}[-./]/g;

/**
 * The day a date names, as the UTC midnight that reads the same. Without a year it has to come
 * round within 90 days: further off, it is as likely the one already past.
 */
function calendarDay(today: number, year?: string, month?: string, day?: string) {
  const thisYear = new Date(today).getUTCFullYear();
  return (year ? [Number(year)] : [thisYear, thisYear + 1])
    .map((each) => new Date(Date.UTC(each, Number(month) - 1, Number(day))))
    .filter((date) => date.getUTCMonth() + 1 === Number(month) && date.getUTCDate() === Number(day))
    .map((date) => date.getTime())
    .find((time) => year || (time >= today && time <= today + 90 * DAY_MS));
}

function findDates(text: string, { sentAt, now, timeZone }: MessageDetailClock): MessageDetail[] {
  const found: MessageDetail[] = [];
  // Days of the lunar calendar are other days.
  if (!timeZone || /음력/.test(text)) return found;
  const today = Math.floor(wallTime(sentAt, timeZone) / DAY_MS) * DAY_MS;
  const years = [...text.matchAll(YEARS)].map((match) => Number(match[1] ?? match[2]));
  // Not matchAll: on the phone's engine (Hermes) its matches have no named groups.
  const next = () => DATE_TIME.exec(text);
  DATE_TIME.lastIndex = 0;
  for (let match = next(), left = MAX_DETAILS; match && left > 0; match = next(), left -= 1) {
    const { 0: shown, index, groups: parts = {} } = match;
    const written = parts.year ?? parts.isoYear;
    const month = parts.month ?? parts.isoMonth ?? parts.slashMonth;
    const day = calendarDay(today, written, month, parts.day ?? parts.isoDay ?? parts.slashDay);
    const start = minutesOf(parts.start ?? "");
    const end = parts.end ? minutesOf(parts.end, start) : (start ?? 0) + 60;
    if (day === undefined || start === undefined || end === undefined || end <= start) continue;
    const year = new Date(day).getUTCFullYear();
    if (!written && years.some((each) => each !== year)) continue;
    const weekday = "일월화수목금토"[new Date(day).getUTCDay()];
    if ([parts.ahead, parts.weekday].some((each) => each && each !== weekday)) continue;
    const startsAt = instantOfWallTime(day + start * 60_000, timeZone);
    const endsAt = instantOfWallTime(day + end * 60_000, timeZone);
    // A time that clocks going forward skip has no instant that shows it.
    if (startsAt <= now || wallTime(startsAt, timeZone) !== day + start * 60_000) continue;
    if (wallTime(endsAt, timeZone) !== day + end * 60_000) continue;
    const line = text.slice(text.lastIndexOf("\n", index) + 1).split("\n", 1)[0] ?? "";
    found.push({
      kind: "date",
      text: shown,
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      title: plainTextFromMarkdown(line).slice(0, 100),
    });
  }
  return found;
}

const PROVINCE =
  "(?:서울|부산|대구|인천|광주|대전|울산|경기|강원|충북|충남|전북|전남|경북|경남|제주)(?:특별시|광역시|특별자치도|시|도)?|(?:충청|전라|경상)[남북]도";
const SEOUL_DISTRICTS =
  "강남구|강동구|강북구|강서구|관악구|광진구|구로구|금천구|노원구|도봉구|동대문구|동작구|마포구|서대문구|서초구|성동구|성북구|송파구|양천구|영등포구|용산구|은평구|종로구|중랑구";
// 로 also means "by" ("버스로 5"), so a lone digit is a house number only on a 대로 or 길. 2026 is a
// year.
const ADDRESS = new RegExp(
  `(?<![가-힣A-Za-z0-9])(?:(?:${PROVINCE}) [가-힣]{1,4}[시군구](?: [가-힣]{1,3}구)?|[가-힣]{2,4}시 [가-힣]{1,3}구|세종(?:특별자치)?시|${SEOUL_DISTRICTS})` +
    "(?: [가-힣]{1,4}[읍면])? (?:" +
    "[가-힣][가-힣\\d·.]{0,11}?(?<!으|버스|택시|철|차|거|도보|전화|문자|카드|최대?|추가|별도|순서|[무유]료|전체|[출퇴]근)(?:로(?= ?\\d(?:\\d|번?안?길|[가-하]길))|대로|길)(?: ?\\d{1,4}(?:번|[가-하])?(?:안)?길)?" +
    " ?(?:지하 ?)?(?!(?:19|20)\\d\\d(?![\\d-]))\\d{1,4}(?:-\\d{1,4})?" +
    "|[가-힣]{1,6}\\d?[동리가] (?:산 ?)?(?:\\d{1,4}-\\d{1,4}(?:번지)?|\\d{1,4}번지)" +
    ")(?=$|[\\s),!?|*_(;\"'\\]]|:(?!\\d)|[-.~/](?!\\d)|에|으?로|이|예|입|은|는|와|과|의|을|를|부터|앞|인[데근])" +
    "(?!,\\d| ?(?:곳|군데|가지|개|명|분|시간|층|번|미터|m|km)(?![가-힣A-Za-z]))",
  "g",
);
