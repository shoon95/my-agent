import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

export type AskStatus = 'pending' | 'answered' | 'expired';
export const ASK_STATUSES: readonly AskStatus[] = ['pending', 'answered', 'expired'];

/**
 * 버튼 하나. remember가 있으면 사용자가 이 버튼을 고를 때 그 문장을 기억으로 남긴다(예: "앞으로 늘").
 * remember는 봇이 쓴 글이라, 앱은 버튼과 함께 "고르면 기억해요: …"로 꼭 보여 준다(사용자가 무엇에 동의하는지 보이게).
 */
export type AskOption = { label: string; remember?: string };

/** 봇이 사용자에게 보내는 묻기 카드 한 장(질문과 버튼 2~3개) */
export type Ask = {
  id: number;
  botId: string;
  question: string;
  options: AskOption[];
  status: AskStatus;
  /** 고른 버튼의 번호(0부터). 답하기 전에는 null */
  answer: number | null;
  createdAt: number;
  expiresAt: number;
  answeredAt: number | null;
};

/** 답을 기다리는 시간(하루). 지나면 만료되어 답할 수 없다. */
export const ASK_TTL_MS = 24 * 60 * 60 * 1000;
/** 한 봇이 답을 기다리게 둘 수 있는 카드 수. 넘으면 새 카드를 거절한다(카드를 쌓아 두지 않게). */
export const MAX_PENDING_PER_BOT = 5;
const MAX_QUESTION = 300;
const MAX_LABEL = 30;
const MAX_REMEMBER = 200;

type Row = {
  id: number;
  bot_id: string;
  question: string;
  options: string;
  status: AskStatus;
  answer: number | null;
  created_at: number;
  expires_at: number;
  answered_at: number | null;
};

const invalid = (msg: string) => new AppError('invalid', 'bad_ask', msg);

/** 질문과 버튼을 검사해 다듬는다. 잘못되면 모델이 고쳐 다시 부르도록 AppError를 던진다. */
export function cleanAsk(question: unknown, options: unknown): { question: string; options: AskOption[] } {
  const q = typeof question === 'string' ? question.trim() : '';
  if (!q || q.length > MAX_QUESTION) throw invalid(`question은 1~${MAX_QUESTION}자 글이에요.`);
  if (!Array.isArray(options) || options.length < 2 || options.length > 3)
    throw invalid('options는 버튼 2~3개 목록이에요.');
  const out = options.map((o) => {
    const label = typeof o?.label === 'string' ? o.label.trim() : '';
    if (!label || label.length > MAX_LABEL) throw invalid(`버튼 label은 1~${MAX_LABEL}자 글이에요.`);
    if (o.remember !== undefined && typeof o.remember !== 'string') throw invalid('remember는 글이에요.');
    const remember = typeof o.remember === 'string' ? o.remember.trim() : '';
    if (remember.length > MAX_REMEMBER) throw invalid(`remember는 ${MAX_REMEMBER}자까지예요.`);
    return remember ? { label, remember } : { label };
  });
  if (new Set(out.map((o) => o.label)).size !== out.length) throw invalid('버튼 label이 서로 달라야 해요.');
  return { question: q, options: out };
}

