import {
  coreInput,
  privateInput,
  chiefContext,
  inbox,
  remember,
  library,
  cancelWork,
  dropTrips,
  resumeWork,
  invalidateContext,
  recoverFailed,
} from "./continuity";
import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import { activity } from "./activity";
import { birthdays, birthdaySchema, saveBirthdays } from "./birthdays";
import { without } from "./card-only";
import { answerAsk } from "./meeting-asks";
import { meetingMail, triedMeetingMail } from "./meeting-prep";
import type { Mailbox } from "./sources";
import { clean, Problem } from "./domain";
import type { WholeDay } from "./google-calendar";
import { holidaysAhead } from "./holidays";
import {
  countTalk,
  frequency,
  frequencySchema,
  quietEnd,
  setFrequency,
  talksLeft,
  today,
} from "./frequency";
import {
  briefedAt,
  finishMorning,
  mailRead,
  morningDue,
  morningHour,
  morningWaits,
  saveMorning,
  setMorningHour,
  startMorning,
} from "./morning";
import { hidePayment, payments, paymentSchema } from "./payments";
import { setting, storeSetting, wake } from "./settings";
import { moveNudge, nudgeList } from "./nudges";
import { movePromise, promiseList, type SentRow } from "./promises";
import { sentAsk } from "./unanswered";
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
  // 중요 메일도 제안으로 저장하던 때의 카드. 그대로 두면 메일 연결을 해제한 뒤 제안으로 다시 울린다.
  "UPDATE briefings SET kind='mail' WHERE kind='suggestion' AND id IN (SELECT briefing FROM mail_notices)",
  ...frequencySchema,
  ...paymentSchema,
  ...birthdaySchema,
];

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
/** 다시 볼 주제의 제목. due는 비서가 정한 것, userDue는 사용자가 정한 것이다. */
function topics(db: Store, key: "due" | "userDue"): string[] {
  return JSON.parse(setting(db, key) || "[]");
}
function addTopics(db: Store, key: "due" | "userDue", titles: string[]) {
  const all = [...topics(db, key), ...titles].slice(-10);
  if (titles.length) storeSetting(db, key, JSON.stringify(all));
}
function pending(db: Store) {
  return db.all("SELECT * FROM followups ORDER BY at");
}
export function dashboard(db: Store, now = Date.now()) {
  const { date } = today(db, now);
  return {
    today: date,
    ...inbox(db),
    nextCheck: Number(setting(db, "review")),
    enabled: setting(db, "proactive") !== "off",
    interests: setting(db, "interests"),
    frequency: frequency(db),
    morning: morningHour(db),
    payments: payments(db, now),
    birthdays: birthdays(db),
    promises: promiseList(db, now),
    nudges: nudgeList(db, now),
    goals: db.all("SELECT * FROM plans ORDER BY progress=100, created DESC"),
    holidays: holidaysAhead(date, 15),
    followups: pending(db),
    feed: db.all(
      // ask는 참가할지 물은 회의의 상태이고, link는 그 회의의 주소다. 다른 카드에는 null이다.
      "SELECT b.id,b.text,b.at,b.kind,a.state ask,a.link FROM briefings b LEFT JOIN meeting_asks a ON a.id=b.id AND (a.state!='asked' OR a.at>?) WHERE b.dismissed=0 ORDER BY b.at DESC LIMIT 24",
      now,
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
      case "attend":
        answerAsk(db, b.id, b.to, now);
        break;
      case "hidePayment":
        hidePayment(db, b.id, b.hidden, now);
        break;
      case "birthdays":
        saveBirthdays(db, b, now);
        break;
      case "promise":
        movePromise(db, b.id, b.to, now);
        break;
      case "nudge":
        moveNudge(db, b.id, b.to, now);
        break;
      case "frequency":
        setFrequency(db, b.value, now);
        break;
      case "morning":
        setMorningHour(db, b.value);
        break;
      case "preferences": {
        // 관심사만 바꿀 때는 꺼 둔 채 직접 시작한 소식 검색을 멈추지 않는다.
        const turnedOff = b.enabled === false;
        // 하나만 보내면 다른 하나는 지금 값 그대로 둔다. 그사이 다른 기기에서 바꾼 것을 덮지 않는다.
        if (b.enabled !== undefined || b.text !== undefined)
          b = {
            enabled: setting(db, "proactive") !== "off",
            text: setting(db, "interests"),
            ...b,
          };
        if (typeof b.enabled !== "boolean" || typeof b.text !== "string")
          throw new Problem("확인 설정을 다시 선택해 주세요.");
        const interest = b.text.trim() ? clean(b.text, 500) : "";
        storeSetting(db, "interests", interest);
        storeSetting(db, "proactive", b.enabled ? "on" : "off");
        if (turnedOff) {
          db.write("DELETE FROM followups WHERE automatic=1");
          db.write("DELETE FROM mail_notices");
          dropTrips(db);
          for (const j of db.all(
            "SELECT id FROM jobs WHERE kind IN ('brief','news') OR (kind='prepare' AND json_extract(request,'$.recovery')=1)",
          ))
            cancelWork(db, j.id);
          for (const key of ["wake", "scheduled", "due", "userDue", "prepMail"])
            storeSetting(db, key, "");
        } else if (b.enabled) wake(db, now);
        break;
      }
      default:
        throw new Problem("요청한 작업을 찾지 못했어요.");
    }
  });
}

