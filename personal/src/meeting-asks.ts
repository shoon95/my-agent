import { randomUUID } from "node:crypto";
import { joinGrace, type Upcoming } from "./activity";
import { clean, meetLink, Problem } from "./domain";
import { countTalk, mayTell, today } from "./frequency";
import { fromGoogle, type Meetings } from "./google-calendar";
import { eventId, readEvent } from "./meeting-prep";
import { short } from "./morning";
import type { Store } from "./store";

const minute = 60_000;
/** 시작하기 이만큼 전부터 참가할지 묻는다. */
export const askLead = 10 * minute;

/**
 * 참가할지 물은 회의. asked에서 시작하고, 사용자가 누르면 approved나 skipped가 된다. 참가 요청은 approved를
 * joining으로 바꾼 쪽만 한 번 보내고, 접수된 것을 확인하면 done이 된다. 나머지는 끝난 상태이고, 끝나면 주소를 지운다.
 */
type State =
  | "asked"
  | "approved"
  | "joining"
  | "done"
  | "failed"
  | "skipped"
  | "expired"
  | "withdrawn";
type Ask = {
  id: string;
  key: string;
  event: string;
  title: string;
  at: number;
  link: string;
  state: State;
  room: string | null;
};
// id는 briefings의 카드 번호와 같다. key는 주소와 시각이 같으면 같고, event는 달력에서 읽은 일정의 번호다.
// room은 참가를 요청한 회의 기록이다.
export const askSchema = [
  "CREATE TABLE IF NOT EXISTS meeting_asks(id TEXT PRIMARY KEY,key TEXT NOT NULL,event TEXT NOT NULL,title TEXT NOT NULL,at INTEGER NOT NULL,link TEXT NOT NULL,state TEXT NOT NULL,room TEXT)",
];

const written =
  /(?:https?:\/\/|(?<![\p{L}\p{N}.@/_-]))(meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3})(?![a-z0-9_-])/giu;
const links = (text: unknown) =>
  typeof text === "string"
    ? new Set(
        Array.from(text.matchAll(written), ([, link]) =>
          meetLink("https://" + link),
        ),
      )
    : new Set<string>();

/** 일정에 적힌 Meet 주소. 장소를 먼저 보고, 어느 회의인지 하나로 정해지지 않으면 없다. */
export function eventLink({ values, placeIsText }: Upcoming) {
  const { location, notes } = JSON.parse(values ?? "{}");
  const place = links(placeIsText ? location : null);
  const found = place.size ? place : links(notes);
  return found.size === 1 ? [...found][0] : null;
}

const isGoogle = ({ event }: Pick<Ask, "event">) =>
  event.startsWith(fromGoogle);
/**
 * 어느 일정인지 적는 번호. 구글 일정이면 "google/연결 id/revision/일정/달력"이다. 연결이 바뀌었는지 볼 수 있고, 시각은
 * 넣지 않아 옮긴 일정도 알아본다.
 */
function numbered(event: Upcoming) {
  if (!event.id.startsWith(fromGoogle)) return eventId(event);
  const [, connection, revision, calendar, id] = event.id.split("/");
  const hashed = [id, calendar].map((id) => eventId({ id, at: 0 }));
  return fromGoogle + [connection, revision, ...hashed].join("/");
}
/** 한 계정의 두 달력에 있는 같은 일정은 사본이라, 달력을 빼고 견준다. */
const copies = (a: string, b: string) =>
  a.split("/").slice(0, 4).join() === b.split("/").slice(0, 4).join();

/** 주소와 시각이 같으면 같은 회의다. 두 일정에 함께 적혀 있어도 한 번만 묻고, 어느 쪽이든 바뀌면 새로 묻는다. */
const askable = (event: Upcoming) => {
  const link = eventLink(event);
  return link
    ? readEvent(event).map(({ at, title }) => ({
        key: eventId({ ...event, id: "attend/" + link }),
        ...{ event: numbered(event), at, title, link },
      }))
    : [];
};

