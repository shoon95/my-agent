import { clean, Problem } from "./domain";
import { askDraft, draft, type Drafted, oneLine } from "./drafts";
import { today } from "./frequency";
import { dated } from "./promises";
import type { Store } from "./store";
import type { Unanswered } from "./unanswered";

// 아침 브리핑에 이름을 적은, 답을 기다리는 메일. thread는 대화 첫 메일의 고유 번호로 만든 값이다. at은 보낸 때, told는 적은 때, removed는 사용자가 목록에서 뺀 때다.
// job, reply, drafted는 다시 묻는 글의 초안이다. 하겠다고 한 일의 표에 넣으면 이전 버전이 약속으로 읽는다.
export const nudgeSchema = [
  "CREATE TABLE IF NOT EXISTS nudges(id TEXT PRIMARY KEY,thread TEXT NOT NULL,who TEXT NOT NULL,title TEXT NOT NULL,at INTEGER NOT NULL,told INTEGER NOT NULL,removed INTEGER,job TEXT REFERENCES jobs(id) ON DELETE SET NULL,reply TEXT,drafted INTEGER)",
];
type Nudge = Drafted & { id: string; at: number; removed: number | null };

/** 브리핑에 적은 메일을 목록에 둔다. 메일의 글은 저장하지 않는다. */
export function keepNudges(db: Store, mails: Unanswered[], now: number) {
  for (const { id, thread = id, to, title, at } of mails)
    db.write(
      "INSERT OR IGNORE INTO nudges(id,thread,who,title,at,told) VALUES(?,?,?,?,?,?)",
      ...[id, thread, to, title, at, now],
    );
}
/** 답이 왔거나 같은 대화에 내가 다시 쓴 메일을 목록에서 지운다. 그 id는 보낸 편지함을 살핀 아침에만 함께 온다. */
export function takeAnswered(db: Store, found: object[]) {
  const at = found.findIndex((row) => "answered" in row);
  if (at < 0) return;
  const [{ answered }] = found.splice(at, 1) as { answered: string[] }[];
  for (const id of answered) db.write("DELETE FROM nudges WHERE id=?", id);
}
/** 오늘 화면에 보일 목록. 모양은 하겠다고 한 일의 목록과 같다. */
export function nudgeList(db: Store, now: number) {
  const { zone } = today(db, now);
  const item = (nudge: Nudge) => ({
    id: nudge.id,
    text: oneLine(nudge.title) || "제목 없음",
    detail: `${nudge.who} · ${dated(nudge.at, zone)}에 보냄`,
    reply: draft(nudge),
  });
  const all: Nudge[] = db.all("SELECT * FROM nudges ORDER BY at");
  const left = all.filter((nudge) => !nudge.removed);
  return {
    summary: left.length ? `${left.length}개` : "기다리는 메일이 없어요",
    left: left.map(item),
    removed: all
      .filter((nudge) => nudge.removed)
      .sort((a, b) => b.removed! - a.removed!)
      .slice(0, 5)
      .map(item),
  };
}
/** 다시 묻는 글을 쓸 모델에 보낼 글. 제목과 보낸 날만 간다. 그사이 메일이 목록에서 지워졌으면 없다. */
export function nudgeRequest(db: Store, job: string) {
  const nudge = db.one("SELECT title,at FROM nudges WHERE job=?", job);
  if (!nudge) return;
  const sent = today(db, nudge.at).date;
  return JSON.stringify({ subject: nudge.title, sent });
}
/** 목록에서 빼거나(remove), 되살리거나(restore), 다시 묻는 글을 맡긴다(reply). 이미 쓰는 중이면 그대로 둔다. */
export function moveNudge(db: Store, id: unknown, to: unknown, now: number) {
  const nudge: Nudge | undefined = db.one(
    "SELECT * FROM nudges WHERE id=?",
    clean(id),
  );
  if (nudge && (to === "remove" || to === "restore"))
    db.write(
      "UPDATE nudges SET removed=? WHERE id=?",
      to === "remove" ? now : null,
      nudge.id,
    );
  else if (nudge && to === "reply" && !nudge.removed) {
    if (nudge.job) return;
    db.write(
      "UPDATE nudges SET job=?,reply=NULL,drafted=? WHERE id=?",
      ...[askDraft(db, now), now, nudge.id],
    );
  } else throw new Problem("그 메일을 찾지 못했어요. 목록을 다시 열어 주세요.");
}