// A scheduled briefing must see this round's inbox snapshot. While the bounded
// read is in flight the review stays due, so overlapping ticks cannot race it.
// 아침 브리핑도 새 메일을 읽고 시작하고, 달력을 읽는 동안에는 다른 확인을 멈춘다.
const readingCalendar = new WeakSet<Store>();
export async function reviewWithMail(
  db: Store,
  mailbox: Pick<Mailbox, "status" | "check" | "version">,
  now = Date.now(),
  calendar?: WholeDay,
) {
  if (readingCalendar.has(db)) return false;
  const recovering = recoverFailed(db, now);
  const scheduled =
    Number(setting(db, "review")) <= now && !morningWaits(db, now);
  const morning = calendar && morningDue(db, now);
  const { version } = mailbox;
  let mails: SentRow[] = [];
  const meeting = meetingMail(db);
  const routine = scheduled && setting(db, "proactive") !== "off";
  if (morning || meeting || routine) {
    const status = mailbox.status();
    if (status.busy) return recovering;
    if (status.connected) {
      // Mailbox records its own errors. A failed refresh must not block other reminders.
      const sent = morning ? sentAsk(db, now) : undefined;
      mails = await mailbox.check({}, sent).catch(() => []);
    }
    if (meeting) triedMeetingMail(db);
  }
  if (morning) {
    readingCalendar.add(db);
    const day = await calendar(
      morning.at(0),
      morning.at(24),
      morning.zone,
    ).finally(() => readingCalendar.delete(db));
    // 부른 쪽도 본체를 읽고 왔다. 그사이 일정이 끝났거나, 정오가 지났거나, 브리핑이나 메일 연결을 껐을 수 있다.
    now = Date.now();
    if (version !== mailbox.version) mails = [];
    if (morningDue(db, now))
      startMorning(db, morning.date, day, now, mails);
  }
  const briefed = !!morning || finishMorning(db, now);
  // 브리핑에 실을 할 일을 먼저 말하지 않도록 정기 확인은 브리핑이 나간 뒤에 한다. 정해 둔 알림은 제때 보낸다.
  const periodic = scheduled && !morningWaits(db, now);
  const reviewed = periodic && db.review(new Date(now));
  const planned = runPlanner(db, periodic, now);
  return planned || reviewed || periodic || briefed || recovering;
}

