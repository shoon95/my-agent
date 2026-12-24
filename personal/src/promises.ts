import { createHash } from "node:crypto";
import { findSensitiveText } from "@rakazo/core";
import { restricted } from "./domain";
import { dueDate } from "./due-date";
import { today } from "./frequency";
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
type Promised = Kept & { id: string; uploaded: number };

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
/** 오늘 물어볼 약속. 기한이 있으면 그날부터, 없으면 평일 며칠 뒤부터 지울 때까지다. 할 일에 있는 것은 뺀다. */
export function duePromises(db: Store, now: number): Promised[] {
  const tasks = db
    .tasks()
    .map((task) => ({ ...task, words: words(task.title) }));
  return db
    .all(
      "SELECT p.*,r.kind='upload' uploaded FROM promises p LEFT JOIN rooms r ON r.id=p.room WHERE told IS NULL AND CASE due WHEN '' THEN at<? ELSE due<=? END ORDER BY due='',due,at",
      ...[waited(db, now).until, today(db, now).date],
    )
    .filter(
      ({ who, text, at }) =>
        !tasks.some(
          ({ words, done, created }) =>
            words.length > 1 &&
            words.every((word: string) => (who + text).includes(word)) &&
            // 전에 끝낸 할 일은 이번 약속과 다른 일이다.
            (!done || created > at),
        ),
    );
}
export function promiseLine(
  { room, uploaded, text, who, title, at, due }: Promised,
  date: string,
  dated: (at: number, zone?: string) => string,
) {
  // 우리말은 하겠다는 말이 끝에 있어 앞을 줄인다.
  const said = text.length > 80 ? "…" + text.slice(-79) : text;
  const source = room
    ? `${dated(at)}${uploaded ? "에 올린" : ""} 회의에서 나온 할 일 · 담당 ${who || "미정"}`
    : `${who} · ${dated(at)}에 보냄`;
  const limit = due === date ? "오늘" : due && dated(Date.parse(due), "UTC");
  const name = title.replace(/\s+/g, " ").trim().slice(0, 80) || "제목 없음";
  return `“${said}” · ${name} · ${source}${limit && " · 기한 " + limit}`;
}
/** 한 약속은 한 번만 묻는다. */
export function settlePromises(db: Store, rows: Promised[], now: number) {
  for (const { id } of rows)
    db.write("UPDATE promises SET told=? WHERE id=?", now, id);
}
