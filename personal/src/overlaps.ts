import { createHash, randomUUID } from "node:crypto";
import { wallTime } from "../../packages/core/src/primitives/time";
import { type Upcoming, upcomingLimit } from "./activity";
import { countTalk, mayTell, today } from "./frequency";
import { type Event, eventId, readEvent } from "./meeting-prep";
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
  // 같은 일정이 두 번 들어온 것은 겹친 것이 아니다. 글을 풀지 못했으면 이름이 비어 알 수 없다.
  const same = (a: Event, b: Event) =>
    a.title && a.title === b.title && a.at === b.at && a.end === b.end;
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
type Told = {
  /** 둘 가운데 먼저 시작하는 때와 나중에 시작하는 때. */
  at: number;
  last: number;
  /** 매주 똑같이 겹치는 쌍의 번호. 본체 달력에는 되풀이하는 일정이 없어 주마다 새 일정으로 들어온다. */
  weekly: string;
};

/** 알리면 적어 둘 것. mark는 일정 번호와 끝으로 만들어, 이름을 고치거나 글을 풀지 못해도 그대로다. */
function note(pair: Pair, zone: string) {
  const weekly = hash(
    pair.map(({ title, at, end }) => [
      title,
      wallTime(at, zone) % week,
      end && end - at,
    ]),
  );
  const told: Told = { at: pair[0].at, last: pair[1].at, weekly };
  return { pair, mark: hash(pair.map(({ id, end }) => [id, end])), told };
}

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
  const { zone } = today(db, now);
  // 시각은 암호화되지 않아, 글을 풀지 못한 일정도 아직 겹치는지는 안다. 읽는 동안 시작한 것은 뺀다.
  const events = upcoming
    .filter(({ at }) => at > now)
    .flatMap((event) =>
      event.values === null
        ? { ...event, id: eventId(event), title: "", memo: "" }
        : readEvent(event),
    );
  const pairs = overlapping(events).map((pair) => note(pair, zone));
  const told: Record<string, Told> = JSON.parse(
    setting(db, "overlaps") || "{}",
  );
  // 옮겨서 겹치지 않게 된 쌍은 잊어, 다시 겹치면 또 알린다. 한 번에 읽는 수를 채웠으면 마지막 일정부터는 빠졌을 수 있다.
  const seen = upcoming[upcomingLimit - 1]?.at ?? Infinity;
  const current = new Set(pairs.map(({ mark }) => mark));
  for (const [mark, { at, last }] of Object.entries(told))
    if (at <= now ? at <= now - 2 * week : last < seen && !current.has(mark))
      delete told[mark];
  const open = mayTell(db, "overlap", now);
  const weekly = new Set(Object.values(told).map((row) => row.weekly));
  const fresh: Pair[] = [];
  for (const { pair, mark, told: row } of pairs) {
    if (pair.some(({ title }) => !title)) continue;
    const known = mark in told || weekly.has(row.weekly);
    if (!known && !open) continue;
    if (!known) fresh.push(pair);
    told[mark] = row;
    weekly.add(row.weekly);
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
