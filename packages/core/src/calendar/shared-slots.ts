import type { MatchRequest, PersonSettings } from "@rakazo/contracts";
import { DAY_MS, instantOfWallTime, wallTime } from "../primitives/time.js";

/** 달력에서 읽은 바쁜 시간. 제목, 장소, 사람은 싣지 않는다. */
export interface CalendarBusy {
  startsAt: Date;
  endsAt: Date | null;
  allDay: boolean;
}

type Span = readonly [start: number, end: number];
type Hours = PersonSettings["hours"];

const MINUTE_MS = 60_000;
const START_STEP_MS = 30 * MINUTE_MS;
/** 끝을 적지 않은 일정의 길이로 본다. */
const OPEN_ENDED_MS = 60 * MINUTE_MS;
const SLOTS_PER_ROUND = 3;
/** 오늘부터 이만큼 뒤의 날까지 부탁할 수 있다. */
export const LAST_MATCH_DAY_AHEAD = 30;
/**
 * 찾는 시간이 약속 길이의 이 배보다 적으면, 받은 사람이 그때의 일정을 절반 넘게 짐작할 수 있다. 날을 늘려도
 * 정한 시간이 짧으면 똑같이 드러나서 날의 수로 가르지 않는다. 재어서 정한 값이다.
 */
const TELLING_TIMES = 20;

/**
 * `zone`의 벽시계가 [start, end)를 가리키는 실제 시간. start와 end는 wallTime이 돌려주는 값이다.
 * 건너뛴 시간은 없고, 시계를 되돌려 겹친 시간은 두 번 나온다.
 */
function wallSpans(start: number, end: number, zone: string): Span[] {
  const offset = (instant: number) => wallTime(instant, zone) - instant;
  let before = start - DAY_MS;
  let after = end + DAY_MS;
  const [old, next] = [offset(before), offset(after)];
  if (old === next) return [[start - old, end - old]];
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / MINUTE_MS / 2) * MINUTE_MS;
    if (offset(middle) === old) before = middle;
    else after = middle;
  }
  const spans: Span[] = [
    [start - old, Math.min(end - old, after)],
    [Math.max(start - next, after), end - next],
  ];
  return spans.filter(([from, to]) => from < to);
}

/** 1970-01-01부터 센 날의 번호. */
const localDay = (instant: number, zone: string) => Math.floor(wallTime(instant, zone) / DAY_MS);

/** `zone`의 날 `fromDay`(YYYY-MM-DD)부터 하루에 하나씩. 시계가 바뀌는 날은 24시간이 아니다. */
export function requestedDays(fromDay: string, count: number, zone: string): Span[] {
  const first = Date.parse(fromDay);
  return Array.from({ length: count }, (_, index) => {
    const start = first + index * DAY_MS;
    const spans = wallSpans(start, start + DAY_MS, zone);
    return [spans[0]![0], spans.at(-1)![1]];
  });
}

type Asked = Pick<MatchRequest, "fromDay" | "days">;

/** 오늘보다 앞이거나 너무 먼 날이 섞이면 서버가 부탁을 받지 않는다. */
export function canAskForDays({ fromDay, days }: Asked, zone: string, now: Date): boolean {
  const ahead = Date.parse(fromDay) / DAY_MS - localDay(now.getTime(), zone);
  return ahead >= 0 && ahead + days - 1 <= LAST_MATCH_DAY_AHEAD;
}

/** 보여도 되는 요일과 시간이 [from, to]에서 가리키는 실제 시간. 맞닿은 것은 하나로 잇는다. */
function openSpans(hours: Hours, from: number, to: number): Span[] {
  const { days, startMinute, endMinute, timeZone } = hours;
  const spans: [number, number][] = [];
  const lastDay = localDay(to, timeZone);
  for (let day = localDay(from, timeZone); day <= lastDay; day++) {
    // 1970-01-01은 목요일이다.
    if (!days.includes((day + 4) % 7)) continue;
    const midnight = day * DAY_MS;
    for (const [start, end] of wallSpans(
      midnight + startMinute * MINUTE_MS,
      midnight + endMinute * MINUTE_MS,
      timeZone,
    )) {
      const last = spans.at(-1);
      if (last?.[1] === start) last[1] = end;
      else spans.push([start, end]);
    }
  }
  return spans;
}

/** 날의 번호로 `zone`의 자정을 준다. 종일 일정이 수백 건이면 같은 자정을 거듭 구하므로 기억한다. */
function midnights(zone: string): (day: number) => number {
  const known = new Map<number, number>();
  return (day) => {
    const instant = known.get(day) ?? instantOfWallTime(day * DAY_MS, zone);
    known.set(day, instant);
    return instant;
  };
}

