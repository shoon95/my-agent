import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';

export type User = { id: number; email: string; name: string; createdAt: number };

type UserRow = { id: number; email: string; name: string; password_hash: string; created_at: number };

const MIN_PASSWORD = 8;
const SCRYPT_KEYLEN = 64;

/**
 * 회원 가입·로그인과 기기별 세션. 역할 구분 없이 모두 같은 회원이다.
 * 가입은 서버 설정의 가입 코드를 아는 사람만 할 수 있다(모르는 사람이 서버의 Claude를 쓰지 못하게).
 */
export class Accounts {
  private readonly db: Db;
  private readonly signupCode: string;
  readonly limiter = new LoginLimiter();

  constructor(db: Db, signupCode: string) {
    this.db = db;
    this.signupCode = signupCode;
  }

  async signup(raw: unknown, now = Date.now()): Promise<{ user: User; token: string }> {
    const input = body(raw);
    if (!safeEqual(str(input.signupCode), this.signupCode)) {
      throw new AppError('forbidden', 'bad_signup_code', '가입 코드가 맞지 않아요.');
    }
    const email = str(input.email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new AppError('invalid', 'bad_email', '이메일 형식이 아니에요.');
    const password = str(input.password);
    if (password.length < MIN_PASSWORD) {
      throw new AppError('invalid', 'weak_password', `비밀번호는 ${MIN_PASSWORD}자 이상이에요.`);
    }
    const name = str(input.name).trim() || email.split('@')[0];
    if (this.db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new AppError('conflict', 'email_taken', '이미 가입한 이메일이에요.');
    }
    const hash = await hashPassword(password);
    let r: { lastInsertRowid: number | bigint };
    try {
      r = this.db
        .prepare('INSERT INTO users(email, name, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(email, name.slice(0, 40), hash, now);
    } catch (e) {
      // 해시를 기다리는 사이 같은 이메일 가입이 먼저 끝났으면(버튼 두 번 누름) 500 대신 409로 답한다.
      if (e instanceof Error && /UNIQUE constraint failed: users\.email/.test(e.message)) {
        throw new AppError('conflict', 'email_taken', '이미 가입한 이메일이에요.');
      }
      throw e;
    }
    const user = this.user(Number(r.lastInsertRowid)) as User;
    return { user, token: this.openSession(user.id, input.device, now) };
  }

  /**
   * 로그인. 없는 이메일과 틀린 비밀번호는 같은 답·비슷한 시간으로 돌려준다(가입 여부를 알려 주지 않는다).
   * 같은 이메일이나 같은 곳(client)에서 실패가 계속되면 잠시 막는다.
   */
  async login(raw: unknown, client = 'unknown', now = Date.now()): Promise<{ user: User; token: string }> {
    const input = body(raw);
    const email = str(input.email).trim().toLowerCase();
    const keys = [`email:${email}`, `client:${client}`];
    // 확인과 동시에 시도를 먼저 센다. scrypt를 기다리는 동안 들어온 동시 요청도 제한에 걸리게.
    this.limiter.begin(keys, now);
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
    // 없는 이메일도 가짜 해시로 한 번 계산해서 걸리는 시간을 맞춘다.
    const ok = await verifyPassword(str(input.password), row?.password_hash ?? (await dummyHash()));
    if (!row || !ok) {
      throw new AppError('unauthorized', 'bad_login', '이메일이나 비밀번호가 맞지 않아요.');
    }
    this.limiter.succeed(keys, now);
    return { user: toUser(row), token: this.openSession(row.id, input.device, now) };
  }

  /** 기기마다 세션을 따로 연다. 여러 기기에서 동시에 로그인할 수 있다. */
  private openSession(userId: number, device: unknown, now: number): string {
    const token = randomBytes(32).toString('base64url');
    this.db
      .prepare(
        'INSERT INTO sessions(token_hash, user_id, device, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(sha256(token), userId, String(device ?? '').slice(0, 60) || '알 수 없는 기기', now, now);
    return token;
  }

  /** `Authorization: Bearer <세션 토큰>`으로 회원을 찾는다. 없으면 null. */
  authenticate(header: string | undefined, now = Date.now()): User | null {
    const m = /^Bearer (.+)$/.exec(header ?? '');
    if (!m) return null;
    const hash = sha256(m[1]);
    const row = this.db
      .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
      .get(hash) as UserRow | undefined;
    if (!row) return null;
    this.db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').run(now, hash);
    return toUser(row);
  }

  /** 로그아웃하면 세션이 지워지고, 그 세션의 푸시 토큰도 함께 지워진다. */
  logout(header: string | undefined): void {
    const hash = sessionHash(header);
    if (hash) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
  }

  /**
   * 이 회원이 로그인한 기기 목록. currentHash(요청한 기기의 세션 키, sessionHash)와 같은 세션은 current가 true다.
   * 세션 키는 응답에 넣지 않는다.
   */
  sessions(
    userId: number,
    currentHash: string | null = null,
  ): { device: string; createdAt: number; lastUsedAt: number; current: boolean }[] {
    return (
      this.db
        .prepare(
          'SELECT token_hash, device, created_at, last_used_at FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC',
        )
        .all(userId) as { token_hash: string; device: string; created_at: number; last_used_at: number }[]
    ).map((r) => ({
      device: r.device,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      current: r.token_hash === currentHash,
    }));
  }

  user(id: number): User | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row && toUser(row);
  }

  /** 모든 회원(가입 순서). 관리자 화면에 쓴다. */
  list(): User[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[]).map(toUser);
  }
}

/** 서버 설정의 관리자 이메일(ADMIN_EMAILS)에 있는 회원인지 */
export function isAdmin(user: User, adminEmails: readonly string[] = []): boolean {
  return adminEmails.includes(user.email.toLowerCase());
}

function toUser(r: UserRow): User {
  return { id: r.id, email: r.email, name: r.name, createdAt: r.created_at };
}

/** `Authorization: Bearer <세션 토큰>`의 세션 키(sessions.token_hash). 헤더가 없으면 null. */
export function sessionHash(header: string | undefined): string | null {
  const m = /^Bearer (.+)$/.exec(header ?? '');
  return m ? sha256(m[1]) : null;
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const scryptAsync = promisify(scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>;

/** scrypt$salt$hash 형식. 비밀번호 원문은 어디에도 남기지 않는다. 계산은 다른 스레드에서 해서 서버를 멈추지 않는다. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('base64url');
  const hash = (await scryptAsync(password, salt, SCRYPT_KEYLEN)).toString('base64url');
  return `scrypt$${salt}$${hash}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scryptAsync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

let dummy: Promise<string> | null = null;
/** 없는 이메일로 로그인할 때 시간을 맞추려고 쓰는 가짜 해시(한 번만 만든다) */
function dummyHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(16).toString('hex'));
  return dummy;
}

/** 요청 본문은 일반 객체여야 한다. */
function body(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('invalid', 'bad_body', '요청 본문이 올바르지 않아요.');
  }
  return raw as Record<string, unknown>;
}

