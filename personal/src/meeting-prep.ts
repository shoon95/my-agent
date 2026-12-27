import { createHash } from "node:crypto";
import { prepLead, type Upcoming } from "./activity";
import { countTalk, mayTell, today } from "./frequency";
import { section, short } from "./morning";
import { setting, storeSetting } from "./settings";
import type { Mailbox } from "./sources";
import type { Store } from "./store";

/** 여러 약속과 글에 두루 나오는 낱말. 이것만 같으면 관련된 글이 아니다. */
const common = new Set(
  [
    "회의 미팅 모임 약속 일정 점심 저녁 아침 식사 커피 통화 전화 면담 만남 만나기 보기 발표 보고 공유 논의 검토 확인 요청 문의",
    "준비 참석 참가 진행 정리 안내 공지 알림 신청 예약 완료 변경 취소 연기 자료 문서 파일 메일 답장 전달 관련 업무 작업 프로젝트",
    "고객 고객사 회사 사내 부서 전체 정기 주간 월간 일일 매주 매월 이번 다음 지난 오늘 내일 오전 오후 화상 온라인 대면",
    "월요일 화요일 수요일 목요일 금요일 토요일 일요일",
    "meeting call sync weekly daily monthly lunch dinner coffee online review project team re fw fwd the and for with",
  ].flatMap((line) => line.split(" ")),
);
// 회의에 이름을 붙이지 않으면 "Google Meet 회의"가 된다. 도구 이름은 이름으로 치지 않는다.
const tools = /^(?:google|meet|zoom|teams)$/;
const particle =
  /(?:(?:님|씨)?(?:께서|에게|한테|에서|으로|이랑|하고|까지|부터|와|과|랑|의|에|을|를|은|는|이|가|도|로)|님|씨)$/;

// "prepMail" 설정의 값. 읽고 나면 읽은 때로 바뀐다.
const wanted = "0";

