import { createHash } from 'node:crypto';
import type { Db } from '../../infra/db.ts';
import type { NewsItem } from './news.ts';

const HOUR = 60 * 60_000;
const key = (userId: number) => `assistant-calendar:${userId}`;

// 먼 일정은 다음 확인 시각만 남긴다. 한 시간 안의 회차는 완료 여부를 구분하되 원문은 남기지 않는다.
type Calendar = {
  next: number | null;
  pending: { at: number; ids: string[] } | null;
  checked: string[];
  failures?: number;
};

function read(db: Db, userId: number): Calendar | undefined {
  const row = db.prepare('SELECT v FROM kv WHERE k = ?').get(key(userId));
  return row ? JSON.parse(String(row.v)) : undefined;
}

function save(db: Db, userId: number, state: Calendar): void {
  db.prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
    key(userId),
    JSON.stringify(state),
  );
}

/** 이 시각에 캘린더를 다시 읽는다. 실제로 판단할지는 변경·취소를 반영한 뒤 정한다. */
export function calendarDue(db: Db, userId: number, now: number): boolean {
  const state = read(db, userId);
  return !!state && (state.pending !== null || (state.next !== null && state.next <= now));
}

/** 정상적으로 읽은 최신 일정으로 교체한다. 읽기에 실패했을 때는 기존 예약을 유지한다. */
export function refreshCalendar(
  db: Db,
  userId: number,
  events: readonly NewsItem[],
  now: number,
  partial = false,
): boolean {
  const previous = read(db, userId);
  const done = new Set(previous?.checked);
  const checked = new Set<string>(partial ? done : []);
  const ready = new Set<string>();
  // 일부 계정만 응답한 경우 누락된 일정을 취소로 간주하지 않는다.
  const failures = partial ? Math.min((previous?.failures ?? 0) + 1, 3) : 0;
  const delayed = now + [0, 5, 15, 30][failures] * 60_000;
  let next: number | null = partial
    ? Math.min(delayed, previous?.next && previous.next > now ? previous.next : Infinity)
    : null;
  for (const { at, timedId } of events) {
    if (!timedId || !Number.isSafeInteger(at) || at <= now) continue;
    const due = at - HOUR;
    if (due > now) {
      if (next === null || due < next) next = due;
      continue;
    }
    // 같은 반복 행사라도 시작 시각이 다르면 다른 회차다. 변경된 일정도 새 시각에 다시 본다.
    const id = createHash('sha256')
      .update(JSON.stringify([timedId, at]))
      .digest('base64url');
    (done.has(id) ? checked : ready).add(id);
  }
  if (next === null && !checked.size && !ready.size) {
    if (previous) db.prepare('DELETE FROM kv WHERE k = ?').run(key(userId));
    return false;
  }
  const pending = ready.size ? { at: now, ids: [...ready] } : null;
  save(db, userId, { next, pending, failures, checked: [...checked] });
  return pending !== null;
}

/** 판단 시작 시 읽은 회차만 완료한다. 도중에 더 늦은 조회가 있었다면 그 결과는 건드리지 않는다. */
export function completeCalendar(db: Db, userId: number, now: number): void {
  const state = read(db, userId);
  if (state?.pending?.at !== now) return;
  save(db, userId, { ...state, pending: null, checked: [...state.checked, ...state.pending.ids] });
}
