import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

/** 한 회원이 만들 수 있는 방 수 */
export const MAX_ROOMS = 20;
/** 한 방에 넣을 수 있는 봇 수 */
export const MAX_MEMBERS = 8;
const MAX_NAME = 40;

/** 단톡방. botIds는 넣은 순서다(판단이 실패하면 비서, 비서가 없으면 첫 멤버가 답한다). */
export type Room = {
  id: number;
  name: string;
  botIds: string[];
  /** 마지막 메시지 seq(메시지가 없으면 0) */
  lastSeq: number;
  createdAt: number;
  updatedAt: number;
};

/**
 * 방 메시지. seq는 방 안에서 1부터 하나씩 늘어난다.
 * role: user(이 회원), bot(멤버 봇, botId에 누구인지), system(서버 안내. 예: 턴 상한에 닿아 멈춤).
 */
export type RoomMessage = {
  roomId: number;
  seq: number;
  role: 'user' | 'bot' | 'system';
  botId: string | null;
  text: string;
  /** 이 메시지가 답하는 방 메시지 seq */
  replyTo: number | null;
  /** 봇 답이면 그 답을 만든 실행 id(이벤트 채널의 text·run 이벤트와 맞춰 볼 때 쓴다) */
  runId: number | null;
  createdAt: number;
};

type RoomRow = { id: number; name: string; created_at: number; updated_at: number; last_seq: number };
type MessageRow = {
  room_id: number;
  seq: number;
  role: RoomMessage['role'];
  bot_id: string | null;
  text: string;
  reply_to: number | null;
  run_id: number | null;
  created_at: number;
};

