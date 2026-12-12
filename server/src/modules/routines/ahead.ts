import type { Db } from '../../infra/db.ts';
import { holidayLine, holidaysAhead } from './holidays.ts';
import { clip, type NewsItem, when } from './news.ts';

/**
 * 비서가 앞일을 내다보고 먼저 제안할 때 보는 자료.
 * - 다가오는 공휴일(AHEAD_HOLIDAY_DAYS일): 명절 표 예매처럼 몇 주 전에 챙길 일이 있어 일정보다 길게 본다.
 * - 다가오는 일정(AHEAD_EVENT_DAYS일): 그 봇에 연결한 캘린더(부르는 쪽이 읽어 준다)
 * - 지난 HISTORY_DAYS일 동안 그 봇이 먼저 알린 것(판단 메모)과 보낸 묻기 카드·답: 같은 제안을 되풀이하지 않게
 * 모델을 부르지 않는 계산·DB 조회만 한다. 일정·메모·질문은 바깥 글이나 모델이 쓴 글이라 부르는 쪽이 자료 경계 안에 넣는다.
 */
export const AHEAD_HOLIDAY_DAYS = 45;
export const AHEAD_EVENT_DAYS = 21;
export const HISTORY_DAYS = 30;
/** 판단에 넘기는 지난 제안 줄 수(최근 것부터) */
const MAX_HISTORY = 20;
/** 먼저 알린 기록을 남겨 두는 기간 */
const KEEP_NOTES_MS = 90 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** check 루틴이 말하기로 해 보낸 실행이 끝나면 판단 메모를 남긴다. 오래된 기록은 이때 지운다. */
export function recordNote(
  db: Db,
  n: { userId: number; routineId: number; botId: string; about: string },
  now: number,
): void {
  db.prepare('DELETE FROM check_notes WHERE created_at < ?').run(now - KEEP_NOTES_MS);
  db.prepare(
    'INSERT INTO check_notes(user_id, routine_id, bot_id, about, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(n.userId, n.routineId, n.botId, clip(n.about) || '(메모 없음)', now);
}

/** 지난 HISTORY_DAYS일 동안 그 봇이 먼저 알린 것과 보낸 묻기 카드(오래된 것부터, 최근 MAX_HISTORY줄) */
export function pastSuggestions(
  db: Db,
  userId: number,
  botId: string,
  now: number,
  timeZone: string,
): string[] {
  const since = now - HISTORY_DAYS * DAY_MS;
  const items: NewsItem[] = [];
  const notes = db
    .prepare(
      `SELECT created_at AS at, about FROM check_notes WHERE user_id = ? AND bot_id = ? AND created_at >= ?
       ORDER BY id DESC LIMIT ${MAX_HISTORY}`,
    )
    .all(userId, botId, since) as Array<{ at: number; about: string }>;
  for (const n of notes) items.push({ at: n.at, line: `먼저 알림: ${clip(n.about)}` });
  const asks = db
    .prepare(
      `SELECT created_at AS at, question, options, status, answer, expires_at AS expiresAt FROM asks
       WHERE user_id = ? AND bot_id = ? AND created_at >= ? ORDER BY id DESC LIMIT ${MAX_HISTORY}`,
    )
    .all(userId, botId, since) as Array<{
    at: number;
    question: string;
    options: string;
    status: string;
    answer: number | null;
    expiresAt: number;
  }>;
  for (const a of asks) items.push({ at: a.at, line: `물음: "${clip(a.question)}" → ${askResult(a, now)}` });
  return items
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_HISTORY)
    .map((i) => `- ${when(i.at, timeZone)} ${i.line}`);
}

function askResult(
  a: { options: string; status: string; answer: number | null; expiresAt: number },
  now: number,
): string {
  if (a.status === 'answered' && a.answer !== null) {
    let label = '';
    try {
      label = String((JSON.parse(a.options) as Array<{ label?: unknown }>)[a.answer]?.label ?? '');
    } catch {}
    return `답: "${clip(label) || a.answer + 1}"`;
  }
  // 만료는 읽을 때 정리되므로 기다리는 중이어도 시각이 지났으면 만료로 본다.
  return a.status === 'expired' || a.expiresAt <= now ? '답 없이 만료됨' : '답을 기다리는 중';
}

/** 회원 시간대의 오늘 날짜(YYYY-MM-DD) */
export function localDate(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/** 판단·봇에 넘길 앞일 자료 글. events는 다가오는 일정(없거나 못 읽었으면 빈 목록). */
export function aheadText(p: {
  now: number;
  timeZone: string;
  events: NewsItem[];
  history: string[];
}): string {
  const list = (lines: string[]) => (lines.length ? lines.join('\n') : '- 없음');
  return [
    `다가오는 공휴일(오늘부터 ${AHEAD_HOLIDAY_DAYS}일):\n${list(holidaysAhead(localDate(p.now, p.timeZone), AHEAD_HOLIDAY_DAYS).map(holidayLine))}`,
    `다가오는 일정(오늘부터 ${AHEAD_EVENT_DAYS}일, 연결한 캘린더):\n${list(p.events.map((e) => `- ${clip(e.line)}`))}`,
    `지난 ${HISTORY_DAYS}일 동안 이 봇이 먼저 알린 것과 보낸 물음(오래된 것부터):\n${list(p.history)}`,
  ].join('\n\n');
}
