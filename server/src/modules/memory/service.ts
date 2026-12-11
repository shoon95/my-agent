import type { AgentRunner } from '../../adapters/claude/runner.ts';
import type { Db } from '../../infra/db.ts';
import type { Store } from '../messages/store.ts';

export type Memory = { id: number; content: string; category: string; createdAt: number; updatedAt: number };

export const CATEGORIES = ['profile', 'preference', 'schedule', 'project', 'relationship', 'other'] as const;

/** 추출 모델이 돌려주는 변경. 새 사실은 add, 바뀐 사실은 update, 틀린·지난 사실은 delete. */
export type MemoryOp =
  | { op: 'add'; content: string; category: string }
  | { op: 'update'; id: number; content: string }
  | { op: 'delete'; id: number };

/** 시스템 프롬프트에 넣을 기억의 최대 개수와 글자 수 */
const PROMPT_LIMIT = 60;
const PROMPT_CHARS = 4000;
const MAX_CONTENT = 300;

type Row = { id: number; content: string; category: string; created_at: number; updated_at: number };

/**
 * 대화에서 사용자에 대한 사실을 뽑아 기억으로 쌓는다.
 * 대화가 끝날 때마다 haiku가 기존 기억과 새 대화를 보고 더하기·고치기·지우기를 정한다.
 */
export class MemoryService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly db: Db;
  private readonly store: Store;
  private readonly runner: AgentRunner;
  private readonly opts: { model: string; cwd: string };
  private readonly userId: number;

  /** 기억은 store의 사람(userId) 것만 다룬다. */
  constructor(db: Db, store: Store, runner: AgentRunner, opts: { model: string; cwd: string }) {
    this.db = db;
    this.store = store;
    this.runner = runner;
    this.opts = opts;
    this.userId = store.userId;
  }

  list(): Memory[] {
    return (
      this.db
        .prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
        .all(this.userId) as Row[]
    ).map(toMemory);
  }

  remove(id: number): boolean {
    return (
      this.db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(id, this.userId).changes > 0
    );
  }

  /** 비서 시스템 프롬프트에 넣을 기억 목록. 최근에 바뀐 것부터 한도 안에서. */
  promptBlock(): string {
    const lines: string[] = [];
    let size = 0;
    for (const m of this.list().slice(0, PROMPT_LIMIT)) {
      const line = `- (${m.category}) ${m.content}`;
      if (size + line.length > PROMPT_CHARS) break;
      lines.push(line);
      size += line.length;
    }
    return lines.length ? `사용자에 대해 기억하는 것:\n${lines.join('\n')}` : '';
  }

  /** 대화 한 번을 보고 기억을 고친다. 차례로 하나씩 처리하고, 실패해도 대화에는 영향이 없다. */
  learn(userText: string, assistantText: string): Promise<void> {
    const job = this.queue.then(() => this.extract(userText, assistantText));
    this.queue = job.catch((e) => console.error('기억 추출 실패:', (e as Error).message));
    return job.catch(() => {});
  }

  private async extract(userText: string, assistantText: string): Promise<void> {
    const existing = this.list();
    let done: {
      text: string;
      model: string;
      costUsd: number;
      usage: Parameters<Store['recordUsage']>[2];
    } | null = null;
    for await (const e of this.runner.run({
      prompt: buildPrompt(existing, userText, assistantText),
      systemPrompt:
        '너는 개인 비서의 기억 정리 담당이다. 사용자에 대한 오래 쓸 사실만 골라 JSON으로만 답한다. 다른 말은 쓰지 않는다.',
      model: this.opts.model,
      grants: [],
      cwd: this.opts.cwd,
      maxTurns: 1,
      persistSession: false,
    })) {
      if (e.type === 'done') done = e;
      // 모델 이름이 틀리거나 한도에 걸려 error로 끝나면 원인을 남긴다(기억이 안 쌓이는 이유를 알 수 있게).
      else if (e.type === 'error') console.error('기억 추출 실패:', e.message);
    }
    if (!done) return;
    this.store.recordUsage('memory', done.model, done.usage, done.costUsd);
    this.apply(parseOps(done.text), new Set(existing.map((m) => m.id)));
  }

  /** 모델 출력에서 나온 변경을 적용한다. 없는 id나 잘못된 값은 버린다. */
  apply(ops: MemoryOp[], knownIds: Set<number>, now = Date.now()): void {
    for (const op of ops) {
      if (op.op === 'add') {
        this.add(op.content, op.category, now);
      } else if (op.op === 'update' && knownIds.has(op.id)) {
        const content = clean(op.content);
        if (content) {
          this.db
            .prepare('UPDATE memories SET content = ?, updated_at = ? WHERE id = ? AND user_id = ?')
            .run(content, now, op.id, this.userId);
        }
      } else if (op.op === 'delete' && knownIds.has(op.id)) {
        this.remove(op.id);
      }
    }
  }

  /** 하나를 더하고 새 id를 돌려준다. 내용이 비었거나 같은 내용이 이미 있으면 더하지 않고 null. */
  add(raw: unknown, rawCategory: unknown, now = Date.now()): number | null {
    const content = clean(raw);
    if (!content || this.hasSame(content)) return null;
    const category = (CATEGORIES as readonly string[]).includes(rawCategory as string)
      ? rawCategory
      : 'other';
    return Number(
      this.db
        .prepare(
          'INSERT INTO memories(user_id, content, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(this.userId, content, category as string, now, now).lastInsertRowid,
    );
  }

  private hasSame(content: string): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM memories WHERE user_id = ? AND content = ?')
      .get(this.userId, content);
  }
}