// This runs only in the owner's private store. It has no messaging or external action tools.
export function runPlanner(db: Store, periodic: boolean, now = Date.now()) {
  const due = db.all("SELECT * FROM followups WHERE at<=? ORDER BY at", now);
  const enabled = setting(db, "proactive") !== "off";
  const signal = Number(setting(db, "wake"));
  const awake = signal > 0 && signal <= now;
  if (!due.length && !awake && !periodic) return false;
  return db.atomic(() => {
    const quiet = quietEnd(db, new Date(now));
    for (const row of due) {
      // 비서가 정한 주제는 알림과 그 내용을 둘 다 말할 수 있을 때만 알림을 따로 보낸다.
      if (!row.automatic || (!quiet && talksLeft(db, now) > 1)) {
        addNote(db, row.id, row.title, now, "reminder");
        db.add(
          "home",
          "assistant",
          "다시 확인할 시간이에요. " + row.title,
          "reminder/" + row.id,
        );
        if (row.automatic) countTalk(db, now);
      }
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
    for (const row of due)
      addTopics(db, row.automatic ? "due" : "userDue", [row.title]);
    const last = Number(setting(db, "lastWake"));
    // 아침 브리핑 바로 뒤의 정기 확인은 같은 말을 하기 쉬워 다른 확인처럼 간격을 지킨다.
    const automatic =
      setting(db, "scheduled") === "1" && last !== briefedAt(db);
    const newMail = db.one(
      "SELECT count(*) n FROM inputs WHERE kind='mail' AND at>?",
      mailRead(db, last),
    ).n;
    // 상한과 방해 금지는 모델을 부르기 전에 본다. 사용자가 정한 주제와 새 메일만 그래도 살핀다.
    const open = !quiet && talksLeft(db, now) > 0;
    const mine = topics(db, "userDue");
    const held = newMail ? "mail" : null;
    const reason = mine.length ? "asked" : open ? "news" : held;
    // 사용자가 정한 주제의 답은 세지 않고 방해 금지에도 보이므로, 비서가 정한 주제는 섞지 않고 이어서 본다.
    const own = open ? topics(db, "due") : [];
    const review = mine.length ? mine : own;
    const resume = quiet ? String(quiet.getTime()) : "";
    if (!reason) {
      // 그사이 온 소식은 inputs와 due에 남아 다음 날 첫 확인이나 방해 금지가 끝난 뒤에 읽는다.
      storeSetting(db, "wake", resume);
      if (!quiet) storeSetting(db, "scheduled", "");
      return !!due.length;
    }
    const gap = newMail ? 15 * minute : frequency(db).gap;
    const busy =
      db.one("SELECT 1 FROM jobs WHERE kind='brief'") ||
      db.one("SELECT count(*) n FROM jobs").n >= 24;
    if (busy || (!automatic && !review.length && last && last + gap > now)) {
      storeSetting(db, "wake", String(busy ? now + minute : last + gap));
      return !!due.length;
    }
    const next = own.length && review !== own ? String(now + minute) : "";
    storeSetting(db, "wake", resume || next);
    // 방해 금지에 사용자의 주제나 메일을 살펴도, 끝난 뒤의 확인은 그대로 남긴다.
    if (!quiet) storeSetting(db, "scheduled", "");
    storeSetting(db, "userDue", "");
    if (own.length && review === own) storeSetting(db, "due", "");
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
    // 메일만 보는 확인도 lastWake를 앞당기므로 그 전에 적는다. 옛 자료는 마지막 확인까지 읽은 것으로 친다.
    if (!setting(db, "read")) storeSetting(db, "read", String(last));
    const { newest, unread } = db.one(
      "SELECT max(at) newest, sum(at>?) unread FROM inputs WHERE kind!='memory'",
      Number(setting(db, "read")),
    );
    const core = coreInput(activity(db));
    const combined = privateInput(db, unread ?? 0);
    const previous = db
      .all(
        "SELECT text,kind,dismissed FROM briefings WHERE at>=? ORDER BY at DESC LIMIT 12",
        now - 30 * day,
      )
      .map((card) => ({ ...card, text: without(card.text) }));
    db.write("DELETE FROM mail_notices WHERE created<?", now - 30 * day);
    db.write("DELETE FROM briefings WHERE at<?", now - 90 * day);
    if (
      !review.length &&
      !core.work.length &&
      !core.conversations.length &&
      !combined.updates.length &&
      !combined.saved.length &&
      !tasks.length &&
      !goals.length &&
      !notes.length &&
      !current.interests &&
      !recent.some((x) => x.role === "user")
    )
      return !!due.length;
    const seoul = dateInSeoul.format(now);
    const basis = {
      reason,
      now: new Date(now).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }),
      today: seoul,
      previous,
    };
    const mail = combined.updates.filter((u) => u.kind === "mail");
    const input = {
      ...basis,
      ...combined,
      goals,
      tasks,
      notes,
      recent,
      holidays: holidaysAhead(seoul, 15),
      interests: current.interests,
      upcoming: current.followups,
      review,
    };
    // 확인하는 동안 받은 메일은 now보다 늦게 적힌다. 이번에 읽은 것까지로 친다.
    storeSetting(db, "lastWake", String(Math.max(now, newest)));
    db.enqueue(
      "home",
      "brief",
      JSON.stringify(
        reason === "mail"
          ? { ...basis, updates: mail.slice(0, newMail), review }
          : input,
      ),
    );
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

/** 모델이 고른 중요 메일. 메일이 아니거나 이미 알린 것이면 없다. */
function importantMail(
  db: Store,
  updates: any[] | undefined,
  selection: unknown,
  now: number,
): string | undefined {
  if (typeof selection !== "number") return;
  const input = updates?.[selection - 1];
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
  if (row && !db.one("SELECT 1 FROM mail_notices WHERE source=?", row.id))
    return row.id;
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
  const request = JSON.parse(job.request);
  if (request.reason === "morning")
    return saveMorning(db, request, result, now);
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
  const { reason, updates, review } = request;
  const line = result.note.trim();
  const mail = line && importantMail(db, updates, result.importantMail, now);
  const free = mail || reason === "asked";
  // 답을 기다리는 사이에 단계를 낮췄거나 방해 금지가 시작됐을 수 있어 다시 본다.
  const quiet = quietEnd(db, new Date(now));
  if (!free && (quiet || reason === "mail" || !talksLeft(db, now))) {
    // 못 한 말의 소식은 읽지 않은 것으로, 주제는 다시 볼 것으로 두고, 방해 금지가 끝나면 바로 다시 본다.
    addTopics(db, "due", review);
    if (quiet && reason !== "mail") {
      // 답을 기다리는 사이 온, 사용자가 정한 주제의 확인은 미루지 않는다.
      const wake = Number(setting(db, "wake")) || Infinity;
      storeSetting(db, "wake", String(Math.min(wake, quiet.getTime())));
      storeSetting(db, "scheduled", "1");
    }
    return;
  }
  if (reason === "news") storeSetting(db, "read", setting(db, "lastWake"));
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
  if (
    line &&
    !db.one(
      "SELECT 1 FROM briefings WHERE text=? AND at>?",
      line,
      now - 30 * day,
    )
  ) {
    const value = clean(line, 650);
    addNote(db, job.id, value, now, mail ? "mail" : "suggestion");
    if (mail)
      db.write("INSERT INTO mail_notices VALUES (?,?,?)", mail, job.id, now);
    if (!free) countTalk(db, now);
    db.add("home", "assistant", value, "brief/" + job.id);
  }
  if (
    !review.length &&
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