/** 한 회원의 방·멤버·방 메시지를 읽고 쓴다. 남의 방은 없는 방처럼 다룬다. */
export class RoomStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly hasBot: (id: string) => boolean;

  constructor(db: Db, userId: number, hasBot: (id: string) => boolean) {
    this.db = db;
    this.userId = userId;
    this.hasBot = hasBot;
  }

  list(): Room[] {
    const rows = this.db
      .prepare(`${SELECT_ROOM} WHERE r.user_id = ? ORDER BY r.id`)
      .all(this.userId) as RoomRow[];
    return rows.map((r) => this.toRoom(r));
  }

  get(id: number): Room | undefined {
    const r = this.db.prepare(`${SELECT_ROOM} WHERE r.user_id = ? AND r.id = ?`).get(this.userId, id) as
      | RoomRow
      | undefined;
    return r && this.toRoom(r);
  }

  /** 새 방 {name, botIds}. 방이 MAX_ROOMS개면 409 room_limit. */
  create(body: unknown, now = Date.now()): Room {
    const input = body && typeof body === 'object' ? (body as { name?: unknown; botIds?: unknown }) : {};
    const name = checkName(input.name);
    const botIds = this.checkMembers(input.botIds);
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE user_id = ?').get(this.userId) as {
      n: number;
    };
    if (count.n >= MAX_ROOMS)
      throw new AppError('conflict', 'room_limit', `방은 ${MAX_ROOMS}개까지 만들 수 있어요.`);
    return this.transaction(() => {
      const r = this.db
        .prepare('INSERT INTO rooms(user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(this.userId, name, now, now);
      const id = Number(r.lastInsertRowid);
      this.setMembers(id, botIds);
      return this.get(id) as Room;
    });
  }

  /** 이름·멤버를 고친다. 빠진 칸은 그대로 둔다. */
  update(id: number, body: unknown, now = Date.now()): Room {
    const cur = this.get(id);
    if (!cur) throw notFound();
    const input = body && typeof body === 'object' ? (body as { name?: unknown; botIds?: unknown }) : {};
    const name = input.name === undefined ? cur.name : checkName(input.name);
    const botIds = input.botIds === undefined ? undefined : this.checkMembers(input.botIds);
    return this.transaction(() => {
      this.db
        .prepare('UPDATE rooms SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(name, now, id, this.userId);
      if (botIds) this.setMembers(id, botIds);
      return this.get(id) as Room;
    });
  }

  remove(id: number): boolean {
    return (
      Number(this.db.prepare('DELETE FROM rooms WHERE id = ? AND user_id = ?').run(id, this.userId).changes) >
      0
    );
  }

  /**
   * 방 메시지를 남긴다. seq는 한 문장(INSERT … SELECT MAX+1)으로 정해 같은 방에서 겹치거나 거꾸로 가지 않는다.
   * 남의 방·없는 방이면 404.
   */
  add(
    roomId: number,
    m: Pick<RoomMessage, 'role' | 'botId' | 'text' | 'replyTo' | 'runId'>,
    now = Date.now(),
  ) {
    const r = this.db
      .prepare(
        `INSERT INTO room_messages(room_id, seq, role, bot_id, text, reply_to, run_id, created_at)
         SELECT r.id, COALESCE((SELECT MAX(seq) FROM room_messages WHERE room_id = r.id), 0) + 1, ?, ?, ?, ?, ?, ?
         FROM rooms r WHERE r.id = ? AND r.user_id = ?
         RETURNING *`,
      )
      .get(m.role, m.botId, m.text, m.replyTo, m.runId, now, roomId, this.userId) as MessageRow | undefined;
    if (!r) throw notFound();
    return toMessage(r);
  }

  message(roomId: number, seq: number): RoomMessage | undefined {
    const r = this.db
      .prepare(
        `SELECT m.* FROM room_messages m JOIN rooms r ON r.id = m.room_id
         WHERE r.user_id = ? AND m.room_id = ? AND m.seq = ?`,
      )
      .get(this.userId, roomId, seq) as MessageRow | undefined;
    return r && toMessage(r);
  }

  /** 최신 limit개를 오래된 순서로. before를 주면 그 seq보다 앞의 기록. */
  messages(roomId: number, limit = 50, before?: number): RoomMessage[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM room_messages m JOIN rooms r ON r.id = m.room_id
         WHERE r.user_id = ? AND m.room_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`,
      )
      .all(this.userId, roomId, before ?? Number.MAX_SAFE_INTEGER, limit) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  /** 이번 질문 뒤에 대기하는 사용자 글은 빼되 먼저 처리한 질문의 답과 봇끼리 이어 쓴 글은 남긴다. */
  turnMessages(roomId: number, userSeq: number, limit: number): RoomMessage[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM room_messages m JOIN rooms r ON r.id = m.room_id
         WHERE r.user_id = ? AND m.room_id = ? AND (m.seq <= ? OR m.role != 'user')
         ORDER BY m.seq DESC LIMIT ?`,
      )
      .all(this.userId, roomId, userSeq, limit) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  private checkMembers(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length === 0 || raw.some((id) => typeof id !== 'string'))
      throw new AppError('invalid', 'bad_members', 'botIds는 봇 id 목록이어야 하고 한 명 이상이어야 해요.');
    const ids = [...new Set(raw as string[])];
    if (ids.length > MAX_MEMBERS)
      throw new AppError('invalid', 'too_many_members', `방에는 봇을 ${MAX_MEMBERS}명까지 넣을 수 있어요.`);
    const unknown = ids.find((id) => !this.hasBot(id));
    if (unknown) throw new AppError('invalid', 'unknown_bot', `없는 봇이에요: ${unknown}`);
    return ids;
  }

  private setMembers(roomId: number, botIds: string[]): void {
    this.db.prepare('DELETE FROM room_members WHERE room_id = ?').run(roomId);
    const insert = this.db.prepare(
      'INSERT INTO room_members(room_id, user_id, bot_id, position) VALUES (?, ?, ?, ?)',
    );
    for (const [i, id] of botIds.entries()) insert.run(roomId, this.userId, id, i);
  }

  private toRoom(r: RoomRow): Room {
    const members = this.db
      .prepare('SELECT bot_id FROM room_members WHERE room_id = ? ORDER BY position')
      .all(r.id) as { bot_id: string }[];
    return {
      id: r.id,
      name: r.name,
      botIds: members.map((m) => m.bot_id),
      lastSeq: r.last_seq,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private transaction<T>(fn: () => T): T {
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
}

const SELECT_ROOM = `SELECT r.*, COALESCE((SELECT MAX(seq) FROM room_messages WHERE room_id = r.id), 0) AS last_seq
  FROM rooms r`;

const notFound = () => new AppError('not_found', 'not_found', '없는 방이에요.');

function checkName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || [...name].length > MAX_NAME)
    throw new AppError('invalid', 'bad_name', `방 이름은 1~${MAX_NAME}자로 정해 주세요.`);
  return name;
}

function toMessage(r: MessageRow): RoomMessage {
  return {
    roomId: r.room_id,
    seq: r.seq,
    role: r.role,
    botId: r.bot_id,
    text: r.text,
    replyTo: r.reply_to,
    runId: r.run_id,
    createdAt: r.created_at,
  };
}
