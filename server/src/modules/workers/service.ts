/**
 * 작업자: 회원의 컴퓨터(맥북, Mac mini, 집 서버)에서 도는 작업자 프로그램.
 * 회원이 등록하면 작업자 토큰(wk_...)을 한 번만 준다. 작업자는 그 토큰으로 스트림을 열고 30초마다 하트비트를 보낸다.
 * 작업자 토큰은 회원 세션과 따로다. DB에는 SHA-256 해시만 둔다.
 */
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

/** 한 회원이 둘 수 있는 작업자 수 */
export const MAX_WORKERS = 10;
export const MAX_WORKER_NAME = 40;
/** 작업자가 보내는 정보(os, hostname, version 등)의 JSON 크기 상한 */
export const MAX_INFO_BYTES = 2048;
/** 작업자가 하트비트를 보내는 간격 */
export const HEARTBEAT_SEC = 30;
/** 마지막 하트비트에서 이만큼 지나면 꺼짐이다(하트비트 3번을 놓침). */
export const OFFLINE_AFTER_MS = 90_000;
/** 꺼짐을 확인하는 간격. 끈 뒤 늦어도 OFFLINE_AFTER_MS + SWEEP_MS = 2분 안에 꺼짐이 된다. */
export const SWEEP_MS = 30_000;

/** 회원에게 보이는 작업자. 토큰은 들어 있지 않다. */
export type Worker = {
  id: number;
  name: string;
  online: boolean;
  lastSeenAt: number | null;
  /** 지금 스트림이 열려 있으면 연 시각, 아니면 null */
  connectedAt: number | null;
  info: Record<string, unknown> | null;
};

/** 작업자 토큰으로 확인한 작업자 */
export type WorkerAuth = { id: number; userId: number };

/** 작업자 스트림 연결. close를 부르면 연결을 닫고, send는 이벤트를 보낸다(연결이 끊겼으면 false). */
export type WorkerLink = { close(): void; send?(event: string, data: unknown): boolean };

type Row = {
  id: number;
  user_id: number;
  name: string;
  info: string | null;
  last_seen_at: number | null;
  connected_at: number | null;
};

/**
 * 모든 회원의 작업자, 열린 스트림, 살아 있음 판정. 작업자 토큰으로 찾을 때 회원을 모르므로 회원별로 나누지 않는다.
 * 켜짐·꺼짐이 바뀌면 publish로 그 회원의 이벤트 채널에 `worker {id, online}`을 보낸다(바뀔 때만 한 번).
 */