/** 달력에 물었던 그 일정이 그대로 있는지. 주소와 시각이 같은 다른 일정은 승인을 이어받지 않는다. 글을 풀지 못했거나 구글을 다 읽지 못했으면 모르므로 undefined다. */
function kept(ask: Ask, own: Upcoming[], google?: Meetings) {
  const connection = ask.event.split("/").slice(1, 3).join("/");
  if (isGoogle(ask) && google && !google.connections.includes(connection))
    return false;
  const events = isGoogle(ask) ? (google?.events ?? []) : own;
  const intact = (event: Upcoming) =>
    askable(event).some(({ key }) => key === ask.key);
  // 승인한 그 일정을 읽었으면 그것으로 정하고, 읽지 못했을 때만 사본을 본다.
  const seen = events.filter((e) => numbered(e) === ask.event);
  if (seen.some(intact)) return true;
  if (seen.length)
    return seen.some(({ values }) => values === null) ? undefined : false;
  if (events.some((e) => copies(numbered(e), ask.event) && intact(e)))
    return true;
  return isGoogle(ask) && (google?.unsure ?? true) ? undefined : false;
}

function finish(db: Store, id: string, from: State, to: State) {
  return !!db.write(
    "UPDATE meeting_asks SET state=?,link='' WHERE id=? AND state=?",
    ...[to, id, from],
  ).changes;
}
const hide = (db: Store, id: string) =>
  db.write("UPDATE briefings SET dismissed=1 WHERE id=?", id);
const clock = (db: Store, at: number) =>
  new Date(at).toLocaleTimeString("ko-KR", {
    timeZone: today(db, at).zone,
    timeStyle: "short",
  });

/** 승인했는데 들어가지 못한 까닭을 카드와 비서 대화에 남긴다. */
function fail(db: Store, ask: Ask, from: State, reason: string) {
  return db.atomic(() => {
    if (!finish(db, ask.id, from, "failed")) return false;
    const text = `${clock(db, ask.at)} ${short(ask.title)}에 들어가지 못했어요. ${reason}`;
    db.write(
      "UPDATE briefings SET text=?,dismissed=0 WHERE id=?",
      text,
      ask.id,
    );
    db.add("home", "assistant", text, "attend/" + ask.id);
    return true;
  });
}

/**
 * 방금 읽은 달력으로 묻는다. 답하지 않은 채 시작한 회의와, 일정이 없어지거나 시각이나 주소가 바뀐 회의는 거둔다.
 * 달력을 읽지 못했으면 upcoming이 없고, 그때는 거두지 않는다. 글을 풀지 못한 일정과 읽지 못한 구글 일정도 그대로 둔다. 본체 달력에도 있는 회의는 본체 일정으로 묻는다.
 */
export function askMeetings(
  db: Store,
  upcoming: Upcoming[] | undefined,
  google?: Meetings,
  now = Date.now(),
) {
  return db.atomic(() => {
    let changed = false;
    const end = (ask: Ask, to: State) => {
      changed = finish(db, ask.id, ask.state, to) || changed;
      hide(db, ask.id);
    };
    const old = now - 7 * 1440 * minute;
    db.write("DELETE FROM meeting_asks WHERE at<?", old);
    db.write("DELETE FROM briefings WHERE kind='attend' AND at<?", old);
    for (const ask of db.all(
      "SELECT * FROM meeting_asks WHERE state='asked' AND at<=?",
      now,
    ))
      end(ask, "expired");
    if (!upcoming) return changed;
    for (const ask of db.all(
      "SELECT * FROM meeting_asks WHERE state IN ('asked','approved') AND at>?",
      now,
    ))
      if (kept(ask, upcoming, google) === false) end(ask, "withdrawn");
    for (const { key, event, at, title, link } of [
      ...upcoming,
      ...(google?.events ?? []),
    ].flatMap(askable)) {
      if (at <= now || at > now + askLead || !mayTell(db, "attend", now))
        continue;
      // 거둔 회의가 원래대로 돌아오면 새 번호로 다시 묻는다. 옛 카드의 답은 새 질문에 쓰이지 않는다.
      if (
        db.one(
          "SELECT 1 FROM meeting_asks WHERE key=? AND state!='withdrawn'",
          key,
        )
      )
        continue;
      const id = randomUUID();
      db.write(
        "INSERT INTO meeting_asks VALUES(?,?,?,?,?,?,'asked',NULL)",
        ...[id, key, event, title, at, link],
      );
      const text = `${clock(db, at)} ${short(title)}에 들어갈까요?`;
      db.write(
        "INSERT INTO briefings(id,text,at,kind) VALUES(?,?,?,'attend')",
        ...[id, text, now],
      );
      countTalk(db, now);
      changed = true;
    }
    return changed;
  });
}

