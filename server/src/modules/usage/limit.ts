import { AppError } from '../../core/errors.ts';
import { localDayStart, localMinutes, nextWallTime } from '../../core/time.ts';
import type { Db } from '../../infra/db.ts';

/**
 * 한 회원의 오늘 사용 한도(앱 ↔ 서버 계약). 금액은 모두 USD 요금 환산값이다(구독으로 써도 API 요금으로 환산한 값).
 * 오늘은 서버 설정 시간대(TZ_NAME)의 자정부터다.
 */
export type LimitStatus = {
  /** 하루 한도. null이면 한도가 없다. */
  dailyUsd: number | null;
  /** 관리자가 이 회원에게 따로 정한 값이면 true, 서버 기본값(DAILY_LIMIT_USD)이면 false */
  custom: boolean;
  /** 오늘 쓴 값(대화, 루틴, 검토·기억·확인 판단을 모두 더한 값) */
  usedUsd: number;
  /** 남은 값(0 아래로 내려가지 않는다). 한도가 없으면 null */
  remainingUsd: number | null;
  /** 오늘이 끝나고 한도가 다시 열리는 시각(다음 자정, 밀리초) */
  resetsAt: number;
  /** 한도를 다 써서 새 실행을 시작할 수 없으면 true */
  exceeded: boolean;
};

/** 관리자가 보는 구성원 한 명의 한도 */
export type MemberLimit = LimitStatus & { user: { id: number; email: string; name: string } };

/** 관리자가 정할 수 있는 하루 한도의 최댓값(USD) */
export const MAX_DAILY_USD = 10_000;

/**
 * 회원별 하루 사용 한도. 이미 기록되는 사용량(usage.cost_usd)을 더해 한도와 비교한다.
 * 한도를 다 쓰면 다음 자정까지 새 실행을 시작하지 않는다. 이미 도는 실행은 끝까지 둔다.
 */
export class DailyLimits {
  private readonly db: Db;
  private readonly defaultUsd: number | null;
  private readonly timeZone: string;
  private readonly now: () => number;

  /** defaultUsd: 따로 정하지 않은 회원의 한도(없으면 한도 없음) */
  constructor(db: Db, opts: { defaultUsd?: number | null; timeZone: string; now?: () => number }) {
    this.db = db;
    this.defaultUsd = opts.defaultUsd ?? null;
    this.timeZone = opts.timeZone;
    this.now = opts.now ?? Date.now;
  }

  status(userId: number): LimitStatus {
    const now = this.now();
    const row = this.db.prepare('SELECT daily_usd AS d FROM usage_limits WHERE user_id = ?').get(userId) as
      | { d: number | null }
      | undefined;
    const dailyUsd = row ? row.d : this.defaultUsd;
    const { used } = this.db
      .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS used FROM usage WHERE user_id = ? AND created_at >= ?')
      .get(userId, localDayStart(now, this.timeZone)) as { used: number };
    return {
      dailyUsd,
      custom: !!row,
      usedUsd: round(used),
      remainingUsd: dailyUsd === null ? null : round(Math.max(0, dailyUsd - used)),
      resetsAt: nextWallTime('00:00', now, this.timeZone) as number,
      // 한도와 같아도 다 쓴 것이다(0이면 아예 쓸 수 없다).
      exceeded: dailyUsd !== null && used >= dailyUsd,
    };
  }

  /** 다 썼으면 사람이 읽을 까닭, 아니면 null */
  blocked(userId: number): string | null {
    const s = this.status(userId);
    return s.exceeded ? limitMessage(s.resetsAt, this.timeZone) : null;
  }

  /** 새 실행을 시작하기 전에 부른다. 다 썼으면 429 daily_limit. */
  check(userId: number): void {
    const why = this.blocked(userId);
    if (why) throw new AppError('too_many', 'daily_limit', why);
  }

  /** 관리자가 회원 한도를 정한다. dailyUsd가 null이면 이 회원은 한도가 없다. 틀리면 400 bad_limit. */
  set(userId: number, raw: unknown): LimitStatus {
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const d = o?.dailyUsd;
    if (!o || !('dailyUsd' in o) || (d !== null && !(typeof d === 'number' && d >= 0 && d <= MAX_DAILY_USD)))
      throw new AppError(
        'invalid',
        'bad_limit',
        `dailyUsd는 0~${MAX_DAILY_USD} 사이 숫자 또는 null(한도 없음)이에요.`,
      );
    this.db
      .prepare(
        `INSERT INTO usage_limits(user_id, daily_usd, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET daily_usd = excluded.daily_usd, updated_at = excluded.updated_at`,
      )
      .run(userId, d as number | null, this.now());
    return this.status(userId);
  }

  /** 따로 정한 한도를 지우고 서버 기본값으로 되돌린다. */
  reset(userId: number): LimitStatus {
    this.db.prepare('DELETE FROM usage_limits WHERE user_id = ?').run(userId);
    return this.status(userId);
  }

  /** 오늘 이 회원에게 한도 알림을 처음 보내는 것이면 true를 돌려주고 보냈다고 남긴다(같은 날 두 번째부터 false). */
  firstNoticeToday(userId: number): boolean {
    const key = `limit_notice:${userId}`;
    const day = String(localDayStart(this.now(), this.timeZone));
    const r = this.db
      .prepare(
        'INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE kv.v != excluded.v',
      )
      .run(key, day);
    return Number(r.changes) > 0;
  }
}

/** 한도를 다 썼을 때 보여 줄 말. resetsAt을 그 시간대의 HH:MM으로 적는다. */
export function limitMessage(resetsAt: number, timeZone: string): string {
  const m = localMinutes(resetsAt, timeZone);
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return `오늘 쓸 수 있는 한도를 다 썼어요. ${hhmm}에 다시 열려요.`;
}

function round(usd: number): number {
  return Math.round(usd * 10000) / 10000;
}