/** 종일 일정은 달력 화면처럼, 시작과 끝이 닿는 날 전체다. 자정에 끝나면 그 앞날까지다. */
function busySpans(
  { startsAt, endsAt, allDay }: CalendarBusy,
  zone: string,
  midnight: (day: number) => number,
): Span[] {
  const start = startsAt.getTime();
  const end = endsAt && endsAt > startsAt ? endsAt.getTime() : null;
  if (!allDay) return [[start, end ?? start + OPEN_ENDED_MS]];
  const lastDay = localDay(end === null ? start : end - 1, zone);
  // 몇 달짜리는 시계가 두 번 바뀌므로 두 끝을 따로 구한다. wallSpans는 한 번만 바뀐다고 본다.
  return [[midnight(localDay(start, zone)), midnight(lastDay + 1)]];
}

/**
 * 모두가 보여도 되는 시간이면서 모두의 달력이 빈 시작 시각. 날마다 하나의 목록이고, 30분마다 본다.
 * `days`는 requestedDays가 돌려주는 값이다.
 */
export function sharedStarts({
  days,
  minutes,
  now,
  people,
}: {
  days: readonly Span[];
  minutes: number;
  now: Date;
  people: readonly { hours: Hours; busy: readonly CalendarBusy[] }[];
}): number[][] {
  const length = minutes * MINUTE_MS;
  const rangeEnd = days.at(-1)![1];
  const open = people.map(({ hours }) => openSpans(hours, days[0]![0], rangeEnd));
  const busy = people.flatMap((person) => {
    const { timeZone } = person.hours;
    const midnight = midnights(timeZone);
    return person.busy.flatMap((entry) => busySpans(entry, timeZone, midnight));
  });
  const fits = (start: number) => {
    const end = start + length;
    return (
      start > now.getTime() &&
      end <= rangeEnd &&
      open.every((spans) => spans.some(([from, to]) => from <= start && end <= to)) &&
      busy.every(([from, to]) => end <= from || to <= start)
    );
  };
  return days.map(([from, to]) => {
    const starts: number[] = [];
    for (let start = from; start < to; start += START_STEP_MS) if (fits(start)) starts.push(start);
    return starts;
  });
}

/**
 * 이 부탁으로 상대에게 보일 수 있는 시작 시각이 얼마나 되는지. 서버와 같은 계산이고, 내 달력은 읽지 않고
 * 비었다고 본다. `few`면 상대가 그때의 내 일정을 절반 넘게 짐작할 수 있다.
 */
export function roomToMeet(
  { fromDay, days, minutes }: Asked & { minutes: number },
  hours: Hours,
  now: Date,
): "none" | "few" | "enough" {
  const range = requestedDays(fromDay, days, hours.timeZone);
  const people = [{ hours, busy: [] }];
  const starts = sharedStarts({ days: range, minutes, now, people }).flat().length;
  if (!starts) return "none";
  return starts * START_STEP_MS < TELLING_TIMES * minutes * MINUTE_MS ? "few" : "enough";
}

/**
 * 이미 보인 것과 겹치지 않는 시각을 최대 3개, 되도록 서로 다른 날에서 하나씩 고른다. 그 안에서는
 * 아무것이나 고른다. 가장 이른 것을 고르면 그 앞이 모두 안 된다는 것까지 드러난다.
 * `random(n)`은 0부터 n-1까지의 정수를 준다.
 */
export function pickSlots(
  starts: readonly (readonly number[])[],
  {
    minutes,
    shown,
    random,
  }: { minutes: number; shown: readonly Date[]; random: (n: number) => number },
): Date[] {
  const taken = shown.map((start) => start.getTime());
  const picked: number[] = [];
  const usedDays = new Set<number>();
  const apart = (start: number) =>
    [...taken, ...picked].every((other) => Math.abs(other - start) >= minutes * MINUTE_MS);
  while (picked.length < SLOTS_PER_ROUND) {
    const left = starts
      .map((day, index) => ({ index, starts: day.filter(apart) }))
      .filter((day) => day.starts.length);
    const fresh = left.filter((day) => !usedDays.has(day.index));
    const pool = fresh.length ? fresh : left;
    if (!pool.length) break;
    const day = pool[random(pool.length)]!;
    usedDays.add(day.index);
    picked.push(day.starts[random(day.starts.length)]!);
  }
  return picked.sort((a, b) => a - b).map((start) => new Date(start));
}