/** 카드의 버튼. 참가(join)는 시작하기 전에만 되고, 승인한 뒤에는 참가를 요청하기 전까지 그만둘(skip) 수 있다. */
export function answerAsk(db: Store, id: unknown, to: unknown, now: number) {
  const ask: Ask | undefined = db.one(
    "SELECT * FROM meeting_asks WHERE id=?",
    clean(id),
  );
  if (!ask || (to !== "join" && to !== "skip"))
    throw new Problem("그 회의를 찾지 못했어요. 화면을 다시 열어 주세요.");
  if (to === "join" && ask.state === "approved") return;
  if (to === "skip" && ask.state === "skipped") return;
  const open = ask.state === "asked" && ask.at > now;
  if (!open && !(to === "skip" && ask.state === "approved"))
    throw new Problem(
      "이미 시작했거나 바뀐 회의예요. 지금 들어가려면 비서에게 Meet 링크를 보내 주세요.",
    );
  if (to === "join")
    db.write("UPDATE meeting_asks SET state='approved' WHERE id=?", ask.id);
  else {
    finish(db, ask.id, ask.state, "skipped");
    hide(db, ask.id);
  }
}

/** 지금 들어가 있는 회의의 주소와 상태. */
type Current = { room: string; link: string | null; leaving: boolean };
/**
 * 직접 들어갔으면 그 기록을 승인한 회의에 잇는다. 묻기 시작한 뒤에 들어간 것은 벌써 나갔어도 치고, 그 전부터 있던 것은
 * 앞 회의일 수 있어 나가는 중이면 치지 않는다. 다른 질문으로 들어간 기록도 그렇다. 결과는 직접 요청했을 때처럼 settleJoined가 확인한다.
 */
function adopt(db: Store, ask: Ask, current?: Current) {
  const own = db.one(
    "SELECT r.id FROM rooms r JOIN meeting_links l ON l.room=r.id WHERE l.link=? AND r.created>=? AND r.status!='failed' AND r.id NOT IN (SELECT room FROM meeting_asks WHERE room IS NOT NULL) ORDER BY r.created DESC LIMIT 1",
    ...[ask.link, ask.at - askLead],
  );
  const inside = current && !current.leaving && current.link === ask.link;
  const room = own?.id ?? (inside ? current.room : null);
  if (!room) return false;
  db.write(
    "UPDATE meeting_asks SET state='joining',room=? WHERE id=? AND state='approved'",
    ...[room, ask.id],
  );
  settleJoined(db);
  return true;
}
/** 회의에서 나와 주소를 지우기 전에, 시작한 뒤까지 직접 들어가 있던 기록을 승인한 회의에 잇는다. */
export const adoptLeft = (db: Store, room: string) =>
  db.write(
    "UPDATE meeting_asks SET state='joining',room=r.id FROM rooms r JOIN meeting_links l ON l.room=r.id WHERE r.id=? AND r.status!='failed' AND meeting_asks.state='approved' AND meeting_asks.link=l.link AND meeting_asks.at<=? AND r.created>=meeting_asks.at-? AND NOT EXISTS (SELECT 1 FROM meeting_asks o WHERE o.room=r.id)",
    ...[room, Date.now(), askLead],
  );
/**
 * 시작한 회의 가운데 승인한 것에 들어간다. 들어가기 직전에 달력(calendar)을 다시 읽어 그대로 있는 회의만 들어간다.
 * 읽지 못했으면 undefined이고, 읽을 때까지 기다린다. 구글 일정이면 구글(google)도 읽는다. join은 참가 요청을 한 번
 * 보내고 회의 기록의 번호를 준다. 결과가 분명하지 않아도 다시 보내지 않는다.
 */
