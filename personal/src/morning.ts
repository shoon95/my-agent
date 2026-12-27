import { randomUUID } from "node:crypto";
import type { CalendarEntry } from "./activity";
import { dueBirthdays, settleBirthdays } from "./birthdays";
import { birthdayTitle, paymentTitle, without } from "./card-only";
import { cancelWork } from "./continuity";
import { Problem, review } from "./domain";
import { countTalk, quietEnd, today } from "./frequency";
import {
  dated,
  duePromises,
  findPromises,
  keepMeetingTasks,
  keepPromises,
  promiseLine,
  type Said,
  type SentRow,
  settlePromises,
  type Written,
} from "./promises";
import { keepNudges } from "./nudges";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";
import {
  saveSentRead,
  type SentRead,
  sentRead,
  settleSent,
  type Unanswered,
} from "./unanswered";
import { duePayments, settlePayments } from "./payments";

const minute = 60_000,
  hour = 60 * minute;
const hours = ["off", "5", "6", "7", "8", "9", "10", "11"];
/** 답할 메일을 모델이 고르기를 기다리는 시간. 넘으면 메일 없이 보낸다. */
const patience = 10 * minute;
/** 정기 확인은 한국 시간으로 날을 센다. */
const koreanDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" });
/** 항목마다 보이는 줄. 나머지는 개수로 쓴다. */
const shown = 3;

/**
 * 가장 최근에 시작한 브리핑. at은 그때까지의 메일을 읽었다는 뜻이다. id는 보낸 카드의 번호이고, 보낼 것이
 * 없던 날은 null, 아직 보내지 않았으면 없다. told는 할 일을 빠짐없이 보였을 때 정기 확인의 표시로 적은 것이다.
 * before는 그 앞의 확인이 메일을 읽은 때다. missed는 읽지 못한 구글 캘린더가 있다는 뜻이다.
 */
type Morning = {
  date: string;
  at: number;
  entries: CalendarEntry[];
  missed?: boolean;
  before: number;
  id?: string | null;
  told?: string;
};
function latest(db: Store): Partial<Morning> {
  return JSON.parse(setting(db, "morning") || "{}");
}

export function morningHour(db: Store) {
  return setting(db, "morningHour") || "8";
}
export function setMorningHour(db: Store, value: unknown) {
  if (typeof value !== "string" || !hours.includes(value))
    throw new Problem("아침 브리핑 시각을 다시 선택해 주세요.");
  storeSetting(db, "morningHour", value);
  morningJob(db, Date.now());
}

/**
 * 지금 보내도 되면 오늘. 고른 시각부터 정오 전까지고, 방해 금지가 늦게 끝나면 끝난 뒤 한 시간까지다.
 * 그 안에 시작했으면 모델의 답을 기다리느라 조금 늦어도 보낸다.
 */
function open(db: Store, now: number) {
  const at = morningHour(db);
  if (at === "off" || setting(db, "proactive") === "off") return null;
  const day = today(db, now);
  const start = new Date(day.at(Number(at)));
  const from = (quietEnd(db, start) ?? start).getTime();
  const late = latest(db).date === day.date ? 2 * patience : 0;
  const until = Math.max(day.at(12), from + hour) + late;
  if (now < from || now >= until || quietEnd(db, new Date(now))) return null;
  return day;
}
/** 오늘 브리핑을 시작할 때가 됐으면 오늘. */
export function morningDue(db: Store, now: number) {
  const day = open(db, now);
  return day?.date === latest(db).date ? null : day;
}

