import { randomBytes } from 'node:crypto';
import type { OAuthClient, OAuthServer } from '../../adapters/mcp/oauth.ts';
import { AppError } from '../../core/errors.ts';

/** 로그인 시작부터 콜백까지 기다리는 시간 */
export const LOGIN_TTL_MS = 10 * 60_000;
/** 콜백에서 맡긴 code를 앱이 마무리(finish)할 때까지 기다리는 시간 */
export const FINISH_TTL_MS = 5 * 60_000;
const MAX_PENDING = 1000;

/** 진행 중인 로그인 하나. verifier·client.secret은 비밀이다. */
export type PendingLogin = {
  userId: number;
  connectionId: number;
  server: OAuthServer;
  client: OAuthClient;
  verifier: string;
  redirectUri: string;
  /** 시작할 때의 연결 인증 세대. finish 때 바뀌었으면(끊기·인증 바꾸기) 토큰을 저장하지 않는다. */
  generation: number;
  /** 연결의 로그인 시도 번호. 같은 연결의 새 로그인을 시작하면 전 시도(코드 교환 중이어도)는 저장하지 않는다. */
  attempt: number;
  expiresAt: number;
};

/**
 * 진행 중인 OAuth 로그인(state → 회원·연결·PKCE verifier). 서버 메모리에만 두어 verifier가 디스크에 남지 않는다.
 * 서버를 다시 켜면 진행 중이던 로그인은 처음부터 다시 한다.
 * state는 32바이트 랜덤이고 한 번 꺼내면 지운다. 같은 연결의 새 로그인을 시작하면 전 것(state와 이미 준 handle)은 무효다.
 */
export class PendingLogins {
  /** `${PUBLIC_URL}/v1/oauth/callback`. 설정이 없으면 undefined. */
  readonly redirectUri: string | undefined;
  private readonly map = new Map<string, PendingLogin>();
  private readonly parked = new Map<string, { login: PendingLogin; code: string; expiresAt: number }>();

  constructor(publicUrl: string | undefined) {
    this.redirectUri = publicUrl ? `${publicUrl}/v1/oauth/callback` : undefined;
  }

  /**
   * 콜백 주소. PUBLIC_URL이 없으면 503 public_url_missing, https가 아니면 503 public_url_insecure.
   * 콜백 쿼리에 code가 오므로 로그인에는 https만 쓴다(웹훅은 PUBLIC_URL을 그대로 쓴다).
   */
  callbackUrl(): string {
    if (!this.redirectUri)
      throw new AppError('unavailable', 'public_url_missing', '운영자가 PUBLIC_URL을 설정해야 해요.');
    if (!this.redirectUri.startsWith('https://'))
      throw new AppError(
        'unavailable',
        'public_url_insecure',
        '로그인 연결에는 https로 된 PUBLIC_URL이 필요해요. 운영자가 https 주소로 바꿔야 해요.',
      );
    return this.redirectUri;
  }

  add(p: Omit<PendingLogin, 'expiresAt'>, now = Date.now()): string {
    const same = (v: PendingLogin) => v.userId === p.userId && v.connectionId === p.connectionId;
    for (const [k, v] of this.map) if (v.expiresAt <= now || same(v)) this.map.delete(k);
    // 전 로그인의 콜백이 이미 준 handle도 지운다. 늦게 온 앱 주소가 연결을 전 계정으로 되돌리지 않게.
    for (const [k, v] of this.parked) if (same(v.login)) this.parked.delete(k);
    if (this.map.size >= MAX_PENDING) this.map.delete(this.map.keys().next().value as string);
    const state = randomBytes(32).toString('base64url');
    this.map.set(state, { ...p, expiresAt: now + LOGIN_TTL_MS });
    return state;
  }

  /**
   * 콜백에서 받은 code를 맡기고 새 일회용 handle을 돌려준다. handle은 로그인한 브라우저의 앱 주소로만 간다.
   * 연결은 앱이 시작한 회원으로 로그인한 채 finish를 불러야 끝난다. 그래서 다른 회원이 만든 인가 주소를
   * 누군가 열어 승인해도(로그인 CSRF) 그 토큰이 시작한 회원의 연결에 들어가지 않는다(시작한 회원은 handle을 모른다).
   */
  park(login: PendingLogin, code: string, now = Date.now()): string {
    for (const [k, v] of this.parked) if (v.expiresAt <= now) this.parked.delete(k);
    if (this.parked.size >= MAX_PENDING) this.parked.delete(this.parked.keys().next().value as string);
    const handle = randomBytes(32).toString('base64url');
    this.parked.set(handle, { login, code, expiresAt: now + FINISH_TTL_MS });
    return handle;
  }

  /** handle의 code를 꺼내고 지운다. 시작한 회원·연결이 아니거나 만료면 undefined(그때도 지운다). */
  claim(handle: string, userId: number, connectionId: number, now = Date.now()) {
    const p = this.parked.get(handle);
    this.parked.delete(handle);
    if (!p || p.expiresAt <= now || p.login.userId !== userId || p.login.connectionId !== connectionId)
      return undefined;
    return { login: p.login, code: p.code };
  }

  /** state에 맞는 로그인을 꺼내고 지운다. 없거나 만료면 undefined. */
  take(state: string, now = Date.now()): PendingLogin | undefined {
    const p = this.map.get(state);
    this.map.delete(state);
    return p && p.expiresAt > now ? p : undefined;
  }
}
