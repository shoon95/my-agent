import type { Db } from '../../infra/db.ts';

export type TaskStatus = 'running' | 'waiting_approval' | 'done' | 'failed';

export type Task = {
  id: number;
  botId: string;
  /** 맡긴 봇(예: 비서) */
  fromBotId: string;
  title: string;
  input: string;
  status: TaskStatus;
  result: string | null;
  createdAt: number;
  updatedAt: number;
};

type Row = {
  id: number;
  bot_id: string;
  from_bot_id: string;
  title: string;
  input: string;
  status: TaskStatus;
  result: string | null;
  created_at: number;
  updated_at: number;
};

const MAX_RESULT = 4000;

/** 봇에게 맡긴 일. 위임이 시작되면 running, 결과가 오면 done 또는 failed. */
export class TaskStore {
  private readonly db: Db;
  private readonly wake?: () => void;

  private readonly userId: number;

  /** 한 사람의 일만 다룬다. failStale만 서버 전체를 본다. */
  constructor(db: Db, userId: number, wake?: () => void) {
    this.db = db;
    this.userId = userId;
    this.wake = wake;
  }

  start(botId: string, fromBotId: string, title: string, input: string, now = Date.now()): Task {
    const r = this.db
      .prepare(
        `INSERT INTO tasks(user_id, bot_id, from_bot_id, title, input, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(this.userId, botId, fromBotId, title, input, now, now);
    return this.get(Number(r.lastInsertRowid)) as Task;
  }

  finish(id: number, ok: boolean, result: string, now = Date.now()): Task | undefined {
    const changed = this.db
      .prepare(
        'UPDATE tasks SET status = ?, result = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = ?',
      )
      .run(ok ? 'done' : 'failed', result.slice(0, MAX_RESULT), now, id, this.userId, 'running').changes;
    if (changed) this.wake?.();
    return this.get(id);
  }

  /** 서버가 꺼지는 등으로 끝나지 못한 일은 실패로 정리한다(서버가 뜰 때 한 번). */
  failStale(now = Date.now()): number {
    return Number(
      this.db
        .prepare(
          "UPDATE tasks SET status = 'failed', result = '서버가 다시 시작돼서 끝나지 못했어요.', updated_at = ? WHERE status = 'running'",
        )
        .run(now).changes,
    );
  }

  get(id: number): Task | undefined {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, this.userId) as
      | Row
      | undefined;
    return r && toTask(r);
  }

  list(opts: { status?: TaskStatus; limit?: number } = {}): Task[] {
    const limit = Math.min(opts.limit ?? 50, 200);
    const rows = (
      opts.status
        ? this.db
            .prepare('SELECT * FROM tasks WHERE user_id = ? AND status = ? ORDER BY id DESC LIMIT ?')
            .all(this.userId, opts.status, limit)
        : this.db
            .prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY id DESC LIMIT ?')
            .all(this.userId, limit)
    ) as Row[];
    return rows.map(toTask);
  }
}

function toTask(r: Row): Task {
  return {
    id: r.id,
    botId: r.bot_id,
    fromBotId: r.from_bot_id,
    title: r.title,
    input: r.input,
    status: r.status,
    result: r.result,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
