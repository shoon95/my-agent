import type { Db } from '../../infra/db.ts';

/** 다시 볼 때와 주제. 실행할 지시나 도구는 저장하지 않는다. */
export type Revisit = { at: number; topic: string };
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const MAX_PENDING = 10;
const key = (userId: number) => `assistant-revisit:${userId}`;

function list(db: Db, userId: number): Revisit[] {
  const row = db.prepare('SELECT v FROM kv WHERE k = ?').get(key(userId));
  return row ? JSON.parse(String(row.v)) : [];
}

function save(db: Db, userId: number, entries: Revisit[]) {
  if (!entries.length) db.prepare('DELETE FROM kv WHERE k = ?').run(key(userId));
  else
    db.prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(
      key(userId),
      JSON.stringify(entries),
    );
}

/** 모델이 정한 때를 한 번만 보도록 등록한다. 같은 주제가 대기 중이면 중복으로 잡지 않는다. */
export function scheduleRevisit(
  db: Db,
  userId: number,
  at: number,
  topic: string,
  now = Date.now(),
): boolean {
  if (!Number.isSafeInteger(at) || at < now + 15 * MIN || at > now + 30 * DAY) return false;
  const name = topic.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 100) return false;
  const entries = list(db, userId);
  if (entries.length >= MAX_PENDING || entries.some((e) => e.topic === name)) return false;
  entries.push({ at, topic: name });
  save(
    db,
    userId,
    entries.sort((a, b) => a.at - b.at),
  );
  return true;
}

export function dueRevisits(db: Db, userId: number, now: number): Revisit[] {
  return list(db, userId).filter((e) => e.at <= now);
}

/** 판단이 끝난 뒤에만 소비한다. 판단을 시작한 시각 뒤에 잡힌 것은 건드리지 않는다. */
export function completeRevisits(db: Db, userId: number, until: number): void {
  const entries = list(db, userId);
  if (entries.some((e) => e.at <= until))
    save(
      db,
      userId,
      entries.filter((e) => e.at > until),
    );
}
