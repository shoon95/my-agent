/** 시간대 벽시계 계산. 기능을 모르는 순수 함수라 core에 둔다(루틴 일정, 조용한 시간이 같이 쓴다). */

/** 벽시계 시각 HH:MM */
export const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * after보다 뒤에 오는 그 시간대의 벽시계 시각 time(HH:MM). days가 있으면 그 요일(0=일요일)만.
 * 같은 시각이 두 번 오는 날(서머타임 끝)은 그중 한 번만, 없는 시각이면(서머타임 시작) 그만큼 뒤로 민 시각이다.
 */
export function nextWallTime(
  time: string,
  after: number,
  timeZone: string,
  days?: readonly number[],
): number | null {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const today = new Date(localAsUtc(after, timeZone));
  // 오늘부터 8일 안에 반드시 있다(요일이 하나라도 7일 안에 온다).
  for (let k = 0; k <= 8; k++) {
    const day = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + k);
    if (days && !days.includes(new Date(day).getUTCDay())) continue;
    const t = zonedTime(day + (hour * 60 + minute) * 60_000, timeZone);
    if (t > after) return t;
  }
  return null;
}

/** 그 시간대의 벽시계 시각 'YYYY-MM-DDTHH:MM'(T 대신 공백도 된다)을 밀리초로. 형식이 틀리거나 없는 날짜면 null */
export function localTimeToMs(wall: string, timeZone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)$/.exec(wall.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const t = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(t).getUTCDate() !== d || new Date(t).getUTCMonth() !== mo - 1) return null;
  return zonedTime(t, timeZone);
}

/** 그 시간대에서 t의 벽시계 시각을 자정부터 센 분(0~1439) */
export function localMinutes(t: number, timeZone: string): number {
  const d = new Date(localAsUtc(t, timeZone));
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** 그 시간대에서 t가 속한 날의 0시(밀리초) */
export function localDayStart(t: number, timeZone: string): number {
  const d = new Date(localAsUtc(t, timeZone));
  return zonedTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), timeZone);
}

/** 그 시간대에서 t가 속한 달의 첫날 0시(밀리초) */
export function localMonthStart(t: number, timeZone: string): number {
  const d = new Date(localAsUtc(t, timeZone));
  return zonedTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), timeZone);
}

/** 그 시간대에서 t의 벽시계 시각을 UTC로 읽은 값(밀리초, 초 단위로 버림) */
function localAsUtc(t: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-US', {
    ...{ timeZone, year: 'numeric', month: '2-digit', day: '2-digit' },
    ...{ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
  } as const);
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)])) as Record<
    string,
    number
  >;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** t에서 그 시간대의 오프셋(벽시계 - 실제 시각, 밀리초) */
function offsetAt(t: number, timeZone: string): number {
  return localAsUtc(t, timeZone) - Math.floor(t / 1000) * 1000;
}

/**
 * 그 시간대의 벽시계 시각(UTC로 읽은 값 wall)을 실제 시각으로.
 * 두 번 오는 시각은 그중 하나, 서머타임 시작으로 없는 시각은 늦은 쪽(예: 2:30 → 3:30).
 */
function zonedTime(wall: number, timeZone: string): number {
  const o1 = offsetAt(wall, timeZone);
  const t1 = wall - o1;
  const o2 = offsetAt(t1, timeZone);
  if (o1 === o2) return t1;
  const t2 = wall - o2;
  return offsetAt(t2, timeZone) === o2 ? t2 : Math.max(t1, t2);
}