/** 새 메일이나 살펴볼 보낸 메일이 있으면 무엇을 넣을지 모델에 묻고, 없으면 바로 보낸다. */
export function startMorning(
  db: Store,
  date: string,
  { entries, missed }: { entries: CalendarEntry[]; missed?: boolean },
  now: number,
  mails: SentRow[] = [],
) {
  db.atomic(() => {
    keepMeetingTasks(db, latest(db).at ?? now);
    const updates = db.all(
      "SELECT kind,label,substr(body,1,700) body,at FROM inputs WHERE kind='mail' AND at>? ORDER BY at DESC LIMIT 18",
      Math.max(latest(db).at ?? 0, now - 24 * hour),
    );
    const at = Math.max(now, ...updates.map((mail) => mail.at));
    const before = Number(setting(db, "lastWake"));
    const started = { date, at, entries, missed, before };
    storeSetting(db, "morning", JSON.stringify(started));
    storeSetting(db, "lastWake", String(at));
    const waiting = mails.filter((mail) => "excerpt" in mail);
    const written = mails.filter((mail) => "text" in mail);
    const said = findPromises(db, written);
    const read = readUntil(db, written);
    const request = { today: date, updates, waiting, said, read };
    if (!updates.length && !waiting.length && !said.length)
      return saveMorning(db, request, { replyMails: [], promises: [] }, now);
    if (db.one("SELECT count(*) n FROM jobs").n >= 24)
      return send(db, null, now);
    db.enqueue(
      "home",
      "brief",
      JSON.stringify({ reason: "morning", ...request, review: [] }),
    );
  });
}
/** 이번에 받은 메일까지 읽었을 때 적어 둘 것. */
function readUntil(db: Store, mails: Written[]): SentRead | undefined {
  const at = mails.at(-1)?.at;
  if (!at) return;
  const before = sentRead(db);
  const ids = mails.filter((mail) => mail.at === at).map((mail) => mail.mail);
  return { at, ids: before.at === at ? [...before.ids, ...ids] : ids };
}
function pick<T>(from: T[], numbers: unknown) {
  if (!Array.isArray(numbers)) return null;
  return [...new Set(numbers)].flatMap((n) => from[n - 1] ?? []);
}
/** 모델이 고른 메일을 넣어 보낸다. 실패했으면 result가 없어 메일 줄이 빠진다. */
export function saveMorning(
  db: Store,
  request: {
    today: string;
    updates: { label: string; body: string }[];
    waiting?: Unanswered[];
    said?: Said[];
    read?: SentRead;
  },
  result:
    | { replyMails?: unknown; waitingMails?: unknown; promises?: unknown }
    | undefined,
  now: number,
) {
  if (request.today !== latest(db).date || !open(db, now)) return;
  const asked = request.waiting ?? [];
  const waiting = pick(asked, result?.waitingMails);
  const promises = pick(request.said ?? [], result?.promises);
  if (promises) {
    keepPromises(db, promises);
    if (request.read) saveSentRead(db, request.read);
  }
  send(db, pick(request.updates, result?.replyMails), now, waiting ?? []);
  if (!waiting) return;
  // 개수로만 알린 메일은 다음 날 다시 묻는다.
  const unnamed = waiting.slice(shown);
  const settled = asked.filter((mail) => !unnamed.includes(mail));
  settleSent(db, settled, now);
  keepNudges(db, waiting.slice(0, shown), now);
}
/** 시작한 브리핑이 답할 메일을 모델이 고르기를 기다리고 있는지. */
export function morningWaits(db: Store, now: number) {
  const { date, id } = latest(db);
  return !!date && id === undefined && open(db, now)?.date === date;
}
/**
 * 답을 기다리는 작업. 만든 지 오래됐거나 브리핑을 껐으면, 메일 앞부분이 든 요청을 남기지 않고 지운다.
 * 서버가 꺼져 있었으면 전날 것이 오늘 것과 함께 남아 있을 수 있어, 저마다 만든 때로 본다.
 */
export function morningJob(db: Store, now: number) {
  const waits = morningWaits(db, now);
  const jobs = db.all(
    "SELECT id,created FROM jobs WHERE kind='brief' AND json_extract(request,'$.reason')='morning'",
  );
  const live = jobs.filter((j) => waits && now < j.created + patience);
  for (const job of jobs) if (!live.includes(job)) cancelWork(db, job.id);
  return live[0];
}
/** 답이 늦거나 메일 연결을 해제해 작업이 사라졌으면 메일 없이 보낸다. */
export function finishMorning(db: Store, now: number) {
  return db.atomic(
    () => !morningJob(db, now) && morningWaits(db, now) && send(db, null, now),
  );
}

export const short = (text: string) =>
  text.replace(/\s+/g, " ").trim().slice(0, 80);
