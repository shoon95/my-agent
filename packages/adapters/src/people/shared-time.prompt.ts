import type { MatchRefusal } from "@rakazo/contracts";

const NOT_SENT = "Nothing was sent.";
const OPEN_REQUEST = `The user and this person already have an unfinished request. ${NOT_SENT} The user can continue it in the app's list of requests.`;

type Refusal =
  | MatchRefusal
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "SAME_NAME"
  | "NO_TIME"
  | "HOURS_CHANGED"
  | "NOW_TELLING";

/**
 * 보내지 못한 까닭. 모두 부탁한 사람 자신의 사정이고, 이어진 사람의 이름은 적지 않는다. 상대가 먼저 부탁해 온
 * 것은 내가 이미 부탁한 것과 같은 말로 답한다. 갈라 주면 상대가 한 일을 봇이 안다.
 */
export const SHARED_TIME_REFUSALS = {
  /** 없는 이름, 이어지지 않은 사람, 끊긴 연결을 가르지 않는다. */
  NOT_FOUND: `That is not someone the user is connected to. ${NOT_SENT} Ask the user for the name written in the app.`,
  SAME_NAME: `More than one connected person has that name. ${NOT_SENT} The user can give them different names in the app.`,
  BAD_REQUEST: `Those days are over or too far ahead. Days run from today to 30 days ahead. ${NOT_SENT}`,
  /** 보여 주는 요일과 시간 안에 만날 시각이 하나도 없다. */
  NO_TIME: `On those days there is no time to meet within the days and hours the user shows this person. ${NOT_SENT} More days, other days or a shorter meeting may work.`,
  /** 카드를 띄운 뒤 카드의 말이 맞지 않게 됐다. */
  HOURS_CHANGED: `The user changed the days or hours they show this person after the card appeared. ${NOT_SENT} If they still want to ask, call this again for a new card.`,
  NOW_TELLING: `Since the card appeared, the time left to choose from got so short that this person could guess most of the user's schedule then. ${NOT_SENT} If they still want to ask, call this again for a card that says so.`,
  MATCH_ALREADY_SENT: OPEN_REQUEST,
  MATCH_ALREADY_RECEIVED: OPEN_REQUEST,
  MATCH_DAILY_LIMIT: `The user reached today's limit of requests. ${NOT_SENT} They can ask again tomorrow.`,
  MATCH_CALENDAR_OFF: `The user's calendar is turned off in this app. ${NOT_SENT}`,
  MATCH_SHARED_SPACE: `The connection uses a space the user shares with others. ${NOT_SENT} They can change it in the connection's settings.`,
  MATCH_TOO_MANY_ENTRIES: `The user's calendar has too many entries around those days. ${NOT_SENT} Fewer days may work.`,
} satisfies Partial<Record<Refusal, string>>;
export type SharedTimeRefusal = keyof typeof SHARED_TIME_REFUSALS;

export const SHARED_TIME_ARGS_ERROR =
  "Pass person, from_day as YYYY-MM-DD, days from 1 to 14, and minutes as 30, 60, 90 or 120.";
export const SHARED_TIME_UNAVAILABLE = `Asking for a shared time is not available in this run. It works only in a conversation that nobody but the user can read. ${NOT_SENT}`;
export const SHARED_TIME_NOT_ALLOWED = `The user did not allow this request. ${NOT_SENT}`;

export const SHARED_TIME_SENT = {
  sent: true,
  next: "Tell the user it was sent and to follow it in the app's list of requests. No notification comes, and you will not learn the times or the answer.",
};
