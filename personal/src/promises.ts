import { createHash } from "node:crypto";
import { findSensitiveText } from "@rakazo/core";
import { Problem, restricted } from "./domain";
import { dueDate } from "./due-date";
import { today } from "./frequency";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";
import { type Unanswered, waited } from "./unanswered";

/** 내가 보낸 메일. text는 딸려 온 상대의 글을 뺀 내 글이고, mail과 thread는 그 메일과 대화 첫 메일의 번호로 만든 id다. */
export type Written = {
  mail: string;
  thread: string;
  to: string;
  title: string;
  text: string;
  at: number;
};
/** 보낸 편지함에서 가져온 것. 답을 보지 못한 메일과, 약속을 찾을 메일이다. */
export type SentRow = Unanswered | Written;
/** 내가 쓴 문장 하나. due는 문장에서 읽은 기한이고, 없으면 빈 글이다. */
export type Said = Written & { due: string };

// 메일에서 온 것은 room이, 회의에서 온 것은 mail과 thread가 비어 있다. who는 받는 이나 회의록에 적힌 담당이다.
export const promiseSchema = [
  "CREATE TABLE IF NOT EXISTS promises(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,mail TEXT,thread TEXT,text TEXT NOT NULL,who TEXT NOT NULL,title TEXT NOT NULL,at INTEGER NOT NULL,due TEXT NOT NULL,told INTEGER)",
  // 사용자가 목록에서 뺀 때. 할 일로 옮겼으면 task가 그 할 일이다. 약속이 지워지면 함께 지워진다.
  "CREATE TABLE IF NOT EXISTS promise_removed(promise TEXT PRIMARY KEY REFERENCES promises(id) ON DELETE CASCADE,at INTEGER NOT NULL,task TEXT)",
  // 답장 초안. job이 있으면 쓰는 중이고, job도 text도 없으면 쓰지 못한 것이다. at은 부탁한 때다. 약속이 지워지면 함께 지워진다.
  "CREATE TABLE IF NOT EXISTS promise_replies(promise TEXT PRIMARY KEY REFERENCES promises(id) ON DELETE CASCADE,job TEXT REFERENCES jobs(id) ON DELETE SET NULL,text TEXT,at INTEGER NOT NULL)",
];
type Kept = {
  room?: string;
  mail?: string;
  thread?: string;
  text: string;
  who: string;
  title: string;
  at: number;
  due: string;
};
type Promised = Kept & {
  id: string;
  uploaded: number;
  told: number | null;
  removed: number | null;
  job: string | null;
  reply: string | null;
  drafted: number | null;
};
type Day = ReturnType<typeof today>;