export function section(title: string, lines: string[]) {
  if (!lines.length) return [];
  const rest = lines.length - shown;
  const list = lines.slice(0, shown).map((line) => "- " + line);
  if (rest > 0) list.push(`- 그 밖에 ${rest}개`);
  return [[title, ...list].join("\n")];
}
const partial = "구글 캘린더를 다 읽지 못해 빠진 일정이 있을 수 있어요.";
/** mails가 null이면 모델이 메일을 살피지 못한 것이다. */
function send(
  db: Store,
  mails: { label: string; body: string }[] | null,
  now: number,
  waiting: Unanswered[] = [],
) {
  const day = open(db, now);
  if (!day) return false;
  const { date, at, before, entries = [], missed } = latest(db);
  const midnight = day.at(0);
  const { format: clock } = new Intl.DateTimeFormat("ko-KR", {
    timeZone: day.zone,
    timeStyle: "short",
  });
  const left = entries.filter((e) => e.allDay || (e.end ?? now + 1) > now);
  const agenda = left.map((entry) => {
    const time = entry.at < midnight ? "진행 중" : clock(entry.at);
    return `${entry.allDay ? "종일" : time} ${short(entry.title)}`;
  });
  const tasks = db.tasks().filter((task) => !task.done);
  const again = db.all(
    "SELECT title,at FROM followups WHERE at<? ORDER BY at",
    day.at(24),
  );
  const payments = duePayments(db, now);
  const birthdays = dueBirthdays(db, now);
  // 기한 순서로 두고, 기한이 없는 일은 끝에 둔다.
  const todo = [
    ...tasks.map((t) => [t.due, short(t.title) + (t.due && " · " + t.due), t]),
    ...again.map((t) => [
      day.date,
      `${short(t.title)} · ${clock(t.at)}에 다시 보기`,
    ]),
  ].sort(([a], [b]) => Number(!a) - Number(!b) || a.localeCompare(b));
  const promises = duePromises(db, now);
  const sections = [
    ...section("오늘 일정", agenda),
    ...section(birthdayTitle, birthdays.lines),
    ...section(
      "답할 메일",
      (mails ?? []).map(
        ({ label, body }) => short(body.split("\n")[0]) + " · " + label,
      ),
    ),
    ...section(
      "메일과 회의에서 나온 일 (이미 하셨나요?)",
      promises.map((promise) => promiseLine(promise, day)),
    ),
    ...section(
      "답을 기다리는 메일 (받은 편지함에서 아직 답을 못 봤어요)",
      waiting.map(
        ({ title, to, at }) =>
          `${short(title) || "제목 없음"} · ${to} · ${dated(at, day.zone)}에 보냄`,
      ),
    ),
    ...section(
      "할 일",
      todo.map(([, text]) => text),
    ),
    ...section(
      paymentTitle,
      payments.map(({ line }) => line),
    ),
  ];
  // 이 말만 하려고 브리핑을 보내지는 않는다.
  if (missed && sections.length) sections.push(partial);
  const id = sections.length ? randomUUID() : null;
  const korea = koreanDate.format(now);
  const said = todo.slice(0, shown).map(([, , task]) => task);
  const all = tasks.every((t) => !t.due || t.due > korea || said.includes(t));
  const told = all ? korea + review(tasks, korea) : undefined;
  storeSetting(db, "morning", JSON.stringify({ date, at, before, id, told }));
  if (!id) return false;
  // 개수로만 알린 약속은 다음 날 다시 적는다.
  settlePromises(db, promises.slice(0, shown), now);
  const title = new Date(now).toLocaleDateString("ko-KR", {
    timeZone: day.zone,
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  const text = [title + " 아침 브리핑", ...sections].join("\n\n");
  db.write(
    "INSERT INTO briefings(id,text,at,kind) VALUES(?,?,?,'morning')",
    id,
    text,
    now,
  );
  countTalk(db, now);
  settlePayments(db, payments.slice(0, shown));
  settleBirthdays(db, birthdays);
  // 대화는 모델이 읽는다. 생일과 정기 결제는 카드에만 적고, 그것뿐인 날은 대화에 남기지 않는다.
  const chat = without(text);
  if (chat.replace(partial, "").trim().includes("\n"))
    db.add("home", "assistant", chat, "morning/" + id);
  return true;
}

/** 마지막 브리핑이 읽은 때. 보낼 것이 없던 날은 말하지 않았으므로 없다. */
export function briefedAt(db: Store) {
  const { id, at } = latest(db);
  return id ? at : undefined;
}
/** 확인이 메일을 읽은 때. 아침 브리핑은 답할 메일만 고르므로, 중요한 메일인지는 다음 확인이 살핀다. */
export function mailRead(db: Store, last: number) {
  const { at, before } = latest(db);
  return at === last ? (before ?? last) : last;
}
/** 정기 확인이 남기려는 할 일 목록을 오늘 브리핑에서 이미 알렸는지. */
export function toldThisMorning(db: Store, tasks: string) {
  const { id, told } = latest(db);
  return !!id && told === tasks;
}
/** 폰에 알릴 오늘 브리핑의 번호. 숨겼거나 날이 바뀌면 없다. */
export function morningNotice(db: Store, now: number): string | null {
  const { date, id } = latest(db);
  if (!id || date !== today(db, now).date) return null;
  return (
    db.one("SELECT id FROM briefings WHERE id=? AND dismissed=0", id)?.id ??
    null
  );
}
