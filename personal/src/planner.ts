import {
  privateInput,
  chiefContext,
  inbox,
  remember,
  library,
  cancelWork,
  resumeWork,
  invalidateContext,
} from "./continuity";
import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import type { Mailbox } from "./sources";
import { clean, Problem } from "./domain";
import { holidaysAhead } from "./holidays";
import { findSensitiveText } from "@rakazo/core";

const NEVER_KEPT = new Set(["password", "api_key", "resident_number"]);
const minute = 60_000,
  day = 1440 * minute;
const dateInSeoul = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
});
export const planSchema = [
  "CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, title TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS followups(id TEXT PRIMARY KEY, title TEXT NOT NULL, at INTEGER NOT NULL, automatic INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS briefings(id TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS briefing_time ON briefings(at)",
  "CREATE TABLE IF NOT EXISTS mail_notices(source TEXT PRIMARY KEY, briefing TEXT NOT NULL UNIQUE REFERENCES briefings(id) ON DELETE CASCADE, created INTEGER NOT NULL)",
];

function storeSetting(db: Store, key: string, value: string) {
  db.write(
    "INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
    key,
    value,
  );
}
export function setting(db: Store, key: string) {
  return db.one("SELECT v FROM settings WHERE k=?", key)?.v ?? "";
}
export function addNote(
  db: Store,
  id: string,
  text: string,
  at: number,
  kind: string,
) {
  db.write(
    "INSERT OR IGNORE INTO briefings(id,text,at,kind) VALUES (?,?,?,?)",
    id,
    text,
    at,
    kind,
  );
}
function pending(db: Store) {
  return db.all("SELECT * FROM followups ORDER BY at");
}
export function dashboard(db: Store, now = Date.now()) {
  const today = dateInSeoul.format(now);
  return {
    today,
    ...inbox(db),
    nextCheck: Number(setting(db, "review")),
    enabled: setting(db, "proactive") !== "off",
    interests: setting(db, "interests"),
    goals: db.all("SELECT * FROM plans ORDER BY progress=100, created DESC"),
    holidays: holidaysAhead(today, 15),
    followups: pending(db),
    feed: db.all(
      "SELECT id,text,at,kind FROM briefings WHERE dismissed=0 ORDER BY at DESC LIMIT 24",
    ),
    tasks: db.tasks(),
    meetings: db.all(
      "SELECT id,title,status,created FROM rooms WHERE kind IN ('meet','upload') ORDER BY created DESC LIMIT 8",
    ),
    working: !!db.one("SELECT 1 FROM jobs WHERE kind='brief'"),
  };
}
function schedule(
  db: Store,
  title: unknown,
  at: unknown,
  now: number,
  automatic: boolean,
) {
  const label = clean(title, 150);
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < now + 15 * minute ||
    at > now + 30 * day
  )
    throw new Problem("15분 뒤부터 30일 안으로 시간을 정해 주세요.");
  const existing = pending(db);
  if (existing.length >= 10)
    throw new Problem("다시 확인할 주제는 10개까지 등록할 수 있어요.");
  if (existing.some((x) => x.title === label))
    throw new Problem("이미 확인할 예정인 주제예요.");
  db.write(
    "INSERT INTO followups VALUES(?,?,?,?)",
    randomUUID(),
    label,
    at,
    Number(automatic),
  );
}
export function wake(db: Store, now = Date.now()) {
  // As in the personal assistant's WakeQueue, count from the first event.
  if (!setting(db, "wake") && setting(db, "proactive") !== "off")
    storeSetting(db, "wake", String(now + 2000));
}
export function planAction(
  db: Store,
  b: Record<string, unknown>,
  now = Date.now(),
) {
  db.atomic(() => {
    switch (b.action) {
      case "memory": {
        if (db.one("select count(*) n from inputs where kind='memory'").n >= 16)
          throw new Problem("기억 16개를 먼저 정리해 주세요.");
        const text = clean(b.text, 500);
        if (findSensitiveText(text).some(({ kind }) => NEVER_KEPT.has(kind)))
          throw new Problem(
            "비밀번호, API 키, 주민번호는 기억에 저장하지 않아요. 앱의 보관함에 넣어 주세요.",
          );
        remember(
          db,
          randomUUID(),
          "memory",
          "내가 남긴 기억",
          text,
          now,
        );
        wake(db, now);
        break;
      }
      case "forget": {
        const id = clean(b.id);
        if (db.one("SELECT kind FROM inputs WHERE id=?", id)?.kind === "mail")
          storeSetting(db, "mailOmit/" + id, String(now));
        if (db.write("DELETE FROM inputs WHERE id=?", id).changes)
          invalidateContext(db);
        break;
      }
      case "deleteItem":
        if (db.write("DELETE FROM library WHERE id=?", clean(b.id)).changes)
          invalidateContext(db);
        break;
      case "linkChief":
        if (typeof b.enabled !== "boolean")
          throw new Problem("연결 여부를 선택해 주세요.");
        storeSetting(db, "linkChief", b.enabled ? "on" : "off");
        break;
      case "stopWork":
        cancelWork(db, clean(b.id));
        break;
      case "resumeWork":
        resumeWork(db, clean(b.id));
        break;
      case "prepare": {
        const topic = clean(b.text, 350);
        if (
          db.one(
            "SELECT 1 FROM jobs WHERE kind='prepare' AND json_extract(request,'$.topic')=?",
            topic,
          )
        )
          throw new Problem("이미 준비하고 있어요.");
        db.enqueue(
          "home",
          "prepare",
          JSON.stringify({ topic, context: chiefContext(db) }),
        );
        break;
      }
      case "newsTopic": {
        const topic =
          typeof b.text === "string" && b.text.trim() ? clean(b.text, 90) : "";
        if (/@|https?:|(?:\d[ -]?){7}/i.test(topic))
          throw new Problem("개인 정보 없이 공개 검색 주제만 입력하세요.");
        if (topic === setting(db, "newsTopic") && topic)
          throw new Problem("이미 확인 중인 주제예요.");
        for (const j of db.all("SELECT id FROM jobs WHERE kind='news'"))
          cancelWork(db, j.id);
        storeSetting(db, "newsTopic", topic);
        if (topic) db.enqueue("home", "news", topic);
        break;
      }
      case "goal":
        if (db.one("SELECT count(*) n FROM plans").n >= 50)
          throw new Problem("목표는 50개까지 만들 수 있어요.");
        db.write(
          "INSERT INTO plans(id,title,created) VALUES(?,?,?)",
          randomUUID(),
          clean(b.text, 120),
          now,
        );
        wake(db, now);
        break;
      case "progress":
        if (
          typeof b.value !== "number" ||
          !Number.isInteger(b.value) ||
          b.value < 0 ||
          b.value > 100
        )
          throw new Problem("진행률을 확인해 주세요.");
        if (
          !db.write(
            "UPDATE plans SET progress=? WHERE id=?",
            b.value,
            clean(b.id),
          ).changes
        )
          throw new Problem("목표를 찾을 수 없어요.");
        wake(db, now);
        break;
      case "removeGoal":
        db.write("DELETE FROM plans WHERE id=?", clean(b.id));
        break;
      case "later":
        schedule(db, b.text, b.at, now, false);
        break;
      case "cancelLater":
        db.write("DELETE FROM followups WHERE id=?", clean(b.id));
        break;
      case "hide":
        db.write("UPDATE briefings SET dismissed=1 WHERE id=?", clean(b.id));
        break;
      case "preferences": {
        if (typeof b.enabled !== "boolean" || typeof b.text !== "string")
          throw new Problem("확인 설정을 다시 선택해 주세요.");
        const interest = b.text.trim() ? clean(b.text, 500) : "";
        storeSetting(db, "interests", interest);
        storeSetting(db, "proactive", b.enabled ? "on" : "off");
        if (!b.enabled) {
          db.write("DELETE FROM followups WHERE automatic=1");
          db.write("DELETE FROM mail_notices");
          for (const j of db.all(
            "SELECT id FROM jobs WHERE kind IN ('brief','news') OR (kind='prepare' AND json_extract(request,'$.recovery')=1)",
          ))
            cancelWork(db, j.id);
          for (const key of ["wake", "scheduled", "due"])
            storeSetting(db, key, "");
        } else wake(db, now);
        break;
      }
      default:
        throw new Problem("요청한 작업을 찾지 못했어요.");
    }
  });
}

