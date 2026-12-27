import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import { clean, Problem } from "./domain";
import { type Activity, activity } from "./activity";
import { today } from "./frequency";

export const continuitySchema = [
  "CREATE TABLE IF NOT EXISTS media_notes(job TEXT REFERENCES jobs(id) ON DELETE CASCADE, part INTEGER, note TEXT NOT NULL, PRIMARY KEY(job, part))",
  "CREATE TABLE IF NOT EXISTS job_attempts(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, attempt INTEGER NOT NULL, available INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS work_log(id TEXT PRIMARY KEY, room TEXT REFERENCES rooms(id) ON DELETE CASCADE, kind TEXT, title TEXT, state TEXT, at INTEGER, detail TEXT, attempts INTEGER, request TEXT)",
  "CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,origin TEXT UNIQUE)",
  "CREATE INDEX IF NOT EXISTS library_order ON library(kind,created)",
  "CREATE TABLE IF NOT EXISTS inputs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,label TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS mail_files(id TEXT PRIMARY KEY,input TEXT NOT NULL REFERENCES inputs(id) ON DELETE CASCADE,at INTEGER NOT NULL,validity TEXT NOT NULL,uid TEXT NOT NULL,part TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,kind TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS opened(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,file TEXT NOT NULL)",
];
const day = 86400000;
const internal = ["brief", "chat", "media", "prepare", "news"];
export function pruneTransient(db: Store, now: number) {
  db.write("DELETE FROM inputs WHERE kind!='memory' AND at<=?", now - 3 * day);
  db.write(
    "DELETE FROM settings WHERE (k LIKE 'mailOmit/%' OR k LIKE 'sentDone/%') AND CAST(v AS INTEGER)<?",
    now - 30 * day,
  );
  db.write(
    "UPDATE settings SET v=json_set(v,'$.ids',json('[]')) WHERE k='sentRead' AND json_extract(v,'$.at')<?",
    now - 30 * day,
  );
  db.write(
    "DELETE FROM promises WHERE max(at,coalesce(told,0),coalesce(unixepoch(nullif(due,''))*1000,0))<?",
    now - 30 * day,
  );
  db.write("DELETE FROM nudges WHERE told<?", now - 14 * day);
  db.write("DELETE FROM travel_times WHERE at<=?", now - 30 * day);
  db.write(
    "DELETE FROM payments WHERE day<date(?,'-800 days')",
    today(db, now).date,
  );
  db.write(
    "DELETE FROM settings WHERE k LIKE 'recovered/%' AND CAST(v AS INTEGER)<?",
    now - 7 * day,
  );
  db.write(
    "DELETE FROM work_log WHERE state IN ('done','cancelled') AND at<?",
    now - 7 * day,
  );
  db.write(
    "DELETE FROM work_log WHERE state='paused' AND at<?",
    now - 30 * day,
  );
  db.write(
    "DELETE FROM library WHERE kind!='draft' AND created<?",
    now - 30 * day,
  );
}
/** 이제 시작하기에는 늦은 작업. 답장 초안과 이동 시간은 앞선 일을 기다릴 수 있어 자막 확인보다 오래 둔다. */
export const tooLate =
  "(kind='listen' AND created<? OR kind IN ('reply','travel') AND created<?)";
export const lateAt = (now: number) => [now - 90_000, now - 5 * 60_000];
/** 아무도 가져가지 않은 채 늦어진 작업을 버린다. */
export function dropUnclaimed(db: Store, now: number) {
  return !!db.write(
    "DELETE FROM jobs WHERE lease IS NULL AND " + tooLate,
    ...lateAt(now),
  ).changes;
}
/** 맡겼지만 아직 가져가지 않은 이동 시간 작업을 지운다. */
export function dropTrips(db: Store) {
  db.write("DELETE FROM jobs WHERE kind='travel' AND lease IS NULL");
}
export function recoverFailed(db: Store, now: number) {
  if (
    db.one("SELECT v FROM settings WHERE k='proactive'")?.v === "off" ||
    db.one("SELECT 1 FROM jobs WHERE kind='prepare'") ||
    db.one("SELECT count(*) n FROM jobs").n >= 20
  )
    return false;
  const since = db.one("SELECT v FROM settings WHERE k='watchFrom'")?.v;
  if (!since) {
    db.write("insert into settings values('watchFrom',?)", String(now));
    return false;
  }
  for (const r of activity(db, now).runs) {
    if (
      r.status !== "failed" ||
      r.kind !== "user" ||
      !r.title ||
      r.at < Number(since) ||
      now - r.at < 60000 ||
      now - r.at > day ||
      db.one("SELECT 1 FROM settings WHERE k=?", "recovered/" + r.id)
    )
      continue;
    if (
      activity(db, now).runs.some((n) => n.thread === r.thread && n.at > r.at)
    )
      continue;
    return db.atomic(() => {
      db.write(
        "INSERT INTO settings VALUES(?,?)",
        "recovered/" + r.id,
        String(now),
      );
      db.enqueue(
        "home",
        "prepare",
        JSON.stringify({
          topic: r.title,
          context: chiefContext(db),
          recovery: true,
        }),
      );
      return true;
    });
  }
  return false;
}
/** 본체의 글. 본체가 암호화해 둔 것일 수 있어 작업에 저장하지 않고, 넘길 때 넣는다. */
export function coreInput(core: Partial<Activity> | null) {
  const { messages = [], runs = [], memory = [] } = core ?? {};
  return {
    conversations: messages,
    botMemory: memory,
    work: runs
      .filter((r) => r.status !== "completed" || r.kind !== "user")
      .slice(0, 12),
  };
}
type Claimed = NonNullable<ReturnType<Store["claim"]>>;
/**
 * 가져간 작업에 본체의 글을 넣는다. 본체에서 방금 지운 글을 넘기지 않게 그때 다시 읽고, 읽지 못하면 글 없이 넘긴다.
 * 읽는 사이에 취소됐으면 null이고, 읽는 사이에 지운 메일이나 기억도 넘기지 않는다.
 */