/** 하겠다는 말끝. 인사로 쓰는 "~겠습니다"는 뺀다. 약속인지는 모델이 고른다. */
const willing =
  /[게께]요|[할줄볼갈낼둘]게(?![가-힣])|(?<!감사하|부탁드리|부탁하|기다리|고맙|좋|\s알|^알)겠(?:습니다|어요|음|다)|예정|\b(?:I|we)(?:['’]ll| will)\b/i;
const sentences = (text: string) =>
  text
    .split(/\n|(?<=[.!?])\s/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 4 && line.length <= 300);
const secret = (...texts: string[]) =>
  findSensitiveText(texts.join("\n")).length > 0;

/** 약속일 수 있는 문장을 고른다. 같은 대화에 다시 쓴 메일이 있으면 그 앞의 약속은 지켰을 수 있어 묻지 않는다. */
export function findPromises(db: Store, mails: Written[]): Said[] {
  const last = new Map(mails.map((mail) => [mail.thread, mail.at]));
  for (const [thread, at] of last)
    db.write("DELETE FROM promises WHERE thread=? AND at<?", thread, at);
  return mails
    .filter((mail) => last.get(mail.thread) === mail.at)
    .flatMap((mail) => {
      const { date } = today(db, mail.at);
      return sentences(mail.text)
        .map((text) => ({ ...mail, text, due: dueDate(text, date) }))
        .filter(
          ({ to, title, text, due }) =>
            (due || willing.test(text)) &&
            !restricted.test([to, title, text].join(" ")) &&
            !secret(title, text),
        );
    });
}

/** 모델에 보낼 브리핑 요청. 메일을 가리키는 id와 어디까지 읽었는지는 서버에만 둔다. */
export function withoutIds(request: string) {
  const { said, read, ...rest } = JSON.parse(request);
  if (!said) return request;
  const shown = (said as Said[]).map(({ mail, thread, ...row }) => row);
  return JSON.stringify({ ...rest, said: shown });
}

function keep(db: Store, { room, mail, thread, ...row }: Kept) {
  // 회의에서는 여럿이 같은 일을 맡거나, 한 사람이 두 번에 나눠 맡기도 한다.
  const id = [...(room ? [room, row.who, row.due] : [mail]), row.text].join(
    "\n",
  );
  db.write(
    "INSERT OR IGNORE INTO promises(id,room,mail,thread,text,who,title,at,due) VALUES(?,?,?,?,?,?,?,?,?)",
    createHash("sha256").update(id).digest("hex"),
    ...[room ?? null, mail ?? null, thread ?? null],
    ...[row.text, row.who, row.title, row.at, row.due],
  );
}
/** 모델이 약속이라고 고른 문장을 기한까지 적어 둔다. */
export function keepPromises(db: Store, said: Said[]) {
  for (const { to, ...row } of said) keep(db, { ...row, who: to });
}
/** since 뒤에 나온 회의록의 할 일을 옮겨 적는다. 회의록을 만들 때 이미 뽑아 두어 모델에 다시 묻지 않는다. */
export function keepMeetingTasks(db: Store, since: number) {
  const notes = db.all(
    "SELECT r.id room,r.title,r.kind,r.created at,m.text FROM messages m JOIN rooms r ON r.id=m.room WHERE m.role='notes' AND r.kind IN ('meet','upload') AND m.at>=?",
    since,
  );
  for (const { room, title, kind, at, text: body } of notes) {
    const tasks = body.split("## 할 일\n")[1]?.split("\n\n")[0] ?? "";
    for (const line of tasks.split("\n")) {
      const [, owner, text, limit] =
        /^- (.+?) · (.+) · 기한 (.+) 〔[\d, ]+〕$/.exec(line) ?? [];
      if (!text || secret(title, line)) continue;
      // 올린 녹화는 언제 한 회의인지 몰라 "내일"이 며칠인지 알 수 없다.
      const relative = kind === "meet";
      const due = dueDate(limit, today(db, at).date, { relative, field: true });
      const who = owner === "담당 미정" ? "" : owner;
      keep(db, { room, text, who, title, at, due });
    }
  }
}

/** 할 일의 제목에 든 말. 줄기만 남겨 "보내기"와 "보내 드릴게요"가 맞게 한다. */
const words = (title: string) =>
  (title.match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((word) =>
    word.replace(/(?<=..)(?:하기|기|을|를)$/u, ""),
  );
/** 할 일로 옮길 때의 제목. 메일에서 온 것은 누구에게 한 말인지도 적는다. */
function taskTitle({ room, text, who }: Promised) {
  const title = room ? text : `${text} · ${who}`;
  return title.length > 180 ? "…" + title.slice(-179) : title;
}
/** 할 일에 없는 약속. 기한이 이른 것부터고, 기한이 없는 것은 끝에 둔다. */
function notInTasks(db: Store): Promised[] {
  const tasks = db
    .all(
      "SELECT t.*,x.promise FROM tasks t LEFT JOIN promise_removed x ON x.task=t.id",
    )
    .map((task) => ({ ...task, words: words(task.title) }));
  const rows: Promised[] = db.all(
    "SELECT p.*,r.kind='upload' uploaded,x.at removed,d.job,d.text reply,d.at drafted FROM promises p LEFT JOIN rooms r ON r.id=p.room LEFT JOIN promise_removed x ON x.promise=p.id LEFT JOIN promise_replies d ON d.promise=p.id ORDER BY due='',due,p.at",
  );
  return rows.filter((row) => {
    const { text, who, at } = row;
    return !tasks.some(({ promise, title, words, done, created }) => {
      // 옮긴 할 일은 그 약속만 가린다. 글이 같아도 다른 사람이 맡았거나 기한이 다를 수 있다.
      if (promise) return promise === row.id;
      // 전에 끝낸 할 일은 이번 약속과 다른 일이다.
      if (done && created <= at) return false;
      // 약속을 옮긴 할 일은 "내일까지 보낼게요"처럼 흔한 말이라, 같은 사람에게 한 다른 약속과 낱말이 겹친다.
      if (title.endsWith(" · " + who)) return false;
      return (
        words.length > 1 &&
        words.every((word: string) => (who + text).includes(word))
      );
    });
  });
}
/** 오늘 물어볼 약속. 기한이 있으면 그날부터, 없으면 평일 며칠 뒤부터 지울 때까지다. */
export function duePromises(db: Store, now: number) {
  const { date } = today(db, now);
  const { until } = waited(db, now);
  return notInTasks(db).filter(
    ({ told, removed, due, at }) =>
      !told && !removed && (due ? due <= date : at < until),
  );
}
export const dated = (at: number, timeZone: string) =>
  new Date(at).toLocaleDateString("ko-KR", {
    timeZone,
    month: "long",
    day: "numeric",
  });
const oneLine = (title: string) => title.replace(/\s+/g, " ").trim();
/** 약속 하나를 보이는 글. 기한이 없으면 limit는 빈 글이다. */
function describe(
  { room, uploaded, text, who, title, at, due }: Promised,
  { date, zone }: Day,
) {
  // 우리말은 하겠다는 말이 끝에 있어 앞을 줄인다.
  const said = text.length > 80 ? "…" + text.slice(-79) : text;
  const source = room
    ? `${dated(at, zone)}${uploaded ? "에 올린" : ""} 회의에서 나온 할 일 · 담당 ${who || "미정"}`
    : `${who} · ${dated(at, zone)}에 보냄`;
  const limit = due === date ? "오늘" : due && dated(Date.parse(due), "UTC");
  const name = oneLine(title).slice(0, 80) || "제목 없음";
  return {
    text: `“${said}”`,
    source: `${name} · ${source}`,
    limit: limit && "기한 " + limit,
  };
}
export function promiseLine(promise: Promised, day: Day) {
  const { text, source, limit } = describe(promise, day);
  return [text, source, limit].filter(Boolean).join(" · ");
}
/** 메일로 한 약속의 답장 초안. 받는 이가 여럿이거나 주소가 잘려 저장됐으면 to는 빈 글이다. */
function draft({ who, title, job, reply, drafted }: Promised) {
  const subject = oneLine(title);
  return {
    state: job ? "writing" : reply ? "ready" : drafted ? "failed" : "none",
    to: who.includes(" ") || who.length >= 95 ? "" : who,
    subject: !subject || /^re:/i.test(subject) ? subject : "Re: " + subject,
    text: reply ?? "",
    at: drafted ?? 0,
  };
}
/** 오늘 화면에 보일 목록. 글은 여기서 모두 만든다. 뺀 것은 실수로 눌렀을 때 되살리도록 마지막 다섯 개만 준다. */
export function promiseList(db: Store, now: number) {
  const day = today(db, now);
  const { date } = day;
  const item = (promise: Promised) => {
    const { text, source, limit } = describe(promise, day);
    const late = promise.due < date ? " (지났어요)" : "";
    const detail = limit ? `${limit}${late}\n${source}` : source;
    const reply = promise.room ? undefined : draft(promise);
    return { id: promise.id, text, detail, reply };
  };
  const all = notInTasks(db);
  const left = all.filter((promise) => !promise.removed);
  const late = left.filter(({ due }) => due && due < date).length;
  const dueToday = left.filter(({ due }) => due === date).length;
  const counts = [
    `${left.length}개`,
    ...(late ? [`기한 지남 ${late}개`] : []),
    ...(dueToday ? [`오늘까지 ${dueToday}개`] : []),
  ];
  return {
    summary: left.length ? counts.join(", ") : "남은 일이 없어요",
    left: left.map(item),
    removed: all
      .filter((promise) => promise.removed)
      .sort((a, b) => b.removed! - a.removed!)
      .slice(0, 5)
      .map(item),
  };
}
/** 답장 초안의 상한. 하루에 맡기는 횟수와, 받아들이는 글의 길이다. */
const repliesPerDay = 20;
const longestReply = 1200;
/** 답장 초안을 맡긴다. 이미 쓰는 중이면 그대로 둔다. */
function askReply(db: Store, { id, job }: Promised, now: number) {
  if (job) return;
  const { date } = today(db, now);
  const [day, count] = setting(db, "repliesAsked").split(" ");
  const asked = day === date ? Number(count) : 0;
  if (asked >= repliesPerDay)
    throw new Problem(
      `답장 초안은 하루에 ${repliesPerDay}번까지 쓸 수 있어요. 내일 다시 눌러 주세요.`,
    );
  storeSetting(db, "repliesAsked", `${date} ${asked + 1}`);
  db.write(
    "INSERT OR REPLACE INTO promise_replies VALUES(?,?,NULL,?)",
    ...[id, db.enqueue("home", "reply"), now],
  );
}
/** 답장 초안을 쓸 모델에 보낼 글. 여기 있는 넷만 간다. 그사이 약속이 지워졌으면 없다. */
export function replyRequest(db: Store, job: string) {
  const promise = db.one(
    "SELECT p.* FROM promise_replies d JOIN promises p ON p.id=d.promise WHERE d.job=?",
    job,
  );
  if (!promise) return;
  const { text, title, at, due } = promise;
  const sent = today(db, at).date;
  return JSON.stringify({ promise: text, subject: title, sent, due });
}
/** 모델이 쓴 초안을 적는다. 비었거나 너무 길면 적지 않아, 쓰지 못한 것이 된다. */
export function saveReply(db: Store, job: string, answer: string) {
  let reply;
  try {
    reply = JSON.parse(answer).reply.trim();
  } catch {}
  if (!reply || reply.length > longestReply) return;
  db.write("UPDATE promise_replies SET text=? WHERE job=?", reply, job);
}
/** 목록에서 빼거나(remove), 할 일로 옮기거나(task), 뺀 것을 되살리거나(restore), 답장 초안을 맡긴다(reply). */
export function movePromise(db: Store, id: unknown, to: unknown, now: number) {
  const promise = notInTasks(db).find((row) => row.id === id);
  const moves = ["remove", "task", "restore"];
  if (promise && !promise.room && !promise.removed) moves.push("reply");
  if (!promise || !moves.includes(to as string))
    throw new Problem(
      "하겠다고 한 일을 찾지 못했어요. 목록을 다시 열어 주세요.",
    );
  if (to === "restore") {
    db.write("DELETE FROM promise_removed WHERE promise=?", promise.id);
    return;
  }
  if (to === "reply") return askReply(db, promise, now);
  const task =
    to === "task" ? db.addTask(taskTitle(promise), promise.due) : null;
  db.write(
    "INSERT OR REPLACE INTO promise_removed VALUES(?,?,?)",
    ...[promise.id, now, task],
  );
}
/** 한 약속은 한 번만 묻는다. */
export function settlePromises(db: Store, rows: Promised[], now: number) {
  for (const { id } of rows)
    db.write("UPDATE promises SET told=? WHERE id=?", now, id);
}
