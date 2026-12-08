import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import { localMinutes, nextRunAt, TIME } from '../routines/schedule.ts';

/**
 * 회원 전체 설정. 예약 실행(루틴)이 먼저 말을 거는 데 씌우는 규칙이다.
 * 시각(HH:MM)은 서버 설정 시간대(TZ_NAME)의 벽시계 시각이다.
 */
export type Settings = {
  /** 조용한 시간 시작. quietEnd와 같으면 조용한 시간이 없다. */
  quietStart: string;
  /** 조용한 시간 끝(이 시각부터는 조용한 시간이 아니다). 시작보다 앞이면 밤을 넘는 구간이다. */
  quietEnd: string;
  /** 하루(자정 기준)에 루틴이 사용자에게 메시지를 남길 수 있는 횟수. 0이면 먼저 말 걸기를 끈다. */
  dailyProactiveMax: number;
};

export const DEFAULT_SETTINGS: Settings = { quietStart: '23:00', quietEnd: '08:00', dailyProactiveMax: 6 };
const MAX_DAILY = 50;
const KEYS = Object.keys(DEFAULT_SETTINGS);

function bad(message: string): never {
  throw new AppError('invalid', 'bad_settings', message);
}

/** 저장한 설정. 행이 없으면 기본값이다. */
export function getSettings(db: Db, userId: number): Settings {
  const row = db
    .prepare(
      `SELECT quiet_start AS quietStart, quiet_end AS quietEnd, daily_proactive_max AS dailyProactiveMax
       FROM user_settings WHERE user_id = ?`,
    )
    .get(userId) as Settings | undefined;
  return row ? { ...row } : { ...DEFAULT_SETTINGS };
}

/** 준 항목만 바꾼다. 틀리면 400 bad_settings. */
export function updateSettings(db: Db, userId: number, raw: unknown): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('요청 본문은 객체여야 해요.');
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (extra.length) bad(`모르는 설정이 있어요: ${extra.join(', ')}`);
  for (const k of ['quietStart', 'quietEnd'] as const)
    if (o[k] !== undefined && (typeof o[k] !== 'string' || !TIME.test(o[k])))
      bad(`${k}는 00:00~23:59 형식이에요.`);
  const max = o.dailyProactiveMax;
  if (max !== undefined && (!Number.isInteger(max) || (max as number) < 0 || (max as number) > MAX_DAILY))
    bad(`dailyProactiveMax는 0~${MAX_DAILY} 사이 정수예요.`);
  const s = { ...getSettings(db, userId), ...(o as Partial<Settings>) };
  db.prepare(
    `INSERT INTO user_settings(user_id, quiet_start, quiet_end, daily_proactive_max) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end,
       daily_proactive_max = excluded.daily_proactive_max`,
  ).run(userId, s.quietStart, s.quietEnd, s.dailyProactiveMax);
  return getSettings(db, userId);
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/**
 * t가 조용한 시간이면 끝나는 시각(밀리초), 아니면 null.
 * 구간은 [시작, 끝)이다. 시작 > 끝이면 밤을 넘는다(23:00~08:00은 23:00부터 다음 날 07:59까지).
 */
export function quietUntil(s: Settings, t: number, timeZone: string): number | null {
  const start = minutes(s.quietStart);
  const end = minutes(s.quietEnd);
  const m = localMinutes(t, timeZone);
  const quiet = start < end ? m >= start && m < end : start > end && (m >= start || m < end);
  return quiet ? nextRunAt({ kind: 'daily', time: s.quietEnd }, t, timeZone) : null;
}
