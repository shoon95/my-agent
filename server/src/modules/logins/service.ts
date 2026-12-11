import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import type { PushMessage } from '../push/service.ts';
import type { Vault } from '../vault/service.ts';

/**
 * 봇 브라우저 로그인. 봇이 로그인 화면을 만나면 사용자에게 아이디·비밀번호(또는 일회용 인증 코드)를 요청하고,
 * 사용자가 앱에서 보낸 값은 서버가 브라우저 칸에 직접 넣는다. 값은 모델·이벤트·로그·DB 평문 어디에도 남기지 않는다.
 * - 요청(login_requests): 값 없이 사이트(origin)·종류·칸 이름과 상태만 둔다.
 * - 사이트 로그인 상태(saved_logins): 회원·봇·origin마다 저장 방식(session: 쿠키만, password: 아이디·비밀번호 봉인)과 연속 실패 횟수.
 *   연속 MAX_LOGIN_FAILURES번 실패하면 멈추고(blocked), 사용자가 저장 로그인을 지울 때까지 그 사이트에 다시 넣지 않는다.
 */

/** 사용자가 답하기를 기다리는 시간 */
export const LOGIN_TTL_MS = 10 * 60_000;
/** 같은 사이트 연속 실패 상한. 닿으면 멈춘다. */
export const MAX_LOGIN_FAILURES = 3;

export type LoginKind = 'login' | 'code';
/** pending: 사용자 답 기다림 → answered: 서버가 넣는 중 → succeeded·failed. 또는 pending → denied·expired. */
export type LoginRequestStatus = 'pending' | 'answered' | 'succeeded' | 'failed' | 'denied' | 'expired';
export const LOGIN_REQUEST_STATUSES: readonly LoginRequestStatus[] = [
  'pending',
  'answered',
  'succeeded',
  'failed',
  'denied',
  'expired',
];
/** 앱 보안 입력 카드가 그릴 칸. label은 페이지의 칸 이름(없으면 기본 이름). */
export type LoginField = { name: 'username' | 'password' | 'code'; label: string };
/** session: 로그인 상태(쿠키)만 봇 프로필에 남긴다. password: 아이디·비밀번호도 봉인해 둔다(쿠키가 만료되면 다시 넣는다). */
export type SaveMode = 'session' | 'password';

/** 로그인·인증 코드 요청 한 건(값은 없다). 앱 보안 입력 카드와 login_request 이벤트가 쓴다. */
export type LoginRequest = {
  id: number;
  runId: number | null;
  botId: string;
  kind: LoginKind;
  /** 값을 넣을 사이트. scheme+host+port가 정확히 같은 페이지에만 넣는다. */
  origin: string;
  /** 보여 줄 사이트 이름(origin의 호스트) */
  site: string;
  /** 요청할 때 페이지 제목(페이지가 정한 글이라 참고로만 보인다) */
  title: string;
  fields: LoginField[];
  status: LoginRequestStatus;
  /** 이 봇·사이트의 연속 실패 횟수와 멈춤 여부 */
  failures: number;
  blocked: boolean;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
};