function toMemory(r: Row): Memory {
  return {
    id: r.id,
    content: r.content,
    category: r.category,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function clean(s: unknown): string {
  return typeof s === 'string' ? s.trim().slice(0, MAX_CONTENT) : '';
}

function buildPrompt(existing: Memory[], userText: string, assistantText: string): string {
  const known = existing.length
    ? existing.map((m) => `${m.id}: (${m.category}) ${m.content}`).join('\n')
    : '(없음)';
  return `기존 기억:
${known}

방금 대화:
사용자: ${userText}
비서: ${assistantText}

할 일: 사용자에 대해 앞으로도 쓸모 있는 사실(신상, 취향, 일정 패턴, 진행 중인 일, 주변 사람)만 고른다.
- 새 사실은 add, 기존 기억이 바뀌었으면 update(id), 틀렸거나 끝난 일이면 delete(id).
- 이번 대화에만 해당하는 일, 비서가 한 말, 이미 있는 사실은 넣지 않는다.
- 각 사실은 한 문장, 한국어. category는 ${CATEGORIES.join(', ')} 중 하나.
- 바꿀 것이 없으면 빈 배열.
답 형식(JSON만): {"ops": [{"op":"add","content":"...","category":"preference"}, {"op":"update","id":3,"content":"..."}, {"op":"delete","id":5}]}`;
}

/** 모델 출력에서 JSON을 꺼낸다. 코드 블록이나 앞뒤 말이 붙어도 첫 { … } 를 읽는다. 못 읽으면 빈 목록. */
export function parseOps(text: string): MemoryOp[] {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const data = JSON.parse(text.slice(start, end + 1)) as { ops?: unknown };
    if (!Array.isArray(data.ops)) return [];
    return data.ops.filter((o): o is MemoryOp => {
      if (!o || typeof o !== 'object') return false;
      const op = (o as { op?: unknown }).op;
      const id = (o as { id?: unknown }).id;
      if (op === 'add') return typeof (o as { content?: unknown }).content === 'string';
      if (op === 'update')
        return Number.isInteger(id) && typeof (o as { content?: unknown }).content === 'string';
      if (op === 'delete') return Number.isInteger(id);
      return false;
    });
  } catch {
    return [];
  }
}