export class Workers {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly publish: (userId: number, type: string, data: unknown) => void;
  /** 작업자별로 마지막에 알린 켜짐 상태. 없으면 꺼짐으로 본다. */
  private readonly state = new Map<number, { userId: number; online: boolean }>();
  private readonly links = new Map<number, WorkerLink>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    db: Db,
    opts: { now: () => number; publish: (userId: number, type: string, data: unknown) => void },
  ) {
    this.db = db;
    this.now = opts.now;
    this.publish = opts.publish;
    // 서버가 다시 떴으면 예전 연결은 모두 끊겼다.
    db.prepare('UPDATE workers SET connected_at = NULL').run();
    // 다시 뜨기 직전까지 켜져 있던 작업자는 켜짐으로 알린 것으로 두어, 이후 꺼지면 sweep이 꺼짐을 알린다.
    const seen = db
      .prepare('SELECT id, user_id, last_seen_at FROM workers WHERE last_seen_at IS NOT NULL')
      .all() as Pick<Row, 'id' | 'user_id' | 'last_seen_at'>[];
    for (const r of seen)
      if (this.isOnline(r.last_seen_at)) this.state.set(r.id, { userId: r.user_id, online: true });
  }

  list(userId: number): Worker[] {
    const rows = this.db
      .prepare('SELECT * FROM workers WHERE user_id = ? ORDER BY name COLLATE NOCASE, id')
      .all(userId) as Row[];
    return rows.map((r) => this.toWorker(r));
  }

  get(userId: number, id: number): Worker | undefined {
    const r = this.row(userId, id);
    return r && this.toWorker(r);
  }

  /** 새 작업자 {name}. 토큰 원문은 이때 한 번만 돌려준다. */
  create(userId: number, raw: unknown): { worker: Worker; token: string } {
    const name = checkName(input(raw).name);
    this.checkName(userId, name);
    const n = this.db.prepare('SELECT COUNT(*) AS n FROM workers WHERE user_id = ?').get(userId) as {
      n: number;
    };
    if (n.n >= MAX_WORKERS)
      throw new AppError('conflict', 'worker_limit', `컴퓨터는 ${MAX_WORKERS}대까지 등록할 수 있어요.`);
    const token = newToken();
    const r = this.db
      .prepare('INSERT INTO workers(user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(userId, name, sha256(token), this.now());
    return { worker: this.get(userId, Number(r.lastInsertRowid)) as Worker, token };
  }

  /** 이름 바꾸기 {name} */
  rename(userId: number, id: number, raw: unknown): Worker {
    if (!this.row(userId, id)) throw notFound();
    const name = checkName(input(raw).name);
    this.checkName(userId, name, id);
    this.db.prepare('UPDATE workers SET name = ? WHERE user_id = ? AND id = ?').run(name, userId, id);
    return this.get(userId, id) as Worker;
  }

  /** 작업자를 지우고 열린 연결도 끊는다. 프로젝트에 붙인 기록도 함께 지워진다(외래 키 CASCADE). */
  remove(userId: number, id: number): boolean {
    const r = this.db.prepare('DELETE FROM workers WHERE user_id = ? AND id = ?').run(userId, id);
    if (!r.changes) return false;
    this.state.delete(id);
    this.drop(id);
    return true;
  }

  /** 토큰을 다시 만든다. 예전 토큰은 바로 무효가 되고, 그 토큰으로 열린 연결도 끊는다. */
  rotate(userId: number, id: number): string {
    if (!this.row(userId, id)) throw notFound();
    const token = newToken();
    this.db
      .prepare('UPDATE workers SET token_hash = ? WHERE user_id = ? AND id = ?')
      .run(sha256(token), userId, id);
    this.drop(id);
    return token;
  }

  /** `Authorization: Bearer wk_...`로 작업자를 찾는다. 회원 세션 토큰이나 모르는 토큰이면 null. */
  authenticate(header: string | undefined): WorkerAuth | null {
    const m = /^Bearer (wk_[A-Za-z0-9_-]+)$/.exec(header ?? '');
    if (!m) return null;
    const r = this.db.prepare('SELECT id, user_id FROM workers WHERE token_hash = ?').get(sha256(m[1])) as
      | { id: number; user_id: number }
      | undefined;
    return r ? { id: r.id, userId: r.user_id } : null;
  }

  /** 하트비트 {info?}. 마지막으로 본 시각을 갱신하고, info가 오면 저장한다. */
  heartbeat(auth: WorkerAuth, raw: unknown): { ok: true; serverTime: number } {
    const info = checkInfo(input(raw).info);
    const now = this.now();
    if (info === undefined)
      this.db.prepare('UPDATE workers SET last_seen_at = ? WHERE id = ?').run(now, auth.id);
    else
      this.db.prepare('UPDATE workers SET last_seen_at = ?, info = ? WHERE id = ?').run(now, info, auth.id);
    this.judge(auth.id);
    return { ok: true, serverTime: now };
  }

  /**
   * 스트림이 열렸다. 같은 작업자의 예전 연결은 닫는다(작업자 하나 = 연결 하나). 연결도 살아 있음으로 센다.
   * 돌려준 함수는 연결이 닫힐 때 부른다.
   */
  connect(auth: WorkerAuth, link: WorkerLink): () => void {
    this.drop(auth.id);
    this.links.set(auth.id, link);
    const now = this.now();
    this.db
      .prepare('UPDATE workers SET connected_at = ?, last_seen_at = ? WHERE id = ?')
      .run(now, now, auth.id);
    this.judge(auth.id);
    return () => {
      if (this.links.get(auth.id) !== link) return;
      this.links.delete(auth.id);
      this.db.prepare('UPDATE workers SET connected_at = NULL WHERE id = ?').run(auth.id);
    };
  }

  /** 이 작업자의 열린 스트림으로 이벤트를 보낸다. 스트림이 없거나 끊겼으면 false. */
  send(id: number, event: string, data: unknown): boolean {
    return this.links.get(id)?.send?.(event, data) ?? false;
  }

  /** 마지막 하트비트가 90초 안인지(스트림과 상관없이) */
  online(id: number): boolean {
    const r = this.db.prepare('SELECT last_seen_at FROM workers WHERE id = ?').get(id) as
      | { last_seen_at: number | null }
      | undefined;
    return r !== undefined && this.isOnline(r.last_seen_at);
  }

  /** 일을 받을 수 있는지: 켜짐이고 스트림이 열려 있다. */
  available(id: number): boolean {
    return this.links.has(id) && this.online(id);
  }

  /** 켜짐으로 알린 작업자 중 하트비트가 끊긴 작업자를 꺼짐으로 바꾼다. */
  sweep(): void {
    for (const [id, s] of this.state) if (s.online) this.judge(id);
  }

  /** SWEEP_MS(기본 30초)마다 sweep을 돈다. 서버를 멈출 때 stop. */
  start(intervalMs = SWEEP_MS): void {
    this.stop();
    this.timer = setInterval(() => this.sweep(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 열린 작업자 연결을 모두 닫는다(서버를 멈출 때). */
  closeAll(): void {
    for (const id of [...this.links.keys()]) this.drop(id);
  }

  /** 지금 켜짐인지 판정하고, 마지막으로 알린 상태와 다르면 알린다. */
  private judge(id: number): void {
    const r = this.db.prepare('SELECT * FROM workers WHERE id = ?').get(id) as Row | undefined;
    if (!r) return;
    const online = this.isOnline(r.last_seen_at);
    const prev = this.state.get(id)?.online ?? false;
    this.state.set(id, { userId: r.user_id, online });
    if (online !== prev) this.publish(r.user_id, 'worker', { id, online });
  }

  private isOnline(lastSeenAt: number | null): boolean {
    return lastSeenAt !== null && this.now() - lastSeenAt <= OFFLINE_AFTER_MS;
  }

  /** 이 작업자의 연결을 닫고 바로 links와 connected_at을 지운다(연결 종료 콜백을 기다리지 않는다). */
  private drop(id: number): void {
    const link = this.links.get(id);
    if (!link) return;
    this.links.delete(id);
    this.db.prepare('UPDATE workers SET connected_at = NULL WHERE id = ?').run(id);
    link.close();
  }

  private row(userId: number, id: number): Row | undefined {
    return this.db.prepare('SELECT * FROM workers WHERE user_id = ? AND id = ?').get(userId, id) as
      | Row
      | undefined;
  }

  private checkName(userId: number, name: string, selfId = -1): void {
    const taken = this.db
      .prepare('SELECT 1 FROM workers WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?')
      .get(userId, name, selfId);
    if (taken) throw new AppError('conflict', 'name_taken', `같은 이름의 컴퓨터가 있어요: ${name}`);
  }

  private toWorker(r: Row): Worker {
    return {
      id: r.id,
      name: r.name,
      online: this.isOnline(r.last_seen_at),
      lastSeenAt: r.last_seen_at,
      connectedAt: r.connected_at,
      info: r.info === null ? null : (JSON.parse(r.info) as Record<string, unknown>),
    };
  }
}

function newToken(): string {
  return `wk_${randomBytes(32).toString('base64url')}`;
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function input(raw: unknown): { name?: unknown; info?: unknown } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new AppError('invalid', 'bad_body', '요청 본문은 객체여야 해요.');
  return raw as { name?: unknown; info?: unknown };
}

function checkName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || [...s].length > MAX_WORKER_NAME)
    throw new AppError('invalid', 'bad_name', `컴퓨터 이름은 1~${MAX_WORKER_NAME}자로 정해 주세요.`);
  return s;
}

/** info는 객체이고 JSON으로 MAX_INFO_BYTES 이하여야 한다. 없으면 undefined, 있으면 저장할 JSON 글. */
function checkInfo(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const json = typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : '';
  if (!json || Buffer.byteLength(json) > MAX_INFO_BYTES)
    throw new AppError('invalid', 'bad_info', `info는 ${MAX_INFO_BYTES}바이트 이하의 객체여야 해요.`);
  return json;
}

const notFound = () => new AppError('not_found', 'not_found', '없는 컴퓨터예요.');
