import type { Upcoming } from "./activity";
import { clean, meetLink, Problem } from "./domain";
import { countTalk, mayTell, today } from "./frequency";
import { eventId, readEvent } from "./meeting-prep";
import { short } from "./morning";
import type { Store } from "./store";

const minute = 60_000;
/** 시작하기 이만큼 전부터 참가할지 묻는다. */
export const askLead = 10 * minute;
/** 앞 회의가 늦게 끝나거나 참가 서비스가 꺼져 있으면 시작한 뒤 이만큼까지 기다린다. */
export const joinGrace = 5 * minute;

/**
 * 참가할지 물은 회의. asked에서 시작하고, 사용자가 누르면 approved나 skipped가 된다. 참가 요청은 approved를
 * joining으로 바꾼 쪽만 한 번 보낸다. 나머지는 끝난 상태이고, 끝나면 주소를 지운다.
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
  event: string;
  title: string;
  at: number;
  link: string;
  state: State;
};
// id는 briefings의 카드 번호와 같다. event는 달력에서 읽은 일정의 번호다.
export const askSchema = [
  "CREATE TABLE IF NOT EXISTS meeting_asks(id TEXT PRIMARY KEY,event TEXT NOT NULL,title TEXT NOT NULL,at INTEGER NOT NULL,link TEXT NOT NULL,state TEXT NOT NULL)",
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

/** 주소와 시각이 같으면 같은 회의다. 두 일정에 함께 적혀 있어도 한 번만 묻고, 어느 쪽이든 바뀌면 새로 묻는다. */
const askable = (event: Upcoming) => {
  const link = eventLink(event);
  return link
    ? readEvent(event).map(({ id, at, title }) => ({
        id: eventId({ ...event, id: "attend/" + link }),
        ...{ event: id, at, title, link },
      }))
    : [];
};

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
 * 달력을 읽지 못했으면 upcoming이 없고, 그때는 거두지 않는다. 글을 풀지 못한 일정도 그대로 둔다.
 */
export function askMeetings(
  db: Store,
  upcoming: Upcoming[] | undefined,
  now = Date.now(),
) {
  return db.atomic(() => {
    let changed = false;
    const end = (ask: Ask, to: State) => {
      changed = finish(db, ask.id, ask.state, to) || changed;
      hide(db, ask.id);
    };
    db.write("DELETE FROM meeting_asks WHERE at<?", now - 7 * 1440 * minute);
    for (const ask of db.all(
      "SELECT * FROM meeting_asks WHERE state='asked' AND at<=?",
      now,
    ))
      end(ask, "expired");
    if (!upcoming) return changed;
    const found = upcoming.flatMap(askable);
    const sealed = upcoming.filter((e) => e.values === null).map(eventId);
    for (const ask of db.all(
      "SELECT * FROM meeting_asks WHERE state IN ('asked','approved') AND at>?",
      now,
    ))
      if (!found.some(({ id }) => id === ask.id) && !sealed.includes(ask.event))
        end(ask, "withdrawn");
    for (const { id, event, at, title, link } of found) {
      if (at <= now || at > now + askLead || !mayTell(db, "attend", now))
        continue;
      const added = db.write(
        "INSERT OR IGNORE INTO meeting_asks VALUES(?,?,?,?,?,'asked')",
        ...[id, event, title, at, link],
      ).changes;
      if (!added) continue;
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
type Current = { link: string | null; leaving: boolean };
/**
 * 시작한 회의 가운데 승인한 것에 들어간다. join은 참가 요청을 한 번 보낸다. 결과가 분명하지 않아도 다시 보내지 않는다.
 */
export async function joinApproved(
  db: Store,
  recorder: {
    ready: () => boolean;
    current: () => Current | undefined;
    join: (link: string, title: string) => Promise<unknown>;
  },
  now = Date.now(),
) {
  let changed = false;
  for (const ask of db.all(
    "SELECT * FROM meeting_asks WHERE state='approved' AND at<=? ORDER BY at",
    now,
  ) as Ask[]) {
    const late = now >= ask.at + joinGrace;
    const current = recorder.current();
    if (current && !current.leaving && current.link === ask.link)
      changed = finish(db, ask.id, "approved", "done") || changed;
    else if (late || !recorder.ready() || current) {
      if (!late) continue;
      const reason = current
        ? "다른 회의에 참가 중이었어요."
        : "제시간에 회의 참가 서비스를 쓸 수 없었어요.";
      changed = fail(db, ask, "approved", reason) || changed;
    } else {
      const claimed = db.write(
        "UPDATE meeting_asks SET state='joining' WHERE id=? AND state='approved'",
        ask.id,
      ).changes;
      if (!claimed) continue;
      changed = true;
      try {
        await recorder.join(ask.link, short(ask.title));
        finish(db, ask.id, "joining", "done");
      } catch (e) {
        const reason =
          e instanceof Problem ? e.message : "회의 화면을 확인해 주세요.";
        fail(db, ask, "joining", reason);
      }
    }
  }
  return changed;
}
/** 참가를 요청하다 서버가 꺼졌다. 두 번 들어갈 수 있어 다시 요청하지 않는다. */
export function settleAsks(db: Store) {
  for (const ask of db.all("SELECT * FROM meeting_asks WHERE state='joining'"))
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