/** 회원·봇·사이트의 로그인 상태(값은 없다). save가 none이면 저장한 것 없이 실패만 센 것이다. */
export type SavedLogin = {
  id: number;
  botId: string;
  origin: string;
  site: string;
  save: 'none' | SaveMode;
  failures: number;
  blocked: boolean;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** 사용자가 보낸 값. 메모리로만 넘기고 저장하지 않는다(password 저장을 고르면 봉인만 한다). */
export type LoginValues =
  | { kind: 'login'; username: string; password: string; save: SaveMode }
  | { kind: 'code'; code: string };

/** 요청을 기다린 결과 */
export type LoginWait = { id: number; values: LoginValues } | { id: number; status: 'denied' | 'expired' };

/** 앱으로 알리는 일: 요청이 생기거나 바뀜(login_request), 연속 실패로 멈춤(login_blocked) */
export type LoginEvent =
  | { type: 'login_request'; request: LoginRequest }
  | { type: 'login_blocked'; login: SavedLogin };

type RequestRow = {
  id: number;
  run_id: number | null;
  bot_id: string;
  kind: LoginKind;
  origin: string;
  title: string;
  fields: string;
  status: LoginRequestStatus;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
};
type SavedRow = {
  id: number;
  bot_id: string;
  origin: string;
  save: 'none' | SaveMode;
  failures: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
};
type Waiter = { resolve: (w: LoginWait) => void; timer: NodeJS.Timeout };

const MAX_VALUE = 512;
const secretName = (id: number, field: 'username' | 'password') => `login:${id}:${field}`;

/** 한 회원의 로그인 요청과 사이트 로그인 상태. expireStale만 서버 전체를 본다. */
export class LoginService {
  private readonly db: Db;
  private readonly userId: number;
  private readonly vault: Vault;
  private readonly ttlMs: number;
  private readonly notify: (e: LoginEvent) => void;
  private readonly waiting = new Map<number, Waiter>();

  constructor(
    db: Db,
    userId: number,
    vault: Vault,
    opts: { ttlMs?: number; notify?: (e: LoginEvent) => void } = {},
  ) {
    this.db = db;
    this.userId = userId;
    this.vault = vault;
    this.ttlMs = opts.ttlMs ?? LOGIN_TTL_MS;
    this.notify = opts.notify ?? (() => {});
  }

  /** 요청을 만들고 알린 뒤 사용자가 값을 보내거나, 거절하거나, 시간이 지날 때까지 기다린다. */
  ask(
    input: {
      runId: number | null;
      botId: string;
      kind: LoginKind;
      origin: string;
      title: string;
      fields: LoginField[];
    },
    now = Date.now(),
  ): Promise<LoginWait> {
    const r = this.db
      .prepare(
        `INSERT INTO login_requests(user_id, run_id, bot_id, kind, origin, title, fields, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        ...[this.userId, input.runId, input.botId, input.kind, input.origin, input.title.slice(0, 80)],
        ...[JSON.stringify(input.fields), now, now + this.ttlMs],
      );
    const id = Number(r.lastInsertRowid);
    return new Promise<LoginWait>((resolve) => {
      const timer = setTimeout(() => this.close(id, 'expired'), this.ttlMs);
      timer.unref();
      this.waiting.set(id, { resolve, timer });
      this.emit({ type: 'login_request', request: this.get(id) as LoginRequest });
    });
  }

  /**
   * 사용자가 보낸 값. 로그인은 { username, password, save }, 인증 코드는 { code }.
   * 값은 기다리는 봇에게 메모리로만 넘긴다. 오류 글에 값을 넣지 않는다.
   */
  answer(id: number, body: unknown, now = Date.now()): LoginRequest | undefined {
    const req = this.get(id);
    if (!req) return undefined;
    // 끝난 요청(만료·거절·답함)은 입력 검사보다 먼저 409로 답한다(앱이 입력 오류로 안내하지 않게).
    if (req.status !== 'pending')
      throw new AppError('conflict', 'already_decided', '이미 처리된 로그인 요청이에요.');
    // 만료 타이머가 늦어도 기한이 지난 요청에는 값을 넘기지 않는다. 입력 검사보다 먼저 봐서 늘 만료로 답한다.
    if (now >= req.expiresAt) {
      this.close(id, 'expired', now);
      throw new AppError('conflict', 'already_decided', '기한이 지난 로그인 요청이에요.');
    }
    const values = parseValues(req, body);
    if (values.kind === 'login' && values.save === 'password') this.vault.assertReady();
    const w = this.waiting.get(id);
    if (req.status === 'pending' && !w) {
      // 기다리던 실행이 없다(서버가 다시 떴다 등). 값을 받지 않고 닫는다.
      this.close(id, 'expired', now);
      throw new AppError('conflict', 'already_decided', '이미 끝난 로그인 요청이에요.');
    }
    if (!w || !this.mark(id, 'pending', 'answered', now))
      throw new AppError('conflict', 'already_decided', '이미 처리된 로그인 요청이에요.');
    this.waiting.delete(id);
    clearTimeout(w.timer);
    const request = this.get(id) as LoginRequest;
    this.emit({ type: 'login_request', request });
    w.resolve({ id, values });
    return request;
  }

  /** 사용자가 거절. 없는(다른 사람의) 요청이면 undefined, 이미 정해졌으면 409. */
  deny(id: number, now = Date.now()): LoginRequest | undefined {
    if (!this.get(id)) return undefined;
    if (!this.close(id, 'denied', now))
      throw new AppError('conflict', 'already_decided', '이미 처리된 로그인 요청이에요.');
    return this.get(id);
  }

  /**
   * 서버가 값을 넣어 본 결과를 남긴다.
   * - ok: 연속 실패를 0으로. 로그인 요청이면 고른 저장 방식을 반영한다(password면 봉인, session이면 저장한 값을 지운다).
   * - failed: 연속 실패 +1(상한에 닿으면 login_blocked를 알린다).
   * - error: 값을 넣지 못함(페이지가 바뀜 등). 실패로 세지 않는다.
   * answered가 아니면(이미 끝남) 기록·알림 없이 409 already_decided.
   * 기록이 실패하면(서버 키가 바뀌어 봉인하지 못함 등) 요청을 failed로 닫고 알린 뒤 그 오류를 그대로 던진다.
   */
  finish(
    id: number,
    outcome: 'ok' | 'failed' | 'error',
    values?: LoginValues,
    now = Date.now(),
  ): LoginRequest {
    const req = this.get(id);
    if (!req) throw new AppError('not_found', 'not_found', '없는 로그인 요청이에요.');
    // 상태를 먼저 옮긴다. 같은 요청에 결과가 두 번 와도 실패 횟수와 알림은 한 번만 남는다.
    const to = outcome === 'ok' ? 'succeeded' : 'failed';
    if (!this.mark(id, 'answered', to, now))
      throw new AppError('conflict', 'already_decided', '이미 처리된 로그인 요청이에요.');
    try {
      if (outcome !== 'error') {
        const save = outcome === 'ok' && values?.kind === 'login' ? values : undefined;
        this.record(req.botId, req.origin, outcome === 'ok', save, now);
      }
    } catch (e) {
      // 로그인은 됐어도 결과(저장 방식)를 남기지 못했으면 성공으로 두지 않는다. 앱 카드가 넣는 중에 멈추지 않게 닫는다.
      if (to === 'succeeded') this.mark(id, 'succeeded', 'failed', now);
      console.error('로그인 결과 기록 실패:', (e as Error).name);
      this.emit({ type: 'login_request', request: this.get(id) as LoginRequest });
      throw e;
    }
    const request = this.get(id) as LoginRequest;
    this.emit({ type: 'login_request', request });
    return request;
  }

  /**
   * 사이트 로그인 결과를 기록하고 연속 실패 횟수를 돌려준다(저장한 값으로 넣어 본 결과도 여기로).
   * save를 주면(로그인 성공) 저장 방식을 바꾼다.
   */
  record(
    botId: string,
    origin: string,
    ok: boolean,
    save?: { save: SaveMode; username: string; password: string },
    now = Date.now(),
  ): number {
    const row = this.upsert(botId, origin, now);
    if (!ok) {
      const failures = row.failures + 1;
      this.db
        .prepare('UPDATE saved_logins SET failures = ?, updated_at = ? WHERE id = ?')
        .run(failures, now, row.id);
      if (failures === MAX_LOGIN_FAILURES)
        this.emit({ type: 'login_blocked', login: this.saved(row.id) as SavedLogin });
      return failures;
    }
    const mode = save ? save.save : row.save;
    // 아이디·비밀번호와 저장 방식을 한 번에 바꾼다. 중간에 실패하면 모두 예전 값으로 둔다
    // (새 아이디와 예전 비밀번호가 한 쌍으로 남지 않게).
    this.db.exec('BEGIN');
    try {
      if (save?.save === 'password') {
        this.vault.put(this.userId, secretName(row.id, 'username'), save.username, now, false);
        this.vault.put(this.userId, secretName(row.id, 'password'), save.password, now, false);
      } else if (save) this.forget(row.id);
      this.db
        .prepare(
          'UPDATE saved_logins SET failures = 0, save = ?, last_used_at = ?, updated_at = ? WHERE id = ?',
        )
        .run(mode === 'none' ? 'session' : mode, now, now, row.id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return 0;
  }

  /**
   * 저장한 비밀번호로 넣어 본 것을 사용 기록(login_requests)에 남긴다. 값 없이, 앱 카드·알림 없이 바로 끝난 상태로 둔다.
   * 칸 목록(fields)이 비어 있으면 사용자에게 묻지 않고 저장한 값으로 넣은 기록이다.
   */
  logSaved(
    input: { runId: number | null; botId: string; origin: string; title: string },
    ok: boolean,
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO login_requests(user_id, run_id, bot_id, kind, origin, title, fields, status, created_at, expires_at, decided_at)
         VALUES (?, ?, ?, 'login', ?, ?, '[]', ?, ?, ?, ?)`,
      )
      .run(
        ...[this.userId, input.runId, input.botId, input.origin, input.title.slice(0, 80)],
        ...[ok ? 'succeeded' : 'failed', now, now, now],
      );
  }

  /** 이 봇·사이트(origin 정확히 같음)에 저장한 아이디·비밀번호. 없거나 서버 키가 없으면 undefined. */
  savedPassword(botId: string, origin: string): { username: string; password: string } | undefined {
    const row = this.find(botId, origin);
    if (row?.save !== 'password') return undefined;
    try {
      const username = this.vault.reveal(this.userId, secretName(row.id, 'username'));
      const password = this.vault.reveal(this.userId, secretName(row.id, 'password'));
      return username !== undefined && password !== undefined ? { username, password } : undefined;
    } catch {
      // 서버 키가 없거나 바뀌었으면 사용자에게 다시 묻는다.
      return undefined;
    }
  }

  /** 연속 실패 상한에 닿아 멈춘 사이트인지 */
  blocked(botId: string, origin: string): boolean {
    return (this.find(botId, origin)?.failures ?? 0) >= MAX_LOGIN_FAILURES;
  }

  get(id: number): LoginRequest | undefined {
    const r = this.db
      .prepare('SELECT * FROM login_requests WHERE id = ? AND user_id = ?')
      .get(id, this.userId) as RequestRow | undefined;
    return r && this.toRequest(r);
  }

  /** 최근 것부터. botId·origin을 주면 그 봇·사이트 요청만(저장 로그인의 사용 기록). */
  list(
    opts: { status?: LoginRequestStatus; botId?: string; origin?: string; limit?: number } = {},
  ): LoginRequest[] {
    const where = ['user_id = ?'];
    const args: (string | number)[] = [this.userId];
    for (const [col, v] of [
      ['status', opts.status],
      ['bot_id', opts.botId],
      ['origin', opts.origin],
    ] as const)
      if (v !== undefined) where.push(`${col} = ?`) && args.push(v);
    const rows = this.db
      .prepare(`SELECT * FROM login_requests WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...args, Math.min(opts.limit ?? 50, 200)) as RequestRow[];
    return rows.map((r) => this.toRequest(r));
  }

  /** 사이트 로그인 상태 목록(값 없이). 최근에 바뀐 것부터. */
  listSaved(): SavedLogin[] {
    const rows = this.db
      .prepare('SELECT * FROM saved_logins WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
      .all(this.userId) as SavedRow[];
    return rows.map(toSaved);
  }

  saved(id: number): SavedLogin | undefined {
    const r = this.db
      .prepare('SELECT * FROM saved_logins WHERE id = ? AND user_id = ?')
      .get(id, this.userId) as SavedRow | undefined;
    return r && toSaved(r);
  }

  /** 저장 로그인을 지운다(봉인한 값과 실패 횟수도). 쿠키는 부르는 쪽이 지운다. 없으면 undefined. */
  remove(id: number): SavedLogin | undefined {
    const found = this.saved(id);
    if (!found) return undefined;
    this.forget(id);
    this.db.prepare('DELETE FROM saved_logins WHERE id = ? AND user_id = ?').run(id, this.userId);
    return found;
  }

  /** 서버가 꺼져 기다리던 봇이 사라진 요청을 닫는다(서버가 뜰 때 한 번). 넣는 중이던 것은 실패로. */
  expireStale(now = Date.now()): number {
    const a = this.db
      .prepare("UPDATE login_requests SET status = 'expired', decided_at = ? WHERE status = 'pending'")
      .run(now).changes;
    const b = this.db
      .prepare("UPDATE login_requests SET status = 'failed', decided_at = ? WHERE status = 'answered'")
      .run(now).changes;
    return Number(a) + Number(b);
  }

  /** pending을 denied·expired로 닫고 기다리는 봇을 푼다. */
  private close(id: number, status: 'denied' | 'expired', now = Date.now()): boolean {
    if (!this.mark(id, 'pending', status, now)) return false;
    const w = this.waiting.get(id);
    this.waiting.delete(id);
    if (w) clearTimeout(w.timer);
    this.emit({ type: 'login_request', request: this.get(id) as LoginRequest });
    w?.resolve({ id, status });
    return true;
  }

  private mark(id: number, from: LoginRequestStatus, to: LoginRequestStatus, now: number): boolean {
    const changes = this.db
      .prepare(
        'UPDATE login_requests SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = ?',
      )
      .run(to, now, id, this.userId, from).changes;
    return Number(changes) > 0;
  }

  private find(botId: string, origin: string): SavedRow | undefined {
    return this.db
      .prepare('SELECT * FROM saved_logins WHERE user_id = ? AND bot_id = ? AND origin = ?')
      .get(this.userId, botId, origin) as SavedRow | undefined;
  }

  private upsert(botId: string, origin: string, now: number): SavedRow {
    this.db
      .prepare(
        `INSERT INTO saved_logins(user_id, bot_id, origin, save, created_at, updated_at) VALUES (?, ?, ?, 'none', ?, ?)
         ON CONFLICT(user_id, bot_id, origin) DO NOTHING`,
      )
      .run(this.userId, botId, origin, now, now);
    return this.find(botId, origin) as SavedRow;
  }

  private forget(id: number) {
    this.vault.remove(this.userId, secretName(id, 'username'));
    this.vault.remove(this.userId, secretName(id, 'password'));
  }

  private emit(e: LoginEvent) {
    try {
      this.notify(e);
    } catch (err) {
      console.error('로그인 알림 실패:', (err as Error).name);
    }
  }

  private toRequest(r: RequestRow): LoginRequest {
    const failures = this.find(r.bot_id, r.origin)?.failures ?? 0;
    return {
      id: r.id,
      runId: r.run_id,
      botId: r.bot_id,
      kind: r.kind,
      origin: r.origin,
      site: siteOf(r.origin),
      title: r.title,
      fields: JSON.parse(r.fields) as LoginField[],
      status: r.status,
      failures,
      blocked: failures >= MAX_LOGIN_FAILURES,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      decidedAt: r.decided_at,
    };
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** 앱 카드 값 검사. 틀려도 오류 글에 값을 넣지 않는다. */
function parseValues(req: LoginRequest, body: unknown): LoginValues {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  // 짝이 없는 UTF-16 서로게이트는 칸에 넣을 수 있는 글이 아니다(주소 인코딩 등에서 오류가 난다). 받지 않는다.
  const text = (v: unknown) =>
    typeof v === 'string' && v.length <= MAX_VALUE && !LONE_SURROGATE.test(v) ? v : undefined;
  if (req.kind === 'code') {
    const code = text(b.code)?.trim();
    if (!code || code.length > 32 || /\s/.test(code))
      throw new AppError('invalid', 'bad_code', '인증 코드는 공백 없이 32자까지예요.');
    return { kind: 'code', code };
  }
  const needUser = req.fields.some((f) => f.name === 'username');
  const username = text(b.username) ?? '';
  const password = text(b.password) ?? '';
  if ((needUser && !username) || !password)
    throw new AppError(
      'invalid',
      'bad_login',
      `${needUser ? '아이디와 ' : ''}비밀번호를 ${MAX_VALUE}자까지 넣어 주세요.`,
    );
  const save = b.save ?? 'session';
  if (save !== 'session' && save !== 'password')
    throw new AppError('invalid', 'bad_save', "save는 'session' 또는 'password'예요.");
  return { kind: 'login', username, password, save };
}

const siteOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

function toSaved(r: SavedRow): SavedLogin {
  return {
    id: r.id,
    botId: r.bot_id,
    origin: r.origin,
    site: siteOf(r.origin),
    save: r.save,
    failures: r.failures,
    blocked: r.failures >= MAX_LOGIN_FAILURES,
    lastUsedAt: r.last_used_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 푸시 알림. 사이트 이름·값은 싣지 않는다(잠금 화면과 Expo·Apple·Google을 거친다). */
export function loginPush(e: LoginEvent, botName: string): PushMessage | null {
  if (e.type === 'login_blocked')
    return {
      title: `${botName} 로그인 멈춤`,
      body: `로그인이 ${MAX_LOGIN_FAILURES}번 연속 실패해서 멈췄어요`,
      data: { type: 'login_blocked', loginId: e.login.id, botId: e.login.botId },
    };
  if (e.request.status !== 'pending') return null;
  return {
    title: `${botName} 로그인 요청`,
    body: e.request.kind === 'code' ? '인증 코드가 필요해요' : '사이트 로그인이 필요해요',
    data: { type: 'login_request', requestId: e.request.id, botId: e.request.botId },
  };
}