export async function withCore(
  db: Store,
  job: Claimed,
  read: () => Promise<Partial<Activity> | null>,
): Promise<Claimed | null> {
  const { id, kind, lease, room } = job;
  const chat = kind === "chat" && room === "home";
  const input =
    kind === "brief" || kind === "prepare" ? JSON.parse(job.request) : null;
  // 메일만 보는 확인과 아침 브리핑은 본체의 글을 쓰지 않는다.
  if (!chat && (!input || ["mail", "morning"].includes(input.reason)))
    return job;
  const core = coreInput(await read().catch(() => null));
  if (!db.one("SELECT 1 FROM jobs WHERE id=? AND lease=?", id, lease))
    return null;
  if (chat) {
    const context = db.chatContext(room);
    Object.assign(context.assistant, core);
    // 그사이 다른 답이 붙었으면 마지막 말이 이 질문이 아니라서, 앞선 대화는 가져갈 때의 것을 쓴다.
    context.recent = job.context.recent;
    return { ...job, context };
  }
  if (kind === "prepare") input.context = { ...input.context, ...core };
  else Object.assign(input, core);
  return { ...job, request: JSON.stringify(input) };
}
/** unread는 비서가 아직 읽지 않은 소식 수다. 그만큼은 빠뜨리지 않고 준다. */
export function privateInput(db: Store, unread = 0) {
  return {
    saved: db.all(
      "SELECT kind,label,body FROM inputs WHERE kind='memory' ORDER BY at DESC LIMIT 16",
    ),
    updates: db
      .all(
        "SELECT id,kind,label,datetime(at/1000,'unixepoch','+9 hours') receivedKST,substr(body,1,700) body FROM inputs WHERE kind!='memory' AND at>? ORDER BY at DESC LIMIT ?",
        Date.now() - day * 3,
        Math.max(18, unread),
      )
      .map(({ id, ...row }) => {
        const files = db.all(
          "SELECT id,name,((size+1023)/1024)||'KB' size,datetime(at/1000,'unixepoch','+9 hours') receivedKST FROM mail_files WHERE input=? ORDER BY at DESC,rowid LIMIT 11",
          id,
        );
        if (!files.length) return row;
        const moreFiles = files.length > 10 || undefined;
        return { ...row, files: files.slice(0, 10), moreFiles };
      }),
    prepared: db.all(
      "SELECT kind,title,substr(body,1,450) excerpt FROM library WHERE kind IN ('draft','news') ORDER BY created DESC LIMIT 4",
    ),
  };
}
/** 본체의 글을 뺀 자료. 본체의 글은 쓰는 쪽이 방금 읽은 것으로 넣는다. */
export function chiefContext(db: Store) {
  const open = db.all(
    "SELECT id,title,progress FROM plans WHERE progress<100 ORDER BY created DESC LIMIT 10",
  );
  return {
    now: new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }),
    goals: open,
    interests: db.one("SELECT v FROM settings WHERE k='interests'")?.v || "",
    tasks: db
      .tasks()
      .filter((t) => !t.done)
      .slice(0, 20),
    meetings: db.all(
      "SELECT r.title,substr(m.text,1,1300) summary FROM rooms r JOIN messages m ON m.room=r.id WHERE m.role='notes' AND r.kind IN ('meet','upload') ORDER BY m.at DESC LIMIT 4",
    ),
    personal: db.all(
      "SELECT role,substr(text,1,600) text FROM messages WHERE room='home' AND role IN ('user','assistant') ORDER BY id DESC LIMIT 8",
    ),
    followups: db.all("SELECT title,at FROM followups ORDER BY at"),
    ...privateInput(db),
    documents: db.all(
      "SELECT title,substr(body,1,3500) content FROM library WHERE kind='draft' ORDER BY created DESC LIMIT 2",
    ),
  };
}
export function inbox(db: Store) {
  return {
    inputs: db.all(
      "SELECT id,kind,label,substr(body,1,500) body,at FROM inputs WHERE kind='memory' OR at>? ORDER BY kind='memory' DESC,at DESC LIMIT 66",
      Date.now() - 3 * day,
    ),
    items: db.all("SELECT * FROM library ORDER BY created DESC LIMIT 36"),
    work: db.all(
      "SELECT id,room,kind,title,state,at,detail,attempts FROM work_log ORDER BY state='paused' DESC, state IN ('running','retry','pending') DESC,at DESC LIMIT 20",
    ),
    attention: activity(db).runs.filter(
      (r, _, all) =>
        ["waiting_input", "waiting_takeover"].includes(r.status) ||
        (r.status === "failed" &&
          !all.some((n) => n.thread === r.thread && n.at > r.at)),
    ),
    newsTopic: db.one("SELECT v FROM settings WHERE k='newsTopic'")?.v || "",
    linkChief:
      db.one("SELECT v FROM settings WHERE k='linkChief'")?.v !== "off",
  };
}
export function remember(
  db: Store,
  id: string,
  kind: string,
  label: string,
  body: string,
  now = Date.now(),
) {
  const result = db.write(
    "INSERT OR IGNORE INTO inputs VALUES(?,?,?,?,?)",
    id,
    kind,
    clean(label, 100),
    clean(body, 900),
    now,
  );
  db.write(
    "DELETE FROM inputs WHERE kind!='memory' AND (at<? OR id NOT IN (SELECT id FROM inputs WHERE kind!='memory' ORDER BY at DESC LIMIT 50))",
    now - 3 * day,
  );
  return !!result.changes;
}
export function library(
  db: Store,
  kind: string,
  title: unknown,
  body: unknown,
  origin: string,
  at = Date.now(),
) {
  if (!["draft", "news", "idea"].includes(kind))
    throw new Problem("자료 유형을 확인해 주세요.");
  const label = clean(title, 110),
    value = clean(body, kind === "idea" ? 650 : 12000);
  if (
    db.one(
      "SELECT 1 FROM library WHERE kind=? AND body=? AND created>?",
      kind,
      value,
      at - 7 * day,
    )
  )
    return;
  db.write(
    "INSERT OR IGNORE INTO library VALUES(?,?,?,?,?,?)",
    randomUUID(),
    kind,
    label,
    value,
    at,
    origin,
  );
  db.write(
    "DELETE FROM library WHERE kind!='draft' AND created<?",
    at - 30 * day,
  );
}
export function startWork(
  db: Store,
  id: string,
  room: string,
  kind: string,
  request: string,
  now = Date.now(),
) {
  if (!internal.includes(kind)) return;
  if (kind === "brief" || kind === "media")
    db.write(
      "DELETE FROM work_log WHERE room=? AND kind=? AND state='paused'",
      room,
      kind,
    );
  const title =
    kind === "media"
      ? "회의록 작성"
      : kind === "brief"
        ? "개인 일정 검토"
        : kind === "news"
          ? "소식 · " + request
          : kind === "prepare"
            ? JSON.parse(request).topic
            : request;
  db.write(
    "INSERT INTO work_log VALUES(?,?,?,?,?,?,?,?,?)",
    id,
    room,
    kind,
    title.slice(0, 120),
    "pending",
    now,
    "시작 대기",
    0,
    null,
  );
  db.write(
    "DELETE FROM work_log WHERE state IN ('done','cancelled') AND at<?",
    now - 7 * day,
  );
}
export function claimWork(db: Store, id: string, now: number) {
  db.write(
    "UPDATE work_log SET state='running',at=?,attempts=attempts+1,detail='처리 중' WHERE id=?",
    now,
    id,
  );
  return (
    db.one("SELECT attempt FROM job_attempts WHERE job=?", id)?.attempt || 0
  );
}
export function deferWork(
  db: Store,
  j: any,
  now: number,
  reason = "연결 중단",
) {
  if (!internal.includes(j.kind)) return false;
  const attempt =
    db.one("SELECT attempt FROM job_attempts WHERE job=?", j.id)?.attempt ?? 0;
  if (attempt >= 3 || now - j.created > day) return false;
  const delay = [15000, 60000, 300000][attempt];
  const progress =
    reason +
    " · " +
    delay / 1000 +
    "초 뒤 " +
    (attempt === 0 ? "다시 연결" : "다른 방법으로 확인");
  db.write(
    "INSERT OR REPLACE INTO job_attempts VALUES(?,?,?)",
    j.id,
    attempt + 1,
    now + delay,
  );
  db.write(
    "UPDATE jobs SET lease=NULL,expires=NULL,worker=NULL,progress=? WHERE id=?",
    progress,
    j.id,
  );
  db.write(
    "UPDATE work_log SET state='retry',at=?,detail=? WHERE id=?",
    now,
    progress,
    j.id,
  );
  return true;
}
export function closeWork(db: Store, j: any, failed: boolean, detail?: string) {
  if (!internal.includes(j.kind)) return;
  if (failed && j.kind === "brief")
    detail = "다음 자동 확인 때 다시 시도할게요.";
  db.write(
    "UPDATE work_log SET state=?,at=?,detail=?,request=? WHERE id=?",
    failed ? "paused" : "done",
    Date.now(),
    detail ||
      (failed
        ? "처리가 중단됐어요. 연결 상태를 확인하고 이어서 진행하세요."
        : "결과 저장 완료"),
    failed && j.kind === "prepare"
      ? JSON.stringify({
          topic: JSON.parse(j.request).topic,
          recovery: !!JSON.parse(j.request).recovery,
        })
      : failed && ["news", "chat"].includes(j.kind)
        ? j.request
        : null,
    j.id,
  );
}
export function invalidateContext(db: Store) {
  // Remove queued snapshots of revoked sources. A reply already in flight cannot be recalled.
  for (const j of db.all(
    "SELECT * FROM jobs WHERE kind IN ('prepare','brief')",
  )) {
    if (j.kind === "brief") cancelWork(db, j.id);
    else {
      const { topic, recovery } = JSON.parse(j.request);
      db.write(
        "UPDATE jobs SET request=?,lease=NULL,expires=NULL,worker=NULL WHERE id=?",
        JSON.stringify({ topic, recovery, context: chiefContext(db) }),
        j.id,
      );
      db.write(
        "UPDATE work_log SET state='pending',detail='최신 자료로 다시 준비 중' WHERE id=?",
        j.id,
      );
    }
  }
}
export function cancelWork(db: Store, id: string) {
  const j = db.one("SELECT * FROM jobs WHERE id=?", id);
  if (!j || !internal.includes(j.kind) || j.kind === "media")
    throw new Problem("이 작업은 이미 종료되었거나 회의에서 관리해요.");
  db.write("DELETE FROM jobs WHERE id=?", id);
  db.write(
    "UPDATE work_log SET state='cancelled',at=?,detail='사용자가 중지함',request=NULL WHERE id=?",
    Date.now(),
    id,
  );
}
export function resumeWork(db: Store, id: string) {
  const row = db.one(
    "SELECT * FROM work_log WHERE id=? AND state='paused'",
    id,
  );
  if (!row || !["chat", "prepare", "news"].includes(row.kind))
    throw new Problem("다시 실행할 작업을 찾지 못했어요.");
  if (row.kind === "news" && row.request !== inbox(db).newsTopic)
    throw new Problem("현재 주제로 새 검색을 시작해 주세요.");
  if (
    row.kind === "chat" &&
    db.one("SELECT 1 FROM jobs WHERE room=? AND kind='chat'", row.room)
  )
    throw new Problem("지금 대화의 응답을 기다려 주세요.");
  db.write("DELETE FROM work_log WHERE id=?", id);
  db.enqueue(
    row.room,
    row.kind,
    row.kind === "prepare"
      ? JSON.stringify({
          ...JSON.parse(row.request),
          context: chiefContext(db),
        })
      : row.request,
  );
}
export function validateBrief(text: string) {
  try {
    const value = JSON.parse(text);
    return (
      value &&
      typeof value.note === "string" &&
      value.note.length <= 650 &&
      typeof value.later === "string" &&
      Number.isInteger(value.minutes)
    );
  } catch {
    return false;
  }
}
export function validateMaterial(text: string) {
  try {
    const x = JSON.parse(text);
    return (
      typeof x.title === "string" &&
      x.title.trim().length > 0 &&
      x.title.length <= 110 &&
      typeof x.body === "string" &&
      x.body.trim().length >= 30 &&
      x.body.length <= 12000 &&
      x.checked === true
    );
  } catch {
    return false;
  }
}
