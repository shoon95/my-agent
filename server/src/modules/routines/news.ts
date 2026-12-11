import type { Db } from '../../infra/db.ts';

/**
 * 비서가 먼저 말할지 판단할 때 보는 "새 소식": 마지막으로 살펴본 뒤 회원 주변에서 생긴 일이다.
 * - 모든 봇과의 대화(사용자의 말, 봇의 답, 개발 작업 보고)와 단톡방 대화
 * - 봇끼리 맡긴 일의 끝남·실패(결과 글 포함), 실패한 대화 실행, 아직 기다리는 새 승인 요청, 실패한 예약(끝난 때 기준)
 * 예약이 남긴 지시·답(source routine·webhook)은 넣지 않는다. 이미 사용자에게 먼저 보낸 것이다.
 * 모델을 부르지 않는 DB 조회만 한다. 소식이 없으면 판단 모델도 부르지 않는다.
 */
/** upTo가 있으면 바깥 소식을 그 시각까지만 다 읽었다는 뜻이다(다음 확인은 거기서부터 다시 읽는다). */
export type NewsItem = { at: number; line: string; upTo?: number };

/** 한 번에 판단에 넘기는 소식 수. 넘으면 가장 최근 것만 넘기고 앞의 수를 알린다. */
export const MAX_NEWS = 40;
const MAX_CHARS = 300;

/**
 * since < 시각 <= until 사이의 새 소식(오래된 것부터). 종류마다 그 시각으로 가장 최근 MAX_NEWS개까지 고른다. skipRoutineId는 지금 판단하는 루틴(자기 실패는 넣지 않는다).
 * 소식 글은 대화·작업 결과 그대로라 바깥 글이 섞인다. 부르는 쪽이 자료 경계 안에 넣는다.
 */
export function collectNews(
  db: Db,
  userId: number,
  since: number,
  until: number,
  timeZone: string,
  skipRoutineId: number,
): NewsItem[] {
  const w = [userId, since, until] as const;
  const bot = (alias: string, col: string) =>
    `COALESCE((SELECT name FROM bots WHERE user_id = ${alias}.user_id AND id = ${col}), ${col})`;
  const items: Array<{ at: number; text: string }> = [];
  const add = (rows: unknown[], f: (r: Record<string, string | number | null>) => string) => {
    for (const r of rows as Array<Record<string, string | number | null>>)
      items.push({ at: r.at as number, text: f(r) });
  };

  add(
    db
      .prepare(
        `SELECT m.created_at AS at, m.role, m.source, m.text, ${bot('m', 'm.bot_id')} AS bot FROM messages m
         WHERE m.user_id = ? AND m.created_at > ? AND m.created_at <= ? AND m.source IN ('chat', 'job')
         ORDER BY m.id DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w),
    (r) =>
      r.role === 'user'
        ? `사용자 → ${r.bot}: ${clip(r.text)}`
        : `${r.bot}${r.source === 'job' ? '(개발 작업 보고)' : ''}: ${clip(r.text)}`,
  );
  add(
    db
      .prepare(
        `SELECT rm.created_at AS at, rm.role, rm.text, ro.name AS room, ${bot('ro', 'rm.bot_id')} AS bot
         FROM room_messages rm JOIN rooms ro ON ro.id = rm.room_id
         WHERE ro.user_id = ? AND rm.created_at > ? AND rm.created_at <= ? AND rm.role IN ('user', 'bot')
         ORDER BY rm.created_at DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w),
    (r) => `단톡방 "${r.room}" ${r.role === 'user' ? '사용자' : r.bot}: ${clip(r.text)}`,
  );
  add(
    db
      .prepare(
        `SELECT t.updated_at AS at, t.title, t.status, t.result, ${bot('t', 't.bot_id')} AS bot, ${bot('t', 't.from_bot_id')} AS fromBot
         FROM tasks t WHERE t.user_id = ? AND t.updated_at > ? AND t.updated_at <= ? AND t.status IN ('done', 'failed')
         ORDER BY t.updated_at DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w),
    (r) =>
      `${r.fromBot}가 ${r.bot}에게 맡긴 일 "${clip(r.title)}": ${r.status === 'done' ? '끝남' : '실패'}` +
      (r.result ? ` — ${clip(r.result)}` : ''),
  );
  add(
    db
      .prepare(
        `SELECT r.updated_at AS at, r.error, ${bot('r', 'r.bot_id')} AS bot FROM runs r
         WHERE r.user_id = ? AND r.updated_at > ? AND r.updated_at <= ? AND r.status = 'failed' AND r.source = 'chat'
         ORDER BY r.updated_at DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w),
    (r) => `${r.bot}의 답이 실패함: ${clip(r.error ?? '사유 없음')}`,
  );
  add(
    db
      .prepare(
        `SELECT a.created_at AS at, a.tool, ${bot('a', 'a.bot_id')} AS bot FROM approvals a
         WHERE a.user_id = ? AND a.created_at > ? AND a.created_at <= ? AND a.status = 'pending'
         ORDER BY a.id DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w),
    (r) => `${r.bot}가 ${r.tool} 승인을 기다림`,
  );
  add(
    db
      .prepare(
        `SELECT COALESCE(rr.ended_at, rr.created_at) AS at, ro.name, rr.note
         FROM routine_runs rr JOIN routines ro ON ro.id = rr.routine_id
         WHERE ro.user_id = ? AND COALESCE(rr.ended_at, rr.created_at) > ? AND COALESCE(rr.ended_at, rr.created_at) <= ?
           AND rr.status = 'failed' AND ro.id != ?
         ORDER BY COALESCE(rr.ended_at, rr.created_at) DESC LIMIT ${MAX_NEWS}`,
      )
      .all(...w, skipRoutineId),
    (r) => `예약 "${r.name}" 실패: ${clip(r.note ?? '사유 없음')}`,
  );

  return items
    .sort((a, b) => a.at - b.at)
    .map((i) => ({ at: i.at, line: `- ${when(i.at, timeZone)} ${i.text}` }));
}

/** 판단에 넘길 글. 많으면 가장 최근 MAX_NEWS개만 넣고 앞의 수를 적는다. 없으면 빈 글. */
export function newsText(items: NewsItem[]): string {
  const kept = items.slice(-MAX_NEWS);
  const dropped = items.length - kept.length;
  return [...(dropped ? [`- (앞의 소식 ${dropped}개는 생략)`] : []), ...kept.map((i) => i.line)].join('\n');
}

export function clip(text: string | number | null): string {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].length > MAX_CHARS ? `${[...s].slice(0, MAX_CHARS).join('')}…` : s;
}

export function when(at: number, timeZone: string): string {
  return new Date(at).toLocaleString('ko-KR', { timeZone, dateStyle: 'short', timeStyle: 'short' });
}