const plain = (text: string) => text.normalize("NFC").toLowerCase();
/** 글에 나온 차례대로의 낱말. 한 글자와 숫자로 시작하는 말(24일, 3층)은 뺀다. */
function tokens(text: string) {
  return (plain(text).match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((word) => {
      const stem = word.replace(particle, "");
      return stem.length > 1 && !common.has(word) ? stem : word;
    })
    .filter((word) => word.length > 1 && !/^\d/.test(word))
    .filter((word) => !tools.test(word));
}
const distinct = (text: string) => [
  ...new Set(tokens(text).filter((word) => !common.has(word))),
];
/** 한글은 "서울치과", "견적서를"처럼 붙여 쓰므로 낱말 안도 보고, 로마자는 낱말끼리 견준다. */
const has = (text: string, word: string) =>
  /\p{Script=Hangul}/u.test(word)
    ? plain(text).includes(word)
    : tokens(text).includes(word);

/** label은 메일이면 보낸 주소, 회의록이면 없다. */
type Source = { name: string; text: string; at: number; label?: string };
export type Event = {
  id: string;
  at: number;
  end: number | null;
  title: string;
  memo: string;
  /** 이동 시간을 볼 때만 있다. */
  place?: string;
  /** 함께 만나는 사람의 메일 주소. 구글 일정에만 있다. */
  people?: string[];
  /** 어느 구글 연결에서 읽었는지. 구글 일정에만 있다. */
  connection?: string;
};

/**
 * 약속과 글이 겹치는 정도. 0이면 관련이 없다. 흔하지 않은 낱말이 둘 이상 같아야 하고, 그런 낱말이 하나뿐인
 * 약속이면 그 낱말이 글의 제목에 있어야 한다. 약속에 적힌 주소에서 온 메일과 이름이 똑같은 회의록도 관련이 있다.
 */
export function relation(
  { title, memo, people = [] }: Pick<Event, "title" | "memo" | "people">,
  { name, text, label }: Omit<Source, "at">,
) {
  const written = plain(title + " " + memo);
  const addresses = [
    ...(written.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []),
    ...people,
  ];
  if (label && addresses.includes(plain(label))) return 99;
  const whole = name + "\n" + text;
  const own = distinct(title);
  const named = own.filter((word) => has(whole, word)).length;
  const noted = distinct(memo).filter(
    (word) => !own.includes(word) && has(whole, word),
  ).length;
  if (named + noted > 1 && (named || !own.length)) return named + noted;
  if (own.length === 1 && has(name, own[0])) return 1;
  // 흔한 낱말뿐이어도 "주간 회의"처럼 이름 전체가 같은 회의록은 같은 모임의 것이다.
  const all = tokens(title);
  return Number(!label && all.length > 1 && all.join() === tokens(name).join());
}

/** 폰에 보내는 번호라 UUID 모양이다. 시각을 옮기면 새 번호가 되어 새 시각에 한 번 더 알린다. */
export function eventId({ id, at }: Pick<Upcoming, "id" | "at">) {
  const hash = createHash("sha256").update(`${id}/${at}`).digest("hex");
  const parts = hash.match(/^(.{8})(.{4})(.{4})(.{4})(.{12})/)!.slice(1);
  return parts.join("-");
}
/** 알릴 수 있는 일정으로 읽는다. 풀지 못했거나, 이름이 없거나, 취소했거나, 끝냈다고 적은 것은 뺀다. */
export function readEvent(event: Upcoming): Event[] {
  const { at, end, titleFields, values } = event;
  const fields = JSON.parse(values ?? "{}");
  const title = titleFields
    .map((field) => fields[field])
    .find((value) => typeof value === "string" && value.trim());
  if (!title) return [];
  if (["cancelled", "done"].includes(fields.status)) return [];
  const memo = typeof fields.notes === "string" ? fields.notes : "";
  return [{ id: eventId(event), at, end, title, memo }];
}

type Timed = Pick<Event, "title" | "at" | "end">;
export const oneLine = (title: string) =>
  plain(title).replace(/\s+/g, " ").trim();
/** 두 달력에 함께 적은 같은 일정. 끝은 한쪽에만 적었을 수 있다. */
const same = (a: Timed, b: Timed) =>
  oneLine(a.title) === oneLine(b.title) &&
  a.at === b.at &&
  (a.end === b.end || a.end === null || b.end === null);
/** own에 없는 것만 남긴다. 여러 계정에 함께 있는 일정도 하나만 남긴다. */
export function added<T extends Timed>(own: Timed[], more: T[]) {
  const kept: T[] = [];
  for (const one of more)
    if (![...own, ...kept].some((other) => same(other, one))) kept.push(one);
  return kept;
}

/** own에 more를 더한다. 이미 있는 일정이면 새로 두지 않고 거기에 메모와 참석자를 보탠다. */
function joined(own: Event[], more: Event[]) {
  const kept = [...own];
  for (const one of more) {
    const twin = kept.find((other) => same(other, one));
    if (!twin) kept.push({ ...one });
    else {
      twin.memo += "\n" + one.memo;
      twin.people = [...(twin.people ?? []), ...(one.people ?? [])];
    }
  }
  return kept;
}

/** 지금 알려도 되는, 곧 시작하고 아직 알리지 않은 약속. */
function due(db: Store, events: Event[], now: number) {
  if (!mayTell(db, "meeting", now)) return [];
  return events.filter(
    ({ id, at }) =>
      at > now &&
      at <= now + prepLead &&
      !db.one("SELECT 1 FROM briefings WHERE id=?", id),
  );
}

/** 관련된 메일이나 회의록이 있으면 카드 하나를 남긴다. 제목과 날짜는 자료에서 그대로 넣는다. */
function tell(db: Store, event: Event, now: number) {
  const { zone } = today(db, now);
  const day = (at: number) =>
    new Date(at).toLocaleDateString("ko-KR", {
      timeZone: zone,
      month: "long",
      day: "numeric",
    });
  const near = (sources: Source[]) =>
    sources
      .map((source) => ({ ...source, score: relation(event, source) }))
      .filter(({ score }) => score)
      .sort((a, b) => b.score - a.score || b.at - a.at);
  const mails = db
    .all("SELECT label,body,at FROM inputs WHERE kind='mail'")
    .flatMap(({ label, body, at }) => {
      const [name, ...rest] = body.split("\n");
      // 광고 메일은 제목을 (광고)로 시작해야 한다.
      return /^\s*\(\s*광고\s*\)/.test(name)
        ? []
        : { name, text: rest.join("\n"), at, label };
    });
  const minutes = db.all(
    "SELECT r.title name,m.text,r.created at FROM rooms r JOIN messages m ON m.room=r.id WHERE m.role='notes' AND r.kind IN ('meet','upload') ORDER BY r.created DESC LIMIT 50",
  );
  const sections = [
    ...section(
      "관련 메일",
      near(mails).map(
        ({ name, label, at }) => `${short(name)} · ${label} · ${day(at)} 확인`,
      ),
    ),
    ...section(
      "지난 회의록",
      near(minutes as Source[]).map(({ name, text, at }) => {
        // 회의록은 "## 핵심 요약" 아래의 한두 문장으로 시작한다.
        const [summary] = text.replace(/^#.*\n/, "").split("\n\n");
        return `${day(at)} ${short(name)} · ${short(summary)}`;
      }),
    ),
  ];
  if (!sections.length) return false;
  const clock = new Date(event.at).toLocaleTimeString("ko-KR", {
    timeZone: zone,
    timeStyle: "short",
  });
  const text = [`${clock} ${short(event.title)} 준비물`, ...sections].join(
    "\n\n",
  );
  db.write(
    "INSERT INTO briefings(id,text,at,kind) VALUES(?,?,?,'meeting')",
    event.id,
    text,
    now,
  );
  storeSetting(db, "meeting", JSON.stringify({ id: event.id, at: event.at }));
  countTalk(db, now);
  db.add("home", "assistant", text, "meeting/" + event.id);
  return true;
}

/**
 * 곧 시작하는 약속마다 관련된 메일과 지난 회의록이 있으면 한 번 알린다. upcoming은 방금 본체에서 읽은 것이고,
 * google은 구글 캘린더의 일정이다. 두 곳에 함께 적은 일정은 하나로 합친다.
 * 다가온 뒤 메일을 본 적이 없는 약속은 메일을 읽어 달라고 적어만 두고, 다 읽은 뒤 일정을 다시 읽었을 때 알린다.
 */
export function prepareMeetings(
  db: Store,
  { connected, last }: ReturnType<Mailbox["status"]>,
  upcoming: Upcoming[] = [],
  google: Event[] = [],
  now = Date.now(),
) {
  const events = joined(upcoming.flatMap(readEvent), google);
  const waiting = due(db, events, now);
  const checked = connected
    ? Math.max(last, Number(setting(db, "prepMail")))
    : now;
  const ready = waiting.filter(({ at }) => checked >= at - prepLead);
  if (ready.length < waiting.length) storeSetting(db, "prepMail", wanted);
  // 기다리던 약속이 시작했거나 자동 제안을 껐으면 메일을 읽을 까닭도 없다.
  else if (meetingMail(db)) storeSetting(db, "prepMail", "");
  return db.atomic(
    () =>
      ready.filter(
        (event) => due(db, [event], now).length && tell(db, event, now),
      ).length > 0,
  );
}
/** 준비물 때문에 메일을 읽어야 하는지. 읽지 못해도 가진 글로 알리므로, 읽기가 끝나면 됐든 안 됐든 그때를 적는다. */
export const meetingMail = (db: Store) => setting(db, "prepMail") === wanted;
export const triedMeetingMail = (db: Store) =>
  storeSetting(db, "prepMail", String(Date.now()));

/** 폰에 알릴 준비물 카드의 번호. 약속이 시작했거나 카드를 숨겼으면 없다. */
export function meetingNotice(db: Store, now: number): string | null {
  const { id, at } = JSON.parse(setting(db, "meeting") || "{}");
  if (!id || at <= now) return null;
  return (
    db.one("SELECT id FROM briefings WHERE id=? AND dismissed=0", id)?.id ??
    null
  );
}
