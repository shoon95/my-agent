import { adoptLeft, askSchema } from "./meeting-asks";
import {
  captureTurn,
  resolveTurn,
  openQuestion,
  setPublicOffers,
} from "./meeting-offers";
import {
  continuitySchema,
  startWork,
  claimWork,
  closeWork,
  deferWork,
  privateInput,
  lateAt,
  library,
  tooLate,
  validateMaterial,
  validateBrief,
} from "./continuity";
import { noticeSchema } from "./notices";
import { saveDraft } from "./drafts";
import { nudgeRequest, nudgeSchema } from "./nudges";
import { promiseSchema, replyRequest, withoutIds } from "./promises";
import { morningJob, toldThisMorning } from "./morning";
import { planSchema, saveBrief } from "./planner";
import { countAsk, saveTimes, travelSchema } from "./travel";
import { wake } from "./settings";
import { DatabaseSync } from "node:sqlite";
import { randomUUID as uuid } from "node:crypto";
import {
  Problem,
  clean,
  nextReview,
  review,
  validLease,
  jobTime,
} from "./domain";
import { requestInChat, type ChatEvent } from "./attendee";

function isDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;",
    );
    this.db.exec(
      [
        "CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,title TEXT NOT NULL,kind TEXT,created INTEGER, status TEXT, bot TEXT,owner TEXT,error TEXT,checked INTEGER DEFAULT 0,erased INTEGER DEFAULT 0)",
        "CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,role TEXT,text TEXT,at INTEGER,source TEXT UNIQUE)",
        "CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,title TEXT,due TEXT,done INTEGER DEFAULT 0,created INTEGER)",
        "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,kind TEXT,request TEXT,created INTEGER,lease TEXT,expires INTEGER,worker TEXT,progress TEXT)",
        "CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,sender TEXT,senderId TEXT,text TEXT,at INTEGER,decision TEXT)",
        "CREATE TABLE IF NOT EXISTS suggestions(id TEXT PRIMARY KEY,room TEXT REFERENCES rooms(id) ON DELETE CASCADE,msg INTEGER REFERENCES messages(id) ON DELETE CASCADE,title TEXT,due TEXT)",
        "CREATE TABLE IF NOT EXISTS caption_sessions(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,polled INTEGER DEFAULT 0,evaluated INTEGER DEFAULT 0,digest TEXT,signal TEXT DEFAULT 'waiting')",
        "CREATE TABLE IF NOT EXISTS offer_channels(room TEXT PRIMARY KEY REFERENCES caption_sessions(room) ON DELETE CASCADE, message INTEGER REFERENCES messages(id) ON DELETE SET NULL, number INTEGER,attempted INTEGER NOT NULL DEFAULT 0,sent INTEGER)",
        "CREATE TABLE IF NOT EXISTS offer_grants(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,room TEXT NOT NULL REFERENCES offer_channels(room) ON DELETE CASCADE,sender TEXT,number INTEGER)",
        "CREATE TABLE IF NOT EXISTS offer_turns(event TEXT PRIMARY KEY, message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, at INTEGER NOT NULL,candidate INTEGER NOT NULL, job TEXT REFERENCES jobs(id) ON DELETE SET NULL)",
        "CREATE TABLE IF NOT EXISTS meeting_links(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, link TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS host_sessions(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS reply_sessions(room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, enabled INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS reply_jobs(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, room TEXT REFERENCES reply_sessions(room) ON DELETE CASCADE, sender TEXT NOT NULL, at INTEGER NOT NULL)",
        ...planSchema,
        ...noticeSchema,
        ...promiseSchema,
        ...nudgeSchema,
        ...travelSchema,
        ...askSchema,
        ...continuitySchema,
        "CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT)",
      ].join(";") + ";",
    );
    this.write(
      "INSERT OR IGNORE INTO rooms(id,title,kind,created,status) VALUES('home','개인 비서','home',?,'ready')",
      Date.now(),
    );
    this.write(
      "INSERT OR IGNORE INTO settings VALUES ('review',?)",
      String(nextReview(new Date())),
    );
  }
  one(q: string, ...values: any[]): any {
    return this.db.prepare(q).get(...values);
  }
  all(q: string, ...values: any[]): any[] {
    return this.db.prepare(q).all(...values);
  }
  write(q: string, ...values: any[]) {
    return this.db.prepare(q).run(...values);
  }
  atomic<T>(f: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = f();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  room(id: string) {
    const r = this.one("SELECT * FROM rooms WHERE id=?", id);
    if (!r) throw new Problem("기록을 찾지 못했어요.");
    return r;
  }
  create(title: string, kind: string, status: string) {
    const id = uuid();
    this.write(
      "INSERT INTO rooms(id,title,kind,status,created) VALUES(?,?,?,?,?)",
      id,
      title,
      kind,
      status,
      Date.now(),
    );
    return id;
  }
  status(id: string, status: string, error: string | null = null) {
    this.write(
      "UPDATE rooms SET status=?,error=? WHERE id=?",
      status,
      error,
      id,
    );
    // 회의 주소는 참가 중인 회의를 알아보는 데만 쓴다.
    if (!["joining", "waiting", "joined", "leaving"].includes(status)) {
      adoptLeft(this, id);
      this.write("DELETE FROM meeting_links WHERE room=?", id);
    }
  }
  add(room: string, role: string, text: string, source: string | null = null) {
    return this.write(
      "INSERT OR IGNORE INTO messages(room,role,text,at,source) VALUES (?,?,?,?,?)",
      room,
      role,
      text,
      Date.now(),
      source,
    );
  }
  list() {
    return this.all(
      "SELECT id,title,kind,status,created,error,owner IS NOT NULL AS paired, EXISTS (SELECT 1 FROM host_sessions WHERE room=rooms.id) AS hostMode, EXISTS (SELECT 1 FROM reply_sessions WHERE room=rooms.id) AS publicReplies, EXISTS(SELECT 1 FROM offer_channels WHERE room=rooms.id) AS publicOffers, (SELECT signal FROM caption_sessions WHERE room=rooms.id) AS captions, EXISTS (SELECT 1 FROM messages WHERE room=rooms.id AND role='offer') AS hasOffer FROM rooms ORDER BY created DESC",
    );
  }
  saveTask(text: string, date: string, id?: string, room?: string) {
    if (date && !isDate(date)) throw new Problem("기한을 확인해 주세요.");
    return this.atomic(() => {
      if (
        id &&
        !this.write("DELETE FROM suggestions WHERE id=? AND room=?", id, room)
          .changes
      )
        throw new Problem("이미 확인한 할 일이에요.");
      const task = this.addTask(text, date);
      wake(this);
      return task;
    });
  }
  finishTask(id: string, done: boolean) {
    this.write("UPDATE tasks SET done=? WHERE id=?", done ? 1 : 0, id);
    wake(this);
  }
  addTask(text: string, date: string) {
    const id = uuid();
    this.write(
      "INSERT INTO tasks VALUES (?,?,?,0,?)",
      id,
      clean(text, 180),
      date,
      Date.now(),
    );
    return id;
  }
  tasks() {
    return this.all(
      "SELECT * FROM tasks ORDER BY done, due='', due, created DESC",
    );
  }
  review(now: Date) {
    if (
      Number(this.one("SELECT v FROM settings WHERE k='review'").v) >
      now.getTime()
    )
      return false;
    return this.atomic(() => {
      this.write(
        "UPDATE settings SET v=? WHERE k='review'",
        String(nextReview(now)),
      );
      if (this.one("SELECT v FROM settings WHERE k='proactive'")?.v === "off")
        return false;
      const today = new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Seoul",
      }).format(now);
      const summary = review(
        this.tasks().filter((t) => !t.done),
        today,
      );
      if (
        !summary ||
        toldThisMorning(this, today + summary) ||
        this.one("SELECT 1 FROM messages WHERE source=?", today + summary)
      )
        return false;
      this.add("home", "assistant", summary, today + summary);
      return true;
    });
  }
  enqueue(room: string, kind: string, request = "") {
    if (this.one("SELECT count(*) n FROM jobs").n >= 25)
      throw new Problem("진행 중인 요청이 많아요. 잠시 후 다시 시도해 주세요.");
    const id = uuid();
    this.write(
      "INSERT INTO jobs(id,room,kind,request,created) VALUES(?,?,?,?,?)",
      id,
      room,
      kind,
      request,
      Date.now(),
    );
    startWork(this, id, room, kind, request);
    if (kind === "listen")
      this.write(
        "INSERT INTO offer_grants(job,room) SELECT ?,room FROM offer_channels WHERE room=?",
        id,
        room,
      );
    return id;
  }
  chat(room: string, text: string) {
    const r = this.room(room);
    if (r.kind !== "home" && r.status !== "ready")
      throw new Problem("회의록이 완성되면 질문할 수 있어요.");
    if (this.one("SELECT id FROM jobs WHERE room=? AND kind=?", room, "chat"))
      throw new Problem("이전 답변을 기다려 주세요.");
    this.atomic(() => {
      this.enqueue(room, "chat", text);
      this.add(room, "user", text);
    });
  }
  createMeeting(
    title: string,
    host: boolean,
    replies = false,
    proactive = false,
    publicOffers = false,
  ) {
    return this.atomic(() => {
      const id = this.create(title, "meet", "joining");
      if (proactive)
        this.write("INSERT INTO caption_sessions(room) VALUES(?)", id);
      if (proactive && publicOffers) setPublicOffers(this, id, true);
      if (replies) this.setReplies(id, true);
      if (host) this.write("INSERT INTO host_sessions(room) VALUES(?)", id);
      return id;
    });
  }
  setReplies(id: string, enabled: boolean) {
    const r = this.room(id);
    if (
      r.kind !== "meet" ||
      !["joining", "joined", "waiting"].includes(r.status)
    )
      throw new Problem("참가 중인 회의에서만 답장을 설정할 수 있어요.");
    if (enabled)
      this.write(
        "INSERT OR IGNORE INTO reply_sessions VALUES(?,?)",
        id,
        Date.now(),
      );
    else this.write("DELETE FROM reply_sessions WHERE room=?", id);
  }
  resolveOffer(room: string, id: number, accept: boolean) {
    return this.atomic(() => {
      const row = this.one(
        "SELECT text FROM messages WHERE room=? AND id=? AND role='offer'",
        room,
        id,
      );
      if (!row) throw new Problem("이미 처리했거나 찾을 수 없는 제안이에요.");
      this.write(
        "UPDATE messages SET role=? WHERE room=? AND id=?",
        accept ? "approved" : "skipped",
        room,
        id,
      );
      if (accept) this.enqueue(room, "research", row.text);
    });
  }
  stopCaptions(room: string) {
    this.write("DELETE FROM caption_sessions WHERE room=?", room);
    this.write(
      "DELETE FROM jobs WHERE kind='listen' AND room=? AND lease IS NULL",
      room,
    );
  }
  hasHostMode(id: string) {
    return !!this.one("SELECT room FROM host_sessions WHERE room=?", id);
  }
  disconnect(id: string) {
    this.atomic(() => {
      setPublicOffers(this, id, false);
      this.write("DELETE FROM host_sessions WHERE room=?", id);
      this.write("DELETE FROM reply_sessions WHERE room=?", id);
      this.write("UPDATE rooms SET owner=NULL WHERE id=?", id);
    });
  }
  ingest(
    room: string,
    items: ChatEvent[],
    hostId: string | null = null,
    allowTurns = true,
  ) {
    const hostMode = this.hasHostMode(room);
    const r = this.room(room);
    let count = 0;
    const question = allowTurns && openQuestion(this, room);
    for (const msg of [...items].sort(
      (a, b) => a.timestamp_ms - b.timestamp_ms,
    )) {
      if (!msg?.id) continue;
      const parsed = requestInChat(msg);
      const id = room + "/" + msg.id;
      if (this.one("SELECT 1 FROM inbox WHERE id=?", id)) continue;
      const senderId = msg.sender_uuid || "";
      const verified =
        !!senderId &&
        (hostMode
          ? hostId === senderId && (!r.owner || r.owner === senderId)
          : r.owner === senderId);
      if (
        verified &&
        !r.owner &&
        (parsed || (question && msg.timestamp_ms >= question.sent))
      ) {
        this.write(
          "UPDATE rooms SET owner=? WHERE id=? AND owner IS NULL",
          senderId,
          room,
        );
        r.owner = senderId;
      }
      const handled =
        question && captureTurn(this, room, msg, verified, !!parsed);
      if (handled && !parsed) continue;
      if (!parsed) continue;
      const { sender, text } = parsed;
      const added = this.write(
        "INSERT OR IGNORE INTO inbox VALUES(?,?,?,?,?,?,?)",
        id,
        room,
        clean(sender, 120),
        senderId,
        clean(text, 2100),
        msg.timestamp_ms || Date.now(),
        handled ? "turn" : null,
      );
      if (!added.changes) continue;
      count++;
      if (!handled && verified && this.canAutoDraft(room))
        this.decide(id, "auto");
    }
    return count;
  }
  private canAutoDraft(room: string) {
    return (
      this.one("SELECT count(*) n FROM jobs").n < 25 &&
      this.one(
        "SELECT COUNT(*) n FROM inbox WHERE room=? AND decision='auto'",
        room,
      ).n < 8
    );
  }
  decide(id: string, action: "approve" | "ignore" | "pair" | "auto") {
    this.atomic(() => this.applyDecision(id, action));
  }
  private applyDecision(
    id: string,
    action: "approve" | "ignore" | "pair" | "auto",
  ) {
    const row = this.one(
      "SELECT * FROM inbox WHERE id=? AND decision IS NULL",
      id,
    );
    if (!row) throw new Problem("이미 처리한 요청이에요.");
    this.write("UPDATE inbox SET decision=? WHERE id=?", action, id);
    if (action === "ignore") return;
    if (action === "pair") {
      if (!row.senderId || this.room(row.room).status !== "joined")
        throw new Problem("이번 회의에서 발신자를 확인할 수 없어요.");
      this.write("DELETE FROM host_sessions WHERE room=?", row.room);
      this.write("DELETE FROM reply_jobs WHERE room=?", row.room);
      this.write(
        "DELETE FROM offer_grants WHERE room=? AND sender IS NOT NULL",
        row.room,
      );
      this.write("UPDATE rooms SET owner=? WHERE id=?", row.senderId, row.room);
    }
    const job = this.enqueue(row.room, "draft", row.text);
    if ((action === "auto" || action === "pair") && row.senderId) {
      this.write(
        "INSERT INTO reply_jobs SELECT ?,room,?,? FROM reply_sessions WHERE room=? AND enabled<=?",
        job,
        row.senderId,
        row.at,
        row.room,
        row.at,
      );
    }
    this.add(row.room, "user", "Meet · " + row.sender + "\n" + row.text);
  }
  /** 대화 하나에 넘길 자료. */
  chatContext(room: string) {
    const context: any = {};
    context.date = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Seoul",
    }).format(new Date());
    context.at = new Date().toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
    });
    context.recent = this.all(
      "SELECT role,substr(text,1,5000) text FROM messages WHERE room=? ORDER BY id DESC LIMIT 13",
      room,
    )
      .reverse()
      .slice(0, -1);
    if (room === "home") {
      context.assistant = privateInput(this);
      context.tasks = this.tasks()
        .filter((t) => !t.done)
        .slice(0, 30);
      context.meetings = this.all(
        "SELECT r.title,substr(m.text,1,3000) text FROM messages m JOIN rooms r ON r.id=m.room WHERE m.role='notes' AND r.kind!='sample' ORDER BY m.id DESC LIMIT 4",
      );
    } else
      context.notes = this.one(
        "SELECT text FROM messages WHERE room=? AND role='notes'",
        room,
      )?.text;
    return context;
  }
  claim(
    worker: string,
    now = Date.now(),
    interactiveOnly = false,
    backgroundBusy = false,
  ) {
    return this.atomic(() => {
      // 서버가 꺼져 있던 사이에 때가 지난 아침 브리핑은 넘기지 않는다.
      morningJob(this, now);
      const j = this.one(
        `SELECT * FROM jobs WHERE lease IS NULL AND NOT ${tooLate} AND NOT EXISTS(SELECT 1 FROM job_attempts a WHERE a.job=jobs.id AND a.available>?) AND (?=0 OR kind!='media') AND (?=0 OR kind NOT IN ('brief','news','prepare','travel')) AND (?='server' OR kind NOT IN ('listen','research','intent','brief','news','prepare','reply','travel')) ORDER BY (kind IN ('news','brief','prepare','travel')),(kind='media'),(kind='listen'),created LIMIT 1`,
        ...lateAt(now),
        now,
        Number(interactiveOnly),
        Number(backgroundBusy),
        worker,
      );
      if (!j) return null;
      if (j.kind === "reply")
        j.request = replyRequest(this, j.id) ?? nudgeRequest(this, j.id);
      const wanted =
        j.kind === "reply"
          ? j.request
          : j.kind !== "travel" || countAsk(this, now);
      if (!wanted) {
        this.write("DELETE FROM jobs WHERE id=?", j.id);
        return null;
      }
      const lease = uuid();
      this.write(
        "UPDATE jobs SET lease=?,expires=?,worker=? WHERE id=?",
        lease,
        now + jobTime,
        worker,
        j.id,
      );
      const context: any = {};
      if (
        j.kind === "research" &&
        this.one(
          "SELECT 1 FROM offer_grants WHERE job=? AND sender IS NOT NULL",
          j.id,
        )
      )
        context.sharedResearch = true;
      if (j.kind === "chat") Object.assign(context, this.chatContext(j.room));
      return {
        id: j.id,
        room: j.room,
        kind: j.kind,
        request: j.kind === "brief" ? withoutIds(j.request) : j.request,
        attempt: claimWork(this, j.id, now),
        lease,
        context,
      };
    });
  }
  lease(id: string, lease: string) {
    return validLease(this.one("SELECT * FROM jobs WHERE id=?", id), lease);
  }
  finish(
    id: string,
    lease: string,
    text: string,
    failed = false,
    suggestions: unknown = [],
    intent?: string,
    recoverable = false,
  ) {
    return this.atomic(() => {
      const j = this.lease(id, lease);
      const invalid =
        !failed &&
        ((j.kind === "brief" && !validateBrief(text)) ||
          (["news", "prepare"].includes(j.kind) && !validateMaterial(text)));
      if (
        (invalid || (failed && recoverable)) &&
        deferWork(this, j, Date.now(), invalid ? "결과 재검토" : "일시 오류")
      )
        return null;
      if (invalid) failed = true;
      closeWork(this, j, failed);
      if (j.kind === "prepare" || j.kind === "news") {
        if (!failed) {
          const x = JSON.parse(text);
          library(
            this,
            j.kind === "news" ? "news" : "draft",
            x.title,
            x.body,
            j.id,
          );
          if (j.kind === "prepare")
            this.add(
              "home",
              "assistant",
              x.title + "\n\n" + x.body,
              "material/" + j.id,
            );
        }
        this.write("DELETE FROM jobs WHERE id=?", j.id);
        return null;
      }
      if (j.kind === "brief") {
        saveBrief(this, j, text, failed);
        this.write("DELETE FROM jobs WHERE id=?", id);
        return null;
      }
      if (j.kind === "reply" || j.kind === "travel") {
        if (!failed && j.kind === "reply") saveDraft(this, id, text);
        if (!failed && j.kind === "travel") saveTimes(this, j.request, text);
        this.write("DELETE FROM jobs WHERE id=?", id);
        return null;
      }
      if (j.kind === "intent") {
        const request = !failed && intent ? resolveTurn(this, j, intent) : null;
        this.write("DELETE FROM jobs WHERE id=?", id);
        if (
          request &&
          this.write(
            "UPDATE inbox SET decision=NULL WHERE id=? AND room=? AND decision='turn'",
            request,
            j.room,
          ).changes &&
          this.canAutoDraft(j.room)
        )
          this.applyDecision(request, "auto");
        return null;
      }
      if (j.kind === "media") {
        this.status(j.room, failed ? "failed" : "ready", failed ? text : null);
        if (!failed) this.add(j.room, "notes", text, "notes/" + j.room);
        if (this.room(j.room).kind !== "sample") wake(this);
      } else if (j.kind === "listen") {
        if (failed)
          this.write(
            "UPDATE caption_sessions SET signal='error' WHERE room=?",
            j.room,
          );
        else if (
          text !== "-" &&
          text.length <= 120 &&
          Date.now() - j.created < 120000 &&
          !/[\r\n@<>]|https?:|www\.|(?:\d[ ().-]*){7}/iu.test(text) &&
          this.one(
            "SELECT 1 FROM rooms JOIN caption_sessions ON id=room WHERE id=? AND status='joined'",
            j.room,
          ) &&
          !this.one(
            "SELECT 1 FROM messages WHERE room=? AND role IN ('offer','skipped','approved') AND text=?",
            j.room,
            text,
          )
        )
          this.add(j.room, "offer", text, "offer/" + j.id);
      } else {
        const msg = this.add(
          j.room,
          failed
            ? "error"
            : j.kind === "draft"
              ? "draft"
              : j.kind === "research"
                ? "research"
                : "assistant",
          text,
          "reply/" + j.id,
        );
        if (!failed && j.kind === "chat" && Array.isArray(suggestions)) {
          for (const candidate of suggestions.slice(0, 8)) {
            if (
              typeof candidate?.title !== "string" ||
              !candidate.title.trim() ||
              candidate.title.length > 180
            )
              continue;
            const due =
              typeof candidate.due === "string" && isDate(candidate.due)
                ? candidate.due
                : "";
            this.write(
              "INSERT INTO suggestions VALUES(?,?,?,?,?)",
              uuid(),
              j.room,
              msg.lastInsertRowid,
              clean(candidate.title, 180),
              due,
            );
          }
        }
      }
      const authorized =
        j.kind === "draft" &&
        !failed &&
        this.one(
          "SELECT r.bot, r.owner FROM reply_jobs p JOIN rooms r ON r.id=p.room WHERE p.job=? AND p.room=? AND r.status='joined' AND r.owner=p.sender AND p.at BETWEEN ? AND ?",
          id,
          j.room,
          Date.now() - 180000,
          Date.now() + 5000,
        );
      this.write("DELETE FROM jobs WHERE id=?", id);
      return authorized || null;
    });
  }
}
