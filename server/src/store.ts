import type { Db } from './db.ts';

export type Message = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  botId: string;
  createdAt: number;
};

export type UsageTotals = {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
};

type MessageRow = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  bot_id: string;
  created_at: number;
};

/** 대화 기록, 사용량, 세션 id를 SQLite에 읽고 쓴다. */
export class Store {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  addMessage(role: Message['role'], text: string, botId: string, now = Date.now()): Message {
    const r = this.db
      .prepare('INSERT INTO messages(role, text, bot_id, created_at) VALUES (?, ?, ?, ?)')
      .run(role, text, botId, now);
    return { id: Number(r.lastInsertRowid), role, text, botId, createdAt: now };
  }

  /** 최신 limit개를 오래된 순서로. before를 주면 그 id보다 앞의 기록. */
  listMessages(botId: string, limit = 50, before?: number): Message[] {
    const rows = (
      before
        ? this.db
            .prepare('SELECT * FROM messages WHERE bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?')
            .all(botId, before, limit)
        : this.db
            .prepare('SELECT * FROM messages WHERE bot_id = ? ORDER BY id DESC LIMIT ?')
            .all(botId, limit)
    ) as MessageRow[];
    return rows.reverse().map((r) => ({
      id: r.id,
      role: r.role,
      text: r.text,
      botId: r.bot_id,
      createdAt: r.created_at,
    }));
  }

  recordUsage(
    kind: string,
    model: string,
    u: { inputTokens: number; outputTokens: number; cacheReadTokens: number },
    costUsd: number,
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO usage(kind, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kind, model, u.inputTokens, u.outputTokens, u.cacheReadTokens, costUsd, now);
  }

  usageSince(since: number): UsageTotals {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS inputTokens,
                COALESCE(SUM(output_tokens), 0) AS outputTokens, COALESCE(SUM(cache_read_tokens), 0) AS cacheReadTokens,
                COALESCE(SUM(cost_usd), 0) AS costUsd
         FROM usage WHERE created_at >= ?`,
      )
      .get(since) as UsageTotals;
    return { ...r, costUsd: Math.round(r.costUsd * 10000) / 10000 };
  }

  /** 여러 저장을 한 번에(전부 되거나 전부 안 되게) 한다. */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  clearSession(botId: string): void {
    this.db.prepare('DELETE FROM kv WHERE k = ?').run(`session:${botId}`);
  }

  getSession(botId: string): string | undefined {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(`session:${botId}`) as
      | { v: string }
      | undefined;
    return r?.v;
  }

  setSession(botId: string, sessionId: string): void {
    this.db
      .prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(`session:${botId}`, sessionId);
  }
}
