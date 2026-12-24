import { createHash, randomUUID } from "node:crypto";
import { type Upcoming, upcomingLimit } from "./activity";
import { countTalk, mayTell, timeOfWeek, today } from "./frequency";
import { type Event, eventId, readEvent } from "./meeting-prep";
import { section, short } from "./morning";
import { addNote } from "./planner";
import { setting, storeSetting } from "./settings";
import type { Store } from "./store";

const week = 7 * 24 * 60 * 60_000;
/** 카드 하나에 적는 쌍. 나머지는 개수로 쓴다. */
export const shown = 3;

export type Pair = [Event, Event];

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

/** 둘의 차례와 상관없는 번호. 이름과 장소는 되돌릴 수 없는 이 번호로만 남긴다. */
export const hash = (parts: unknown[]) =>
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
  /** 매주 똑같이 되풀이하는 쌍의 번호. 본체 달력에는 되풀이하는 일정이 없어 주마다 새 일정으로 들어온다. */
  weekly: string;
};

/** 알리면 적어 둘 것. mark는 일정 번호와 끝으로 만들어, 이름을 고치거나 글을 풀지 못해도 그대로다. */
function note(pair: Pair, zone: string) {
  const weekly = hash(
    pair.map(({ title, at, end, place }) => [
      title,
      timeOfWeek(at, zone),
      end && end - at,
      ...(place ? [place] : []),
    ]),
  );
  const told: Told = { at: pair[0].at, last: pair[1].at, weekly };
  return { pair, mark: hash(pair.map(({ id, end }) => [id, end])), told };
}

/** 카드의 글. more는 한 쌍 아래에 덧붙이는 줄이고, rest는 다 적지 못한 쌍의 수 뒤에 온다. */
export function pairText(
  db: Store,
  now: number,
  pairs: Pair[],
  { title, more, rest }: Wording,
) {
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
  const line = ({ at, end, title, place }: Event) =>
    `${clock.formatRange(at, end ?? at)} ${short(title)}${place ? " · " + short(place) : ""}`;
  const left = pairs.length - shown;
  return [
    title,
    ...pairs.slice(0, shown).flatMap((pair) => {
      const [a, b] = pair;
      const last = [line(b), ...more(pair)];
      const [before, date] = [day(a.at), day(b.at)];
      // 앞 일정이 전날에 끝났으면 각각의 날짜 아래에 적는다. 자정을 넘기는 일정은 줄에 날짜가 있다.
      return before !== date && before === day(a.end ?? a.at)
        ? [...section(before, [line(a)]), ...section(date, last)]
        : section(date, [line(a), ...last]);
    }),
    ...(left > 0 ? [`그 밖에 ${left}쌍${rest}`] : []),
  ].join("\n\n");
}
type Wording = { title: string; more: (pair: Pair) => string[]; rest: string };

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
  // 시각은 암호화되지 않아, 글을 풀지 못한 일정도 아직 겹치는지는 안다. 읽는 동안 시작한 것은 뺀다.
  const events = upcoming
    .slice(0, upcomingLimit)
    .filter(({ at }) => at > now)
    .flatMap((event) =>
      event.values === null
        ? { ...event, id: eventId(event), title: "", memo: "" }
        : readEvent(event),
    );
  const seen = upcoming[upcomingLimit]?.at ?? Infinity;
  const write = (fresh: Pair[]) => ({
    card: pairText(db, now, fresh, {
      title: "시간이 겹치는 일정이 있어요",
      more: () => [],
      rest: "이 더 겹쳐요",
    }),
  });
  return tellPairs(db, "overlap", overlapping(events), { seen, write }, now);
}

type Telling = {
  /** 이때부터는 보지 못한 일정이 있다. */
  seen: number;
  /** 아직 알릴지 모르는 쌍. 새로 알리지 않지만, 알린 것을 잊지도 않는다. */
  waiting?: Pair[];
  /** talk가 있으면 개인 대화에는 그 글을, 주소를 눌러 열 수 있는 조사 결과로 적는다. */
  write: (fresh: Pair[]) => { card: string; talk?: string };
};
/** 아직 알리지 않은 쌍을 카드 하나와 개인 대화로 한 번 알린다. 겹치는 일정과 이동 시간이 함께 쓴다. */
export function tellPairs(
  db: Store,
  kind: "overlap" | "travel",
  found: Pair[],
  { seen, waiting = [], write }: Telling,
  now: number,
) {
  const { zone } = today(db, now);
  const noted = (list: Pair[]) => list.map((pair) => note(pair, zone));
  const pairs = noted(found);
  const told: Record<string, Told> = JSON.parse(
    setting(db, kind + "s") || "{}",
  );
  // 옮겨서 괜찮아진 쌍은 잊어, 다시 그렇게 되면 또 알린다. 다 보지 못했으면, 보지 못한 첫 일정부터는 알 수 없다.
  const current = new Set(
    [...pairs, ...noted(waiting)].map(({ mark }) => mark),
  );
  for (const [mark, { at, last }] of Object.entries(told))
    if (at <= now ? at <= now - 2 * week : last < seen && !current.has(mark))
      delete told[mark];
  const open = mayTell(db, kind, now);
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
    storeSetting(db, kind + "s", JSON.stringify(told));
    if (!fresh.length) return false;
    const id = randomUUID();
    const { card, talk } = write(fresh);
    addNote(db, id, card, now, kind);
    countTalk(db, now);
    const role = talk ? "research" : "assistant";
    db.add("home", role, talk ?? card, `${kind}/${id}`);
    return true;
  });
}
