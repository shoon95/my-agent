import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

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

  constructor(db: Db, signupCode: string) {
    this.db = db;
    this.signupCode = signupCode;
  }

  signup(
    input: { email?: unknown; password?: unknown; name?: unknown; signupCode?: unknown; device?: unknown },
    now = Date.now(),
  ): { user: User; token: string } {
    if (!safeEqual(String(input.signupCode ?? ''), this.signupCode)) {
      throw new HttpError(403, 'bad_signup_code', '가입 코드가 맞지 않아요.');
    }
    const email = String(input.email ?? '')
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new HttpError(400, 'bad_email', '이메일 형식이 아니에요.');
    const password = String(input.password ?? '');
    if (password.length < MIN_PASSWORD) {
      throw new HttpError(400, 'weak_password', `비밀번호는 ${MIN_PASSWORD}자 이상이에요.`);
    }
    const name = String(input.name ?? '').trim() || email.split('@')[0];
    if (this.db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'email_taken', '이미 가입한 이메일이에요.');
    }
    const r = this.db
      .prepare('INSERT INTO users(email, name, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(email, name.slice(0, 40), hashPassword(password), now);
    const user = this.user(Number(r.lastInsertRowid)) as User;
    return { user, token: this.openSession(user.id, input.device, now) };
  }

  login(input: { email?: unknown; password?: unknown; device?: unknown }, now = Date.now()) {
    const email = String(input.email ?? '')
      .trim()
      .toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
    // 없는 이메일과 틀린 비밀번호를 같은 답으로 돌려준다(가입 여부를 알려 주지 않는다).
    if (!row || !verifyPassword(String(input.password ?? ''), row.password_hash)) {
      throw new HttpError(401, 'bad_login', '이메일이나 비밀번호가 맞지 않아요.');
    }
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

  logout(header: string | undefined): void {
    const m = /^Bearer (.+)$/.exec(header ?? '');
    if (m) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(m[1]));
  }

  /** 이 회원이 로그인한 기기 목록 */
  sessions(userId: number): { device: string; createdAt: number; lastUsedAt: number }[] {
    return (
      this.db
        .prepare(
          'SELECT device, created_at, last_used_at FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC',
        )
        .all(userId) as { device: string; created_at: number; last_used_at: number }[]
    ).map((r) => ({ device: r.device, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }

  user(id: number): User | undefined {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row && toUser(row);
  }
}

function toUser(r: UserRow): User {
  return { id: r.id, email: r.email, name: r.name, createdAt: r.created_at };
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** scrypt$salt$hash 형식. 비밀번호 원문은 어디에도 남기지 않는다. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('base64url');
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN).toString('base64url');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}