/** 문자열 칸만 받는다(객체가 '[object Object]'로 바뀌어 비밀번호가 되는 일을 막는다). */
function str(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new AppError('invalid', 'bad_field', '입력 값은 문자열이어야 해요.');
  return v;
}

/** 로그인 실패 제한: 같은 키(이메일·접속 주소)로 15분 안에 5번 실패하면 15분이 지날 때까지 막는다. */
export class LoginLimiter {
  static readonly LIMIT = 5;
  static readonly WINDOW_MS = 15 * 60 * 1000;
  /** 키별 최근 시도 시각. 실패만이 아니라 진행 중인 시도도 센다. */
  private readonly attempts = new Map<string, number[]>();

  /** 막힌 키가 있으면 429를 던지고, 아니면 이번 시도를 모든 키에 먼저 기록한다. */
  begin(keys: string[], now: number): void {
    for (const k of keys) {
      if (this.recent(k, now).length >= LoginLimiter.LIMIT) {
        throw new AppError(
          'too_many',
          'too_many_attempts',
          '로그인 시도가 너무 많아요. 15분 뒤 다시 해 주세요.',
        );
      }
    }
    for (const k of keys) this.attempts.set(k, [...this.recent(k, now), now]);
  }

  /** 로그인에 성공하면 이번 시도를 되돌린다. 첫 키(이메일)는 기록을 모두 비운다. */
  succeed(keys: string[], now: number): void {
    const [first, ...rest] = keys;
    if (first) this.attempts.delete(first);
    for (const k of rest) {
      const list = this.recent(k, now);
      const i = list.lastIndexOf(now);
      if (i >= 0) list.splice(i, 1);
      this.attempts.set(k, list);
    }
  }

  private recent(key: string, now: number): number[] {
    return (this.attempts.get(key) ?? []).filter((t) => now - t < LoginLimiter.WINDOW_MS);
  }
}
