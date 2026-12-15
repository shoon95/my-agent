import type { Db } from '../../infra/db.ts';

/** 저장 알림은 힌트다. 이미 처리했거나 트랜잭션을 취소했거나 승인이 끝난 일로는 깨우지 않는다. */
export function hasWakeNews(db: Db, userId: number, since: number, until: number): boolean {
  const w = [userId, since, until] as const;
  return !!db
    .prepare(`
    SELECT 1 FROM tasks WHERE user_id = ? AND updated_at > ? AND updated_at <= ? AND status IN ('done', 'failed')
    UNION ALL
    SELECT 1 FROM approvals WHERE user_id = ? AND created_at > ? AND created_at <= ? AND status = 'pending' AND expires_at > ?
    UNION ALL
    SELECT 1 FROM messages WHERE user_id = ? AND created_at > ? AND created_at <= ? AND role = 'assistant'
      AND (source = 'job' OR (source = 'chat' AND bot_id != 'assistant'))
    UNION ALL
    SELECT 1 FROM room_messages m JOIN rooms r ON r.id = m.room_id
      WHERE r.user_id = ? AND m.created_at > ? AND m.created_at <= ? AND m.role = 'bot' AND m.bot_id != 'assistant'
    LIMIT 1`)
    .get(...w, ...w, until + 1, ...w, ...w);
}

/** 회원마다 첫 소식에서 2초를 센다. 새 소식이 계속 와도 끝을 미루지 않는다. */
export class WakeQueue {
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly deferred = new Map<number, boolean>();
  private readonly run: (userId: number, sweep: boolean) => void;

  constructor(run: (userId: number, sweep: boolean) => void) {
    this.run = run;
  }

  hasPending(userId: number): boolean {
    return this.timers.has(userId) || this.deferred.has(userId);
  }

  signal(userId: number): void {
    if (this.timers.has(userId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(userId);
      this.dispatch(userId);
    }, 2_000);
    this.timers.set(userId, timer.unref());
  }

  defer(userId: number, sweep: boolean): void {
    this.deferred.set(userId, sweep || !!this.deferred.get(userId));
  }

  retry(): void {
    for (const id of [...this.deferred.keys()]) if (!this.timers.has(id)) this.dispatch(id);
  }

  private dispatch(userId: number): void {
    const sweep = this.deferred.get(userId) ?? false;
    this.deferred.delete(userId);
    try {
      this.run(userId, sweep);
    } catch (e) {
      this.defer(userId, sweep);
      console.error('비서 소식 확인 실패:', (e as Error).name);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.deferred.clear();
  }
}
