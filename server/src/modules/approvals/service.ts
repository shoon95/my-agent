import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import { ASK_TTL_MS } from '../bots/permissions.ts';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

/** 봇이 도구를 쓰기 전에 사용자에게 받는 승인 한 건 */
export type Approval = {
  id: number;
  runId: number;
  botId: string;
  tool: string;
  input: unknown;
  /** 왜 승인을 묻는지(사용자에게 보인다) */
  reason: string;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
};

export const APPROVAL_STATUSES: readonly ApprovalStatus[] = ['pending', 'approved', 'denied', 'expired'];

type Row = {
  id: number;
  run_id: number;
  bot_id: string;
  tool: string;
  input: string;
  reason: string;
  status: ApprovalStatus;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
};

type Waiter = { resolve: (ok: boolean) => void; notify: (a: Approval) => void; timer: NodeJS.Timeout };

/**
 * 한 사람의 승인 요청. request는 pending을 만들고 사용자가 정하거나 시간이 지날 때까지 기다린다.
 * 기다리는 봇은 메모리에만 있으므로 서버가 다시 뜨면 남은 pending은 expireStale로 닫는다.
 */
export class ApprovalService {
  private readonly db: Db;
  private readonly wake?: () => void;
  private readonly userId: number;
  private readonly ttlMs: number;
  private readonly waiting = new Map<number, Waiter>();

  /** 한 사람의 승인만 다룬다. expireStale만 서버 전체를 본다. */
  constructor(db: Db, userId: number, opts: { ttlMs?: number; wake?: () => void } = {}) {
    this.db = db;
    this.userId = userId;
    this.wake = opts.wake;
    this.ttlMs = opts.ttlMs ?? ASK_TTL_MS;
  }

  /** pending을 만들고 notify로 알린 뒤, 승인되면 true, 거절·만료되면 false. 결정도 notify로 알린다. */
  request(
    runId: number,
    botId: string,
    tool: string,
    input: unknown,
    reason: string,
    notify: (a: Approval) => void = () => {},
    now = Date.now(),
  ): Promise<boolean> {
    const r = this.db
      .prepare(
        `INSERT INTO approvals(user_id, run_id, bot_id, tool, input, reason, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(this.userId, runId, botId, tool, JSON.stringify(input ?? null), reason, now, now + this.ttlMs);
    const id = Number(r.lastInsertRowid);
    this.wake?.();
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.expire(id), this.ttlMs);
      timer.unref();
      this.waiting.set(id, { resolve, notify, timer });
      notify(this.get(id) as Approval);
    });
  }

  /** 사용자의 결정. 없는(다른 사람의) 요청이면 undefined, 이미 정해졌으면 409. */
  decide(id: number, approve: boolean, now = Date.now()): Approval | undefined {
    if (!this.get(id)) return undefined;
    const changes = this.db
      .prepare(
        "UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ?",
      )
      .run(approve ? 'approved' : 'denied', now, id, this.userId, now).changes;
    if (!Number(changes)) {
      // 만료 타이머보다 결정이 먼저 도착해도 기한을 지킨다. 이미 끝난 요청은 바뀌지 않는다.
      this.expire(id, now);
      throw new AppError('conflict', 'already_decided', '이미 처리된 승인 요청이에요.');
    }
    return this.settle(id);
  }

  get(id: number): Approval | undefined {
    const r = this.db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(id, this.userId) as
      | Row
      | undefined;
    return r && toApproval(r);
  }

  /** 최근 것부터 */
  list(opts: { status?: ApprovalStatus; limit?: number } = {}): Approval[] {
    const limit = Math.min(opts.limit ?? 50, 200);
    const rows = (
      opts.status
        ? this.db
            .prepare('SELECT * FROM approvals WHERE user_id = ? AND status = ? ORDER BY id DESC LIMIT ?')
            .all(this.userId, opts.status, limit)
        : this.db
            .prepare('SELECT * FROM approvals WHERE user_id = ? ORDER BY id DESC LIMIT ?')
            .all(this.userId, limit)
    ) as Row[];
    return rows.map(toApproval);
  }

  /** 서버가 꺼져 기다리던 봇이 사라진 pending은 만료로 닫는다(서버가 뜰 때 한 번). */
  expireStale(now = Date.now()): number {
    return Number(
      this.db
        .prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending'")
        .run(now).changes,
    );
  }

  /**
   * 실행이 끝났는데 남은 pending은 만료로 닫는다. 기다리던 봇은 false로 풀리고 결정을 notify로 알린다.
   * 닫은 뒤 사용자가 정하려 하면 decide가 409(이미 처리됨)를 낸다. 닫은 건수를 돌려준다.
   */
  expireRun(runId: number, now = Date.now()): number {
    const rows = this.db
      .prepare("SELECT id FROM approvals WHERE run_id = ? AND user_id = ? AND status = 'pending'")
      .all(runId, this.userId) as { id: number }[];
    return rows.filter((r) => this.expire(r.id, now)).length;
  }

  private expire(id: number, now = Date.now()): boolean {
    const changes = this.db
      .prepare(
        "UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
      )
      .run(now, id, this.userId).changes;
    if (!Number(changes)) return false;
    this.settle(id);
    return true;
  }

  /** 기다리는 봇에게 결정을 넘기고 알린다. */
  private settle(id: number): Approval {
    const a = this.get(id) as Approval;
    const w = this.waiting.get(id);
    if (w) {
      this.waiting.delete(id);
      clearTimeout(w.timer);
      try {
        w.notify(a);
      } catch (e) {
        console.error('승인 알림 실패:', e);
      }
      w.resolve(a.status === 'approved');
    }
    return a;
  }
}

function toApproval(r: Row): Approval {
  return {
    id: r.id,
    runId: r.run_id,
    botId: r.bot_id,
    tool: r.tool,
    input: JSON.parse(r.input),
    reason: r.reason,
    status: r.status,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    decidedAt: r.decided_at,
  };
}
