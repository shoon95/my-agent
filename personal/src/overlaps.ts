import { createHash, randomUUID } from "node:crypto";
import type { Upcoming } from "./activity";
import { countTalk, mayTell, today } from "./frequency";
import { type Event, readEvent } from "./meeting-prep";
import { section, short } from "./morning";
import { addNote } from "./planner";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

const week = 7 * 24 * 60 * 60_000;
/** 카드 하나에 적는 쌍. 나머지는 개수로 쓴다. */
const shown = 3;

type Pair = [Event, Event];

/** 시간이 겹치는 두 일정을 모두 짝짓는다. 끝이 없는 일정은 시작이 다른 일정 안에 있을 때만 겹친다. */
function overlapping(events: Event[]) {
  const over = (a: Event, b: Event) => a.at <= b.at && b.at < (a.end ?? a.at);
  // 같은 일정이 두 번 들어온 것은 겹친 것이 아니다.
  const same = (a: Event, b: Event) =>
    a.title === b.title && a.at === b.at && a.end === b.end;
  return events.flatMap((a, i) =>
    events
      .slice(i + 1)
      .filter((b) => (over(a, b) || over(b, a)) && !same(a, b))
      .map((b): Pair => (a.at <= b.at ? [a, b] : [b, a])),
  );
}

/** 두 일정의 차례와 상관없는 번호. 이름은 되돌릴 수 없는 이 번호로만 남긴다. */
const hash = (parts: unknown[]) =>
  createHash("sha256")
    .update(
      parts
        .map((part) => JSON.stringify(part))
        .sort()
        .join(),
    )
    .digest("hex")
    .slice(0, 32);
/**
 * 쌍 하나의 번호 둘. 일정 번호와 시각으로 만든 것은 이름을 고쳐도 그대로다. 본체 달력에는 되풀이하는 일정이 없어
 * 주마다 새 일정으로 들어오므로, 이름과 요일과 시각이 같으면 같은 쌍으로 보는 번호도 둔다.
 */
const marks = (pair: Pair) => [
  hash(pair.map(({ id, end }) => [id, end])),
  hash(pair.map(({ title, at, end }) => [title, at % week, end && end - at])),
];

function cardText(db: Store, pairs: Pair[], now: number) {
  const { zone } = today(db, now);
  const { format: day } = new Intl.DateTimeFormat("ko-KR", {
    timeZone: zone,
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  const clock = new Intl.DateTimeFormat("ko-KR", {
    timeZone: zone,
    timeStyle: "short",
  });
  const line = ({ at, end, title }: Event) =>
    `${clock.formatRange(at, end ?? at)} ${short(title)}`;
  const rest = pairs.length - shown;
  return [
    "시간이 겹치는 일정이 있어요",
    ...pairs
      .slice(0, shown)
      .flatMap((pair) => section(day(pair[1].at), pair.map(line))),
    ...(rest > 0 ? [`그 밖에 ${rest}쌍이 더 겹쳐요`] : []),
  ].join("\n\n");
}

/**
 * 새로 겹친 일정이 있으면 카드 하나로 한 번 알린다. upcoming은 방금 본체에서 읽은 것이다. 폰은 울리지 않는다.
 * 아침 브리핑은 오늘 일정을 보여 줄 뿐 겹친다고 말하지 않는다.
 */
export function tellOverlaps(
  db: Store,
  upcoming: Upcoming[] | undefined,
  now = Date.now(),
) {
  if (!upcoming) return false;
  const pairs = overlapping(upcoming.flatMap(readEvent)).map((pair) => ({
    pair,
    marks: marks(pair),
  }));
  /** 알린 쌍의 번호와, 둘 가운데 먼저 시작하는 때. */
  const told: Record<string, number> = JSON.parse(
    setting(db, "overlaps") || "{}",
  );
  // 옮겨서 겹치지 않게 된 쌍은 잊어, 다시 겹치면 또 알린다. 글을 풀지 못한 일정이 있으면 옮겼는지 알 수 없다.
  const readable = upcoming.every(({ values }) => values !== null);
  const current = new Set(pairs.flatMap(({ marks }) => marks));
  for (const [mark, at] of Object.entries(told))
    if (at <= now ? at <= now - 2 * week : readable && !current.has(mark))
      delete told[mark];
  const open = mayTell(db, "overlap", now);
  const fresh: Pair[] = [];
  for (const { pair, marks } of pairs) {
    const known = marks.some((mark) => mark in told);
    if (!known && !open) continue;
    if (!known) fresh.push(pair);
    for (const mark of marks) told[mark] = pair[0].at;
  }
  return db.atomic(() => {
    storeSetting(db, "overlaps", JSON.stringify(told));
    if (!fresh.length) return false;
    const id = randomUUID();
    const text = cardText(db, fresh, now);
    addNote(db, id, text, now, "overlap");
    countTalk(db, now);
    db.add("home", "assistant", text, "overlap/" + id);
    return true;
  });
}