// A scheduled briefing must see this round's inbox snapshot. While the bounded
// read is in flight the review stays due, so overlapping ticks cannot race it.
export async function reviewWithMail(
  db: Store,
  mailbox: Pick<Mailbox, "status" | "check">,
  now = Date.now(),
) {
  const scheduled = Number(setting(db, "review")) <= now;
  if (scheduled && setting(db, "proactive") !== "off") {
    const status = mailbox.status();
    if (status.busy) return false;
    if (status.connected) {
      // Mailbox records its own errors. A failed refresh must not block other reminders.
      await mailbox.check().catch(() => {});
    }
  }
  const reviewed = db.review(new Date(now));
  return runPlanner(db, scheduled, now) || reviewed || scheduled;
}

// This runs only in the owner's private store. It has no messaging or external action tools.
export function runPlanner(db: Store, periodic: boolean, now = Date.now()) {
  const due = db.all("SELECT * FROM followups WHERE at<=? ORDER BY at", now);
  const enabled = setting(db, "proactive") !== "off";
  const signal = Number(setting(db, "wake"));
  const awake = signal > 0 && signal <= now;
  if (!due.length && !awake && !periodic) return false;
  return db.atomic(() => {
    for (const row of due) {
      addNote(db, row.id, row.title, now, "reminder");
      db.add(
        "home",
        "assistant",
        "다시 확인할 시간이에요. " + row.title,
        "reminder/" + row.id,
      );
      db.write("DELETE FROM followups WHERE id=?", row.id);
    }
    if (!enabled) return !!due.length;
    if (periodic) {
      storeSetting(db, "scheduled", "1");
      const topic = setting(db, "newsTopic");
      if (
        topic &&
        !db.one("SELECT 1 FROM jobs WHERE kind='news'") &&
        db.one("SELECT count(*) n FROM jobs").n < 22
      )
        db.enqueue("home", "news", topic);
    }
    if (due.length)
      storeSetting(
        db,
        "due",
        JSON.stringify(
          [
            ...JSON.parse(setting(db, "due") || "[]"),
            ...due.map((r) => r.title),
          ].slice(-10),
        ),
      );
    const automatic = setting(db, "scheduled") === "1";
    const revisit = setting(db, "due");
    const last = Number(setting(db, "lastWake"));
    const busy =
      db.one("SELECT 1 FROM jobs WHERE kind='brief'") ||
      db.one("SELECT count(*) n FROM jobs").n >= 24;
    if (busy || (!automatic && !revisit && last && last + 15 * minute > now)) {
      storeSetting(
        db,
        "wake",
        String(busy ? now + minute : last + 15 * minute),
      );
      return !!due.length;
    }
    storeSetting(db, "wake", "");
    storeSetting(db, "scheduled", "");
    storeSetting(db, "due", "");
    const current = dashboard(db, now);
    const tasks = current.tasks.filter((t) => !t.done).slice(0, 15);
    const goals = current.goals.filter((g) => g.progress < 100).slice(0, 10);
    const notes = db.all(
      "SELECT r.title,substr(m.text,1,1300) summary FROM rooms r JOIN messages m ON m.room=r.id WHERE m.role='notes' AND r.kind IN ('meet','upload') AND m.at>=? ORDER BY m.at DESC LIMIT 3",
      now - 7 * day,
    );
    const recent = db
      .all(
        "SELECT role,substr(text,1,400) text FROM messages WHERE room='home' AND at>=? ORDER BY id DESC LIMIT 8",
        now - 7 * day,
      )
      .reverse();
    const combined = privateInput(db);
    const previous = db.all(
      "SELECT text,kind,dismissed FROM briefings WHERE at>=? ORDER BY at DESC LIMIT 12",
      now - 30 * day,
    );
    db.write("DELETE FROM mail_notices WHERE created<?", now - 30 * day);
    db.write("DELETE FROM briefings WHERE at<?", now - 90 * day);
    if (
      !revisit &&
      !combined.work.length &&
      !combined.conversations.length &&
      !combined.updates.length &&
      !combined.saved.length &&
      !tasks.length &&
      !goals.length &&
      !notes.length &&
      !current.interests &&
      !recent.some((x) => x.role === "user")
    )
      return !!due.length;
    const input = {
      now: new Date(now).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }),
      today: current.today,
      ...combined,
      goals,
      tasks,
      notes,
      recent,
      previous,
      holidays: current.holidays,
      interests: current.interests,
      upcoming: current.followups,
      review: revisit ? JSON.parse(revisit) : [],
    };
    storeSetting(db, "lastWake", String(now));
    db.enqueue("home", "brief", JSON.stringify(input));
    return true;
  });
}
// Notification transport exposes only an opaque id. Reopening the app reads
// the authenticated assistant feed. A disconnected or forgotten mailbox goes silent.
export function mailNotice(db: Store, now = Date.now()): string | null {
  if (setting(db, "proactive") === "off") return null;
  return (
    db.one(
      "SELECT n.briefing id FROM (SELECT * FROM mail_notices ORDER BY created DESC, rowid DESC LIMIT 1) n JOIN briefings b ON b.id=n.briefing JOIN inputs i ON i.id=n.source WHERE i.kind='mail' AND b.dismissed=0 AND n.created>=?",
      now - day,
    )?.id ?? null
  );
}

