import type { Db } from '../../infra/db.ts';
import type { MessageSource } from '../messages/store.ts';

export type RunStatus = 'queued' | 'running' | 'done' | 'failed';

/** 봇 대화 한 번(사용자 메시지 하나에 답하기)의 진행 상태. queued → running → done·failed, queued → failed. */
export type Run = {
  id: number;
  botId: string;
  /** chat: 사용자가 보낸 메시지, routine: 루틴이 보낸 지시 */
  source: MessageSource;
  status: RunStatus;
  /** 방에서 돈 실행이면 방 id. 그때 userMessageId·replyMessageId는 그 방 메시지의 seq다. */
  roomId: number | null;
  userMessageId: number;
  replyMessageId: number | null;
  /** 실패했을 때 사용자에게 보인 오류 문장 */
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

type Row = {
  id: number;
  bot_id: string;
  source: MessageSource;
  status: RunStatus;
  room_id: number | null;
  user_message_id: number;
  reply_message_id: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
};

const MAX_ERROR = 1000;

/** 대화 실행 기록. 상태는 정해진 순서로만 바뀐다(바뀌지 않았으면 undefined). */
export class RunStore {
  private readonly db: Db;
  private readonly userId: number;

  /** 한 사람의 실행만 다룬다. failStale만 서버 전체를 본다. */
  constructor(db: Db, userId: number) {
    this.db = db;
    this.userId = userId;
  }

  create(
    botId: string,
    userMessageId: number,
    now = Date.now(),
    source: MessageSource = 'chat',
    proactive = false,
    roomId: number | null = null,
  ): Run {
    const r = this.db
      .prepare(
        `INSERT INTO runs(user_id, bot_id, source, proactive, status, user_message_id, room_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      )
      .run(this.userId, botId, source, proactive ? 1 : 0, userMessageId, roomId, now, now);
    return this.get(Number(r.lastInsertRowid)) as Run;
  }

  start(id: number, now = Date.now()): Run | undefined {
    return this.changed(
      this.db
        .prepare(
          "UPDATE runs SET status = 'running', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'queued'",
        )
        .run(now, id, this.userId).changes,
      id,
    );
  }

  /** replyMessageId가 null이면 남길 답이 없이(조용히) 끝난 실행이다. */
  finish(id: number, replyMessageId: number | null, now = Date.now()): Run | undefined {
    return this.changed(
      this.db
        .prepare(
          `UPDATE runs SET status = 'done', reply_message_id = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND status = 'running'`,
        )
        .run(replyMessageId, now, id, this.userId).changes,
      id,
    );
  }

  fail(id: number, error: string, now = Date.now()): Run | undefined {
    return this.changed(
      this.db
        .prepare(
          `UPDATE runs SET status = 'failed', error = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND status IN ('queued', 'running')`,
        )
        .run(error.slice(0, MAX_ERROR), now, id, this.userId).changes,
      id,
    );
  }

  get(id: number): Run | undefined {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ? AND user_id = ?').get(id, this.userId) as
      | Row
      | undefined;
    return r && toRun(r);
  }

  /** 기다리거나 도는 실행. 오래된 것부터. */
  listActive(): Run[] {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE user_id = ? AND status IN ('queued', 'running') ORDER BY id")
      .all(this.userId) as Row[];
    return rows.map(toRun);
  }

  /** 서버가 꺼지는 등으로 끝나지 못한 실행은 실패로 정리한다(서버가 뜰 때 한 번). */
  failStale(now = Date.now()): number {
    return Number(
      this.db
        .prepare(
          `UPDATE runs SET status = 'failed', error = '서버가 다시 시작돼서 답을 끝내지 못했어요.', updated_at = ?
           WHERE status IN ('queued', 'running')`,
        )
        .run(now).changes,
    );
  }

  private changed(changes: number | bigint, id: number): Run | undefined {
    return Number(changes) > 0 ? this.get(id) : undefined;
  }
}

function toRun(r: Row): Run {
  return {
    id: r.id,
    botId: r.bot_id,
    source: r.source,
    status: r.status,
    roomId: r.room_id,
    userMessageId: r.user_message_id,
    replyMessageId: r.reply_message_id,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
