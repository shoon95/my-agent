import { AppError } from '../../core/errors.ts';
import { nextWallTime, TIME } from '../../core/time.ts';

/**
 * 루틴이 도는 때. 시각(HH:MM)은 서버 설정 시간대(TZ_NAME)의 벽시계 시각이다.
 * - once: at(밀리초) 한 번
 * - daily: 매일 time
 * - weekly: days 요일(0=일요일 … 6=토요일)마다 time
 * - interval: 마지막 실행부터 minutes분마다(15분~7일)
 */
export type Schedule =
  | { kind: 'once'; at: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'interval'; minutes: number };

const MIN_INTERVAL = 15;
const MAX_INTERVAL = 7 * 24 * 60;
const KEYS: Record<Schedule['kind'], string[]> = {
  once: ['kind', 'at'],
  daily: ['kind', 'time'],
  weekly: ['kind', 'days', 'time'],
  interval: ['kind', 'minutes'],
};

function bad(message: string): never {
  throw new AppError('invalid', 'bad_schedule', message);
}

/** 요청으로 받은 일정을 검사해 정해진 모양으로 돌려준다. 틀리면 400 bad_schedule. once는 now보다 뒤여야 한다. */
export function parseSchedule(raw: unknown, now: number): Schedule {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('일정(schedule)은 객체여야 해요.');
  const o = raw as Record<string, unknown>;
  const kind = o.kind as Schedule['kind'];
  // 자기 속성만 본다. 'toString'·'constructor' 같은 이름이 Object.prototype에서 찾아지면 안 된다.
  const keys = typeof kind === 'string' && Object.hasOwn(KEYS, kind) ? KEYS[kind] : undefined;
  if (!keys) bad("일정 종류(kind)는 'once', 'daily', 'weekly', 'interval' 중 하나예요.");
  const extra = Object.keys(o).filter((k) => !keys.includes(k));
  if (extra.length) bad(`일정에 모르는 항목이 있어요: ${extra.join(', ')}`);
  const time = () => {
    if (typeof o.time !== 'string' || !TIME.test(o.time)) bad('시각(time)은 00:00~23:59 형식이에요.');
    return o.time;
  };
  if (kind === 'once') {
    if (!Number.isSafeInteger(o.at)) bad('한 번 실행할 때(at)는 밀리초 정수예요.');
    if ((o.at as number) <= now) bad('한 번 실행할 때(at)는 지금보다 뒤여야 해요.');
    return { kind, at: o.at as number };
  }
  if (kind === 'daily') return { kind, time: time() };
  if (kind === 'weekly') {
    const days = o.days;
    if (
      !Array.isArray(days) ||
      days.length === 0 ||
      !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ||
      new Set(days).size !== days.length
    )
      bad('요일(days)은 0(일)~6(토) 정수를 겹치지 않게 하나 이상 넣어 주세요.');
    return { kind, days: [...(days as number[])].sort((a, b) => a - b), time: time() };
  }
  const minutes = o.minutes;
  if (!Number.isInteger(minutes) || (minutes as number) < MIN_INTERVAL || (minutes as number) > MAX_INTERVAL)
    bad(`간격(minutes)은 ${MIN_INTERVAL}~${MAX_INTERVAL} 사이 정수(분)예요.`);
  return { kind, minutes: minutes as number };
}

/**
 * after보다 뒤의 다음 실행 시각(밀리초). 더 돌 일이 없으면 null(지난 once, endAt을 넘긴 경우).
 * interval은 after(마지막 실행)에서 minutes분 뒤다. 같은 벽시계 시각이 두 번 오는 날(서머타임 끝)은 그중 한 번만,
 * 없는 시각이면(서머타임 시작) 그만큼 뒤로 민 시각에 돈다.
 */
export function nextRunAt(
  schedule: Schedule,
  after: number,
  timeZone: string,
  endAt: number | null = null,
): number | null {
  const next = rawNext(schedule, after, timeZone);
  return next !== null && endAt !== null && next > endAt ? null : next;
}

function rawNext(s: Schedule, after: number, timeZone: string): number | null {
  if (s.kind === 'once') return s.at > after ? s.at : null;
  if (s.kind === 'interval') return after + s.minutes * 60_000;
  return nextWallTime(s.time, after, timeZone, s.kind === 'weekly' ? s.days : undefined);
}