function recordMailNotice(
  db: Store,
  job: { id: string; request: string },
  selection: unknown,
  now: number,
) {
  if (
    typeof selection !== "number" ||
    !Number.isSafeInteger(selection) ||
    selection < 1 ||
    selection > 18
  )
    return;
  const input = JSON.parse(job.request).updates?.[selection - 1];
  if (
    input?.kind !== "mail" ||
    typeof input.label !== "string" ||
    typeof input.body !== "string"
  )
    return;
  const row = db.one(
    "SELECT id FROM inputs WHERE kind='mail' AND label=? AND substr(body,1,700)=? AND at>=? ORDER BY at DESC LIMIT 1",
    input.label,
    input.body,
    now - day,
  );
  if (!row) return;
  db.write(
    "INSERT OR IGNORE INTO mail_notices VALUES (?,?,?)",
    row.id,
    job.id,
    now,
  );
}

export function saveBrief(
  db: Store,
  job: { id: string; request: string },
  text: string,
  failed: boolean,
  now = Date.now(),
) {
  if (setting(db, "proactive") === "off") return;
  let result;
  try {
    if (!failed) result = JSON.parse(text);
  } catch {}
  if (!result || typeof result.note !== "string" || result.note.length > 650) {
    addNote(
      db,
      "retry/" + dateInSeoul.format(now),
      "자동 확인을 마치지 못했어요. 다음 확인 때 다시 살펴볼게요.",
      now,
      "error",
    );
    return;
  }
  for (const [kind, title, content] of [
    ["idea", result.ideaTitle, result.idea],
    ["draft", result.title, result.document],
  ]) {
    if (
      typeof title === "string" &&
      typeof content === "string" &&
      title.trim() &&
      content.trim().length >= 15
    ) {
      try {
        library(db, kind, title, content, kind + "/" + job.id, now);
      } catch (e) {
        if (!(e instanceof Problem)) throw e;
      }
    }
  }
  const line = result.note.trim();
  if (
    line &&
    !db.one(
      "SELECT 1 FROM briefings WHERE text=? AND at>?",
      line,
      now - 30 * day,
    )
  ) {
    const value = clean(line, 650);
    addNote(db, job.id, value, now, "suggestion");
    recordMailNotice(db, job, result.importantMail, now);
    db.add("home", "assistant", value, "brief/" + job.id);
  }
  if (
    !JSON.parse(job.request).review.length &&
    typeof result.later === "string" &&
    result.later.trim() &&
    Number.isInteger(result.minutes)
  ) {
    try {
      schedule(db, result.later, now + result.minutes * minute, now, true);
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
    }
  }
}