/** 한 사람의 묻기 카드. 만료는 읽거나 답할 때 시각을 보고 정리한다. */
export class AskStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly ttlMs: number;

  constructor(db: Db, userId: number, opts: { ttlMs?: number } = {}) {
    this.db = db;
    this.userId = userId;
    this.ttlMs = opts.ttlMs ?? ASK_TTL_MS;
  }

  /** 카드를 만든다. 이 봇이 답을 기다리는 카드가 이미 MAX_PENDING_PER_BOT장이면 거절한다. */
  create(botId: string, question: unknown, options: unknown, now = Date.now()): Ask {
    const c = cleanAsk(question, options);
    this.expireOld(now);
    const pending = this.db
      .prepare("SELECT COUNT(*) AS n FROM asks WHERE user_id = ? AND bot_id = ? AND status = 'pending'")
      .get(this.userId, botId) as { n: number };
    if (pending.n >= MAX_PENDING_PER_BOT)
      throw new AppError(
        'conflict',
        'too_many_asks',
        `답을 기다리는 카드가 이미 ${MAX_PENDING_PER_BOT}장이에요. 사용자가 답한 뒤에 다시 물어 주세요.`,
      );
    const r = this.db
      .prepare(
        `INSERT INTO asks(user_id, bot_id, question, options, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(this.userId, botId, c.question, JSON.stringify(c.options), now, now + this.ttlMs);
    return this.get(Number(r.lastInsertRowid), now) as Ask;
  }

  get(id: number, now = Date.now()): Ask | undefined {
    this.expireOld(now);
    const r = this.db.prepare('SELECT * FROM asks WHERE id = ? AND user_id = ?').get(id, this.userId) as
      | Row
      | undefined;
    return r && toAsk(r);
  }

  /** 최근 것부터 */
  list(opts: { status?: AskStatus; botId?: string; limit?: number } = {}, now = Date.now()): Ask[] {
    this.expireOld(now);
    const where = ['user_id = ?'];
    const args: (string | number)[] = [this.userId];
    if (opts.status) {
      where.push('status = ?');
      args.push(opts.status);
    }
    if (opts.botId) {
      where.push('bot_id = ?');
      args.push(opts.botId);
    }
    args.push(Math.min(opts.limit ?? 50, 200));
    return (
      this.db
        .prepare(`SELECT * FROM asks WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
        .all(...args) as Row[]
    ).map(toAsk);
  }

  /**
   * 버튼 choice를 고른다. 없는(다른 사람의) 카드면 undefined.
   * 이미 답했거나 만료됐으면 409, 없는 버튼 번호면 400. 같은 카드에 두 번 답할 수 없다.
   */
  answer(id: number, choice: number, now = Date.now()): Ask | undefined {
    if (!this.answerable(id, choice, now)) return undefined;
    const changes = this.db
      .prepare(
        "UPDATE asks SET status = 'answered', answer = ?, answered_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'",
      )
      .run(choice, now, id, this.userId).changes;
    if (!Number(changes)) throw new AppError('conflict', 'already_answered', '이미 답한 카드예요.');
    return this.get(id, now);
  }

  /** 답할 수 있는 카드와 버튼인지 본다(바꾸지 않는다). 없는 카드면 undefined, 만료·이미 답함은 409, 없는 버튼은 400. */
  answerable(id: number, choice: number, now = Date.now()): Ask | undefined {
    const cur = this.get(id, now);
    if (!cur) return undefined;
    if (cur.status === 'expired')
      throw new AppError('conflict', 'expired', '시간이 지나 답할 수 없는 카드예요.');
    if (cur.status === 'answered') throw new AppError('conflict', 'already_answered', '이미 답한 카드예요.');
    if (!Number.isInteger(choice) || choice < 0 || choice >= cur.options.length)
      throw new AppError('invalid', 'bad_choice', `choice는 0~${cur.options.length - 1} 중 하나예요.`);
    return cur;
  }

  /** 답을 되돌린다(답을 봇에게 넘기지 못했을 때, 다시 누를 수 있게). */
  reopen(id: number): void {
    this.db
      .prepare(
        "UPDATE asks SET status = 'pending', answer = NULL, answered_at = NULL WHERE id = ? AND user_id = ? AND status = 'answered'",
      )
      .run(id, this.userId);
  }

  private expireOld(now: number): void {
    this.db
      .prepare(
        "UPDATE asks SET status = 'expired' WHERE user_id = ? AND status = 'pending' AND expires_at <= ?",
      )
      .run(this.userId, now);
  }
}

/** 고른 답을 비서에게 넘길 사용자 메시지 */
export function answerText(ask: Ask): string {
  const opt = ask.answer === null ? undefined : ask.options[ask.answer];
  const lines = ['[묻기 카드에 답함]', `질문: ${ask.question}`, `고른 답: ${opt?.label ?? ''}`];
  if (opt?.remember) lines.push(`(이 답은 기억으로 남겼어요: ${opt.remember})`);
  return lines.join('\n');
}

function toAsk(r: Row): Ask {
  return {
    id: r.id,
    botId: r.bot_id,
    question: r.question,
    options: JSON.parse(r.options) as AskOption[],
    status: r.status,
    answer: r.answer,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    answeredAt: r.answered_at,
  };
}
