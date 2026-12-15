import type { Db } from '../../infra/db.ts';

/**
 * 메시지·실행이 어디서 시작했는지. routine은 루틴이 정해 둔 때에, webhook은 웹훅을 받아 루틴이 보낸 지시,
 * job은 맡긴 작업의 결과 보고다.
 */
export type MessageSource = 'chat' | 'routine' | 'webhook' | 'job';

export type Message = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  botId: string;
  source: MessageSource;
  createdAt: number;
};

type TokenUsage = { inputTokens: number; outputTokens: number; cacheReadTokens: number };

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
  source: MessageSource;
  created_at: number;
};

/** 대화 기록, 사용량, 세션 id를 SQLite에 읽고 쓴다. */
export class Store {
  private readonly db: Db;
  private readonly wake?: () => void;
  readonly userId: number;
  private readonly held = new Set<number>();

  /** 한 사람의 기록만 읽고 쓴다. 모든 질의에 user_id 조건이 붙는다. */
  constructor(db: Db, userId: number, wake?: () => void) {
    this.db = db;
    this.userId = userId;
    this.wake = wake;
  }

  addMessage(
    role: Message['role'],
    text: string,
    botId: string,
    now = Date.now(),
    source: MessageSource = 'chat',
  ): Message {
    const r = this.db
      .prepare(
        'INSERT INTO messages(user_id, role, text, bot_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(this.userId, role, text, botId, source, now);
    if (role === 'assistant' && (source === 'job' || (source === 'chat' && botId !== 'assistant')))
      this.wake?.();
    return { id: Number(r.lastInsertRowid), role, text, botId, source, createdAt: now };
  }

  deleteMessage(id: number): void {
    this.db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?').run(id, this.userId);
  }

  /** 조용히 끝날 수 있는 실행은 결과가 확정될 때까지 재접속한 대화에서도 지시를 숨긴다. */
  holdMessage(id: number): () => void {
    this.held.add(id);
    return () => this.held.delete(id);
  }

  /** 최신 limit개를 오래된 순서로. before를 주면 그 id보다 앞의 기록. */
  listMessages(botId: string, limit = 50, before?: number): Message[] {
    const count = limit + this.held.size;
    const rows = (
      before
        ? this.db
            .prepare(
              'SELECT * FROM messages WHERE user_id = ? AND bot_id = ? AND id < ? ORDER BY id DESC LIMIT ?',
            )
            .all(this.userId, botId, before, count)
        : this.db
            .prepare('SELECT * FROM messages WHERE user_id = ? AND bot_id = ? ORDER BY id DESC LIMIT ?')
            .all(this.userId, botId, count)
    ) as MessageRow[];
    const visible = this.held.size ? rows.filter((r) => !this.held.has(r.id)).slice(0, limit) : rows;
    return visible.reverse().map((r) => ({
      id: r.id,
      role: r.role,
      text: r.text,
      botId: r.bot_id,
      source: r.source,
      createdAt: r.created_at,
    }));
  }

  recordUsage(kind: string, model: string, u: TokenUsage, costUsd: number, now = Date.now()): number {
    const result = this.db
      .prepare(
        `INSERT INTO usage(user_id, kind, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(this.userId, kind, model, u.inputTokens, u.outputTokens, u.cacheReadTokens, costUsd, now);
    return Number(result.lastInsertRowid);
  }

  /** 호출 전에 하루 횟수에 넣는다. 답이 오면 같은 줄을 채우고, 실패하면 비용 0인 채로 둔다. */
  beginCheck(model: string, now: number) {
    const empty = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    const id = this.recordUsage('check', model, empty, 0, now);
    return (actualModel: string, u: TokenUsage, costUsd: number) => {
      this.db
        .prepare(
          `UPDATE usage SET model = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cost_usd = ?
           WHERE user_id = ? AND id = ?`,
        )
        .run(actualModel, u.inputTokens, u.outputTokens, u.cacheReadTokens, costUsd, this.userId, id);
    };
  }

  usageSince(since: number): UsageTotals {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS inputTokens,
                COALESCE(SUM(output_tokens), 0) AS outputTokens, COALESCE(SUM(cache_read_tokens), 0) AS cacheReadTokens,
                COALESCE(SUM(cost_usd), 0) AS costUsd
         FROM usage WHERE user_id = ? AND created_at >= ?`,
      )
      .get(this.userId, since) as UsageTotals;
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
    this.db
      .prepare('DELETE FROM kv WHERE k IN (?, ?)')
      .run(`session:${this.userId}:${botId}`, this.privateKey(botId));
  }

  private privateKey = (botId: string) => `session-private:${this.userId}:${botId}`;

  /**
   * 이 봇의 이어 갈 대화가 연결 서비스의 개인 내용(메일·파일 등)을 읽었을 수 있는지.
   * 표시가 없으면(이 표시가 생기기 전에 시작한 대화) 읽었다고 본다. 새 대화는 시작할 때 '읽지 않음'('0')을 적는다.
   */
  sessionReadPrivate(botId: string): boolean {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(this.privateKey(botId)) as
      | { v: string }
      | undefined;
    return r?.v !== '0';
  }

  /** 대화의 개인 내용 표시를 적는다('1' 읽음, '0' 읽지 않음). 대화 세션을 지우면(clearSession) 함께 지운다. */
  setSessionReadPrivate(botId: string, on: boolean): void {
    this.db
      .prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(this.privateKey(botId), on ? '1' : '0');
  }

  /**
   * 단톡방 실행의 개인 내용 표시를 적는다('1' 읽음, '0' 읽지 않음). 방 실행은 시작할 때 둘 중 하나를 적고,
   * 읽으면 '1'로 바꾼다. 그 실행의 답이 다음 봇의 프롬프트에 들어가면 처음부터 올린다.
   */
  setRunReadPrivate(runId: number, on: boolean): void {
    this.db
      .prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(this.runKey(runId), on ? '1' : '0');
  }

  /**
   * 이 실행들 중 개인 내용을 읽었을 수 있는 것이 있는지. 표시가 없는 실행(이 표시가 생기기 전의 방 실행)은
   * 읽었다고 본다. 모두 '0'일 때만 false.
   */
  runsReadPrivate(runIds: readonly number[]): boolean {
    const ids = [...new Set(runIds)];
    if (!ids.length) return false;
    const keys = ids.map((id) => this.runKey(id));
    const sql = `SELECT COUNT(*) AS n FROM kv WHERE k IN (${keys.map(() => '?').join(', ')}) AND v = '0'`;
    const r = this.db.prepare(sql).get(...keys) as { n: number };
    return r.n < ids.length;
  }

  private runKey = (runId: number) => `run-private:${this.userId}:${runId}`;

  getSession(botId: string): string | undefined {
    const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(`session:${this.userId}:${botId}`) as
      | { v: string }
      | undefined;
    return r?.v;
  }

  setSession(botId: string, sessionId: string): void {
    this.db
      .prepare('INSERT INTO kv(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(`session:${this.userId}:${botId}`, sessionId);
  }
}