export async function joinApproved(
  db: Store,
  recorder: {
    ready: () => boolean;
    current: () => Current | undefined;
    calendar: (
      google: boolean,
    ) => Promise<{ own: Upcoming[]; google?: Meetings } | undefined>;
    join: (link: string, title: string) => Promise<string>;
  },
  now = Date.now(),
) {
  let changed = settleJoined(db);
  for (const ask of db.all(
    "SELECT * FROM meeting_asks WHERE state='approved' AND at<=? ORDER BY at",
    now,
  ) as Ask[]) {
    const late = now >= ask.at + joinGrace;
    const current = recorder.current();
    if (adopt(db, ask, current)) changed = true;
    else if (late || !recorder.ready() || current) {
      if (!late) continue;
      const reason = current
        ? "다른 회의에 참가 중이었어요."
        : "제시간에 달력을 확인하거나 회의 참가 서비스를 쓸 수 없었어요.";
      changed = fail(db, ask, "approved", reason) || changed;
    } else {
      const seen = await recorder
        .calendar(isGoogle(ask))
        .catch(() => undefined);
      const still = seen && kept(ask, seen.own, seen.google);
      if (still === false) {
        changed = finish(db, ask.id, "approved", "withdrawn") || changed;
        hide(db, ask.id);
      }
      // 읽는 사이에 기한이 지났거나 다른 회의에 들어갔으면 다음 차례에 다시 본다.
      const after = recorder.current();
      if (still && adopt(db, ask, after)) changed = true;
      if (!still || after || Date.now() >= ask.at + joinGrace) continue;
      const claimed = db.write(
        "UPDATE meeting_asks SET state='joining' WHERE id=? AND state='approved'",
        ask.id,
      ).changes;
      if (!claimed) continue;
      changed = true;
      try {
        const room = await recorder.join(ask.link, short(ask.title));
        db.write("UPDATE meeting_asks SET room=? WHERE id=?", room, ask.id);
        settleJoined(db);
      } catch (e) {
        const reason =
          e instanceof Problem ? e.message : "회의 화면을 확인해 주세요.";
        fail(db, ask, "joining", reason);
      }
    }
  }
  return changed;
}
/** 요청이 접수됐는지 회의 기록에서 확인한다. 참가 서비스에 봇이 생겼으면 접수된 것이다. */
function settleJoined(db: Store) {
  let changed = false;
  for (const ask of db.all(
    "SELECT * FROM meeting_asks WHERE state='joining' AND room IS NOT NULL",
  ) as Ask[]) {
    const room = db.one("SELECT * FROM rooms WHERE id=?", ask.room);
    if (room?.bot) changed = finish(db, ask.id, "joining", "done") || changed;
    else if (!room || room.status === "failed") {
      const reason = room?.error ?? "회의 기록이 지워졌어요.";
      changed = fail(db, ask, "joining", reason) || changed;
    }
  }
  return changed;
}
/** 참가를 요청하다 서버가 꺼졌다. 두 번 들어갈 수 있어 다시 요청하지 않는다. */
export function settleAsks(db: Store) {
  for (const ask of db.all(
    "SELECT * FROM meeting_asks WHERE state='joining' AND room IS NULL",
  ))
    fail(
      db,
      ask,
      "joining",
      "요청하는 중에 서버가 다시 시작됐어요. 회의 화면을 확인해 주세요.",
    );
}

/** 폰에 알릴 질문의 번호. 답했거나 시작했거나 카드를 숨겼으면 없다. */
export function askNotice(db: Store, now: number): string | null {
  return (
    db.one(
      "SELECT a.id FROM meeting_asks a JOIN briefings b ON b.id=a.id WHERE a.state='asked' AND a.at>? AND b.dismissed=0 ORDER BY b.at DESC,a.at LIMIT 1",
      now,
    )?.id ?? null
  );
}
