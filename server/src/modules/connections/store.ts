import {
  CALENDAR_API,
  emailOf,
  GOOGLE_AUTH_PARAMS,
  GOOGLE_OAUTH,
  googleCheck,
} from '../../adapters/google/api.ts';
import { type ListOptions, listTools, type McpTool } from '../../adapters/mcp/client.ts';
import {
  authorizeUrl,
  discover,
  type Login,
  type OAuthClient,
  type OAuthDeps,
  type OAuthServer,
  pkce,
  register,
  revoke,
  type Tokens,
  token,
} from '../../adapters/mcp/oauth.ts';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import type { ToolRule } from '../bots/permissions.ts';
import type { Vault } from '../vault/service.ts';
import { checkUrl, type UrlPolicy } from './address.ts';
import { GOOGLE_TOOLS } from './google.ts';
import { connectionIdOf, headerValue, type RunConnection, toolName, toolRule } from './kit.ts';
import type { PendingLogin, PendingLogins } from './oauth.ts';

/** 회원 한 명이 둘 수 있는 연결 수 */
export const MAX_CONNECTIONS = 20;

/** mcp_http: 원격 MCP 서버(HTTP). google: Google 계정 로그인으로 붙인 캘린더·Gmail·드라이브(도구는 서버 안에 있다). */
export type ConnectionKind = 'mcp_http' | 'google';

/** 앱에 보이는 연결. 토큰 값은 없고 "설정됨"과 끝 4자(긴 값일 때만)만 있다. */
export type Connection = {
  id: number;
  kind: ConnectionKind;
  name: string;
  url: string;
  enabled: boolean;
  auth: { header: string; set: boolean; hint: string | null } | null;
  /**
   * 로그인(OAuth)으로 붙인 연결. reauth_required면 갱신이 거절돼 다시 로그인해야 한다. 만료 시각은 접근 토큰의 것.
   * account는 Google 연결이면 로그인한 계정 이메일(그 밖에는 null).
   * scopes는 Google 연결에서 사용자가 실제로 허락한 범위(동의 화면에서 뺄 수 있다). 모르면 null.
   */
  oauth: {
    status: OAuthStatus;
    expiresAt: number | null;
    account: string | null;
    scopes: string[] | null;
  } | null;
  /** 마지막으로 받은 도구 목록(아직 받지 않았으면 null). 봇 설정에서는 mcp__c<id>__<name>으로 쓴다. */
  tools: McpTool[] | null;
  toolsFetchedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** 만들기·다시 받기 응답. 목록을 받지 못해도 연결은 남고 toolsError에 까닭(값·토큰 없이)이 있다. */
export type ToolsResult = { connection: Connection; toolsError: { code: string; message: string } | null };

type Row = {
  id: number;
  kind: ConnectionKind;
  name: string;
  url: string;
  auth_header: string | null;
  secret_name: string | null;
  enabled: number;
  tools_json: string | null;
  tools_fetched_at: number | null;
  oauth_json: string | null;
  created_at: number;
  updated_at: number;
};

/** header 기본값은 Authorization. 보낼 때 Authorization에 공백 없는 토큰이면 앞에 Bearer를 붙인다(kit.ts headerValue). */
type Auth = { header: string; token: string };

const DEFAULT_HEADER = 'Authorization';
/** HTTP 헤더 이름 규칙(RFC 9110 token) */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
/** 연결 자체가 쓰는 헤더라 사용자가 덮어쓸 수 없다 */
const RESERVED_HEADERS = new Set(
  'host content-length transfer-encoding connection mcp-session-id'.split(' '),
);
const MAX_TOKEN = 4096;

export type OAuthStatus = 'connected' | 'reauth_required';
/** DB의 oauth_json(비밀 아님). account는 Google 계정 이메일, scopes는 허락받은 범위(Google 연결만) */
type OAuthMeta = {
  server: OAuthServer;
  status: OAuthStatus;
  expiresAt: number | null;
  account?: string | null;
  scopes?: string[] | null;
};
/** 보관함의 `connection:<id>:oauth`(JSON). 접근·갱신 토큰과 등록한 클라이언트(Google은 설정의 클라이언트를 써서 두지 않는다) */
type OAuthSecret = Omit<Tokens, 'expiresAt' | 'idToken' | 'scope'> & { client?: OAuthClient };
/** 끊기·지우기 때 폐기를 알리려고 먼저 읽어 둔 인가 서버·토큰·클라이언트 */
type Held = { meta: OAuthMeta; secret: OAuthSecret; client: OAuthClient; kind: ConnectionKind };
/** 운영자가 설정한 Google OAuth 클라이언트 */
export type GoogleApp = { clientId: string; clientSecret: string };
/** 만료가 이만큼 남으면 실행 직전에 갱신한다 */
export const REFRESH_EARLY_MS = 60_000;

const bad = (message: string) => new AppError('invalid', 'bad_connection', message);
const secretName = (id: number) => `connection:${id}`;
const oauthName = (id: number) => `connection:${id}:oauth`;
const reauth = () =>
  new AppError('unavailable', 'oauth_reauth_required', '로그인이 끝났어요. 연결에서 다시 로그인해 주세요.');
const isId = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
/** 연결의 도구 목록. Google은 코드에 정한 목록이다. */
const rowTools = (r: Row): McpTool[] | null =>
  r.kind === 'google' ? GOOGLE_TOOLS : r.tools_json ? (JSON.parse(r.tools_json) as McpTool[]) : null;

/** 한 회원의 바깥 서비스 연결과 봇별로 고른 연결. 토큰은 Vault에 암호화해 두고 행에는 이름만 둔다. */
export class ConnectionStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly vault: Vault;
  private readonly policy: UrlPolicy;
  private readonly mcp: ListOptions;
  private readonly google: GoogleApp | undefined;
  /** 연결별로 진행 중인 토큰 갱신(여러 실행이 동시에 갱신하지 않게) */
  private readonly refreshing = new Map<number, Promise<string>>();

  /** mcp는 도구 목록을 받을 때의 설정(테스트가 fetch·시간을 바꾼다. Google 호출도 이 fetch를 쓴다). google은 Google 클라이언트 설정. */
  constructor(
    db: Db,
    userId: number,
    vault: Vault,
    policy: UrlPolicy = {},
    mcp: ListOptions = {},
    google?: GoogleApp,
  ) {
    this.db = db;
    this.userId = userId;
    this.vault = vault;
    this.policy = policy;
    this.mcp = mcp;
    this.google = google;
  }

  list(): Connection[] {
    return (
      this.db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY id').all(this.userId) as Row[]
    ).map((r) => this.toConnection(r));
  }

  get(id: number): Connection | undefined {
    const r = this.row(id);
    return r && this.toConnection(r);
  }

  /** 새 연결 {name, url, auth?: {header?, token}}. 주소 검사(DNS 포함) 뒤 토큰을 암호화해 저장하고 도구 목록을 받는다. */
  async create(raw: unknown, now = Date.now()): Promise<ToolsResult> {
    const o = body(raw, ['name', 'url', 'auth']);
    const name = checkName(o.name);
    const auth = checkAuth(o.auth);
    if (auth) this.vault.assertReady();
    this.checkLimit();
    const url = await checkUrl(o.url, this.policy);
    this.checkLimit(); // 주소를 확인하는 사이 다른 요청이 더했을 수 있다
    const id = this.transaction(() => {
      const r = this.db
        .prepare(
          `INSERT INTO connections(user_id, kind, name, url, enabled, created_at, updated_at)
           VALUES (?, 'mcp_http', ?, ?, 1, ?, ?)`,
        )
        .run(this.userId, name, url.href, now, now);
      const id = Number(r.lastInsertRowid);
      if (auth) this.setAuth(id, auth, now);
      return id;
    });
    return this.refresh(id, now);
  }

  /**
   * 새 Google 연결 {name?}(기본 이름 Google). 만든 뒤 앱이 oauth/start로 로그인한다.
   * 운영자가 Google 클라이언트를 설정하지 않았으면 503 google_unavailable.
   */
  createGoogle(raw: unknown, now = Date.now()): ToolsResult {
    const o = body(raw ?? {}, ['name']);
    const name = o.name === undefined ? 'Google' : checkName(o.name);
    this.googleClient();
    this.checkLimit();
    const r = this.db
      .prepare(
        `INSERT INTO connections(user_id, kind, name, url, enabled, tools_json, tools_fetched_at, created_at, updated_at)
         VALUES (?, 'google', ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(this.userId, name, CALENDAR_API, JSON.stringify(GOOGLE_TOOLS), now, now, now);
    return { connection: this.get(Number(r.lastInsertRowid)) as Connection, toolsError: null };
  }

  /** 설정의 Google 클라이언트. 없으면 503 google_unavailable. */
  private googleClient(): OAuthClient {
    if (!this.google)
      throw new AppError(
        'unavailable',
        'google_unavailable',
        '운영자가 서버에 GOOGLE_CLIENT_ID와 GOOGLE_CLIENT_SECRET을 설정해야 Google을 연결할 수 있어요.',
      );
    return { id: this.google.clientId, secret: this.google.clientSecret, method: 'client_secret_post' };
  }

  /** 토큰 요청·폐기에 쓸 클라이언트. Google은 그때의 설정 값, 그 밖에는 등록 때 받아 봉인한 값이다. */
  private clientOf(r: Row, s: OAuthSecret): OAuthClient {
    return r.kind === 'google' ? this.googleClient() : (s.client as OAuthClient);
  }

  /**
   * MCP 서버에서 도구 목록을 다시 받아 저장한다. 붙기 직전에 주소를 다시 검사한다(DNS가 바뀌었을 수 있다).
   * 실패하면 전에 받은 목록을 그대로 두고 toolsError에 까닭을 담는다.
   */
  async refresh(id: number, now = Date.now()): Promise<ToolsResult> {
    const r = this.row(id);
    if (!r) throw notFound();
    let toolsError: ToolsResult['toolsError'] = null;
    // Google 도구는 코드에 있어(rowTools) 받을 것이 없다.
    if (r.kind === 'google') return { connection: this.get(id) as Connection, toolsError };
    try {
      const headers = await this.headers(r, now);
      const tools = await listTools(await checkUrl(r.url, this.policy), headers, this.mcp);
      this.db
        .prepare('UPDATE connections SET tools_json = ?, tools_fetched_at = ? WHERE user_id = ? AND id = ?')
        .run(JSON.stringify(tools), now, this.userId, id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      toolsError = { code: e.code, message: e.message };
    }
    const connection = this.get(id);
    if (!connection) throw notFound(); // 받는 사이 지워졌다
    return { connection, toolsError };
  }

  /** 봇 도구 설정에 쓸 연결 도구(mcp__c<id>__<도구>)의 기본 단계와 하한. 이 회원의 받아 둔 도구가 아니면 undefined. */
  toolRule(name: string): ToolRule | undefined {
    const id = connectionIdOf(name);
    const tools = id === undefined ? null : this.get(id)?.tools;
    const tool = tools?.find((t) => toolName(id as number, t.name) === name);
    return tool && toolRule(tool);
  }

  /**
   * 이 봇들이 고른 켜진 연결을 실행에 넘길 모양으로. 실행 직전에 주소를 다시 검사하고 토큰을 푼다.
   * 주소 검사에 실패하거나 토큰을 풀 수 없는 연결은 빼고, 로그에는 연결 이름과 까닭 코드만 남긴다.
   */
  async forRun(botIds: readonly string[]): Promise<RunConnection[]> {
    const rows = this.db
      .prepare(
        `SELECT c.*, json_group_array(b.bot_id) AS bots FROM connections c
         JOIN bot_connections b ON b.connection_id = c.id AND b.user_id = c.user_id
         WHERE c.user_id = ? AND c.enabled = 1 AND b.bot_id IN (SELECT value FROM json_each(?))
         GROUP BY c.id ORDER BY c.id`,
      )
      .all(this.userId, JSON.stringify(botIds)) as (Row & { bots: string })[];
    const out: RunConnection[] = [];
    for (const r of rows) {
      try {
        if (r.kind === 'google') {
          // 지금 쓸 수 있는지(로그인·갱신)만 미리 보고, 토큰은 도구 호출마다 받는다(오래 도는 실행에서도 갱신되게).
          await this.googleToken(r.id, false);
          // 허락 범위는 갱신 뒤 값을 읽는다(갱신 답이 예전 연결의 범위를 채울 수 있다).
          const google = {
            token: (fresh: boolean) => this.googleToken(r.id, fresh),
            fetch: this.mcp.fetch,
            scopes: this.get(r.id)?.oauth?.scopes ?? null,
          };
          out.push({
            id: r.id,
            name: r.name,
            url: r.url,
            headers: {},
            tools: GOOGLE_TOOLS,
            bots: JSON.parse(r.bots),
            google,
          });
          continue;
        }
        const url = await checkUrl(r.url, this.policy);
        const tools = r.tools_json ? (JSON.parse(r.tools_json) as McpTool[]) : [];
        out.push({
          id: r.id,
          name: r.name,
          url: url.href,
          headers: await this.headers(r),
          tools,
          bots: JSON.parse(r.bots),
        });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        console.warn(`연결 '${r.name}'(#${r.id})을 이번 실행에서 뺐어요: ${e.code}`);
      }
    }
    return out;
  }

  /** Google 캘린더 도구가 호출마다 쓰는 접근 토큰. fresh면 만료 전이라도 갱신한다(API가 401을 준 뒤). */
  private googleToken(id: number, fresh: boolean): Promise<string> {
    const r = this.row(id);
    if (!r?.oauth_json) return Promise.reject(notLoggedIn());
    return this.accessToken(id, Date.now(), fresh);
  }

  /** 연결의 인증 헤더. 실행·목록 받기 직전에만 토큰을 푼다(로그인 연결은 필요하면 갱신). 풀 수 없으면 AppError(값 없이). */
  private async headers(r: Row, now = Date.now()): Promise<Record<string, string>> {
    if (r.oauth_json) return { Authorization: `Bearer ${await this.accessToken(r.id, now)}` };
    if (!r.auth_header || !r.secret_name) return {};
    return { [r.auth_header]: headerValue(r.auth_header, this.reveal(r.secret_name)) };
  }

  private reveal(name: string): string {
    let value: string | undefined;
    try {
      value = this.vault.reveal(this.userId, name);
    } catch (e) {
      if (e instanceof AppError) throw e;
    }
    if (value === undefined)
      throw new AppError(
        'unavailable',
        'secret_unreadable',
        '저장한 토큰을 열 수 없어요. 토큰을 다시 넣어 주세요.',
      );
    return value;
  }

  // --- 로그인(OAuth)으로 붙이는 연결

  /**
   * 로그인 시작 → 브라우저로 열 인가 주소. 인가 서버를 찾고 앱을 등록한 뒤 일회용 state와 PKCE를 만든다.
   * Google 연결은 찾기·등록 없이 고정 인가 서버와 설정의 클라이언트를 쓴다(갱신 토큰을 받도록 offline·consent).
   * PUBLIC_URL이 없으면 503 public_url_missing, SECRETS_KEY가 없으면 503 secrets_unavailable.
   */
  async oauthStart(id: number, logins: PendingLogins, now = Date.now()): Promise<{ authorizeUrl: string }> {
    const redirectUri = logins.callbackUrl();
    this.vault.assertReady();
    const r = this.row(id);
    if (!r) throw notFound();
    let login: Login;
    let extra: Record<string, string> = {};
    if (r.kind === 'google') {
      // 인가 주소에는 id만 필요하다. 클라이언트 비밀은 진행 중 로그인에도 두지 않고 마무리 때 설정에서 읽는다.
      login = { server: GOOGLE_OAUTH, client: { id: this.googleClient().id, method: 'client_secret_post' } };
      extra = GOOGLE_AUTH_PARAMS;
    } else {
      const deps = this.oauthDeps(r.kind);
      login = await register(await discover(await checkUrl(r.url, this.policy), deps), redirectUri, deps);
    }
    const { verifier, challenge } = pkce();
    const state = logins.add({ userId: this.userId, connectionId: id, ...login, verifier, redirectUri }, now);
    return { authorizeUrl: authorizeUrl(login, redirectUri, state, challenge, extra) };
  }

  /** 콜백에서 받은 code를 토큰으로 바꿔 봉인하고 도구 목록을 다시 받는다. 정적 토큰이 있었으면 지운다. */
  async oauthFinish(p: PendingLogin, code: string, now = Date.now()): Promise<ToolsResult> {
    const r = this.row(p.connectionId);
    if (!r || p.userId !== this.userId) throw notFound();
    const grant = {
      grant_type: 'authorization_code',
      code,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
    };
    const google = r.kind === 'google';
    const client = google ? this.googleClient() : p.client;
    const t = await token({ server: p.server, client }, grant, this.oauthDeps(r.kind), now);
    const meta: OAuthMeta = { server: p.server, status: 'connected', expiresAt: t.expiresAt };
    if (google) Object.assign(meta, { account: emailOf(t.idToken), scopes: scopesOf(t.scope) });
    this.transaction(() => {
      // 토큰을 받는 사이 연결을 지웠으면 보관함에 주인 없는 토큰을 남기지 않는다.
      if (!this.row(r.id)) throw notFound();
      this.vault.remove(this.userId, secretName(r.id));
      this.saveOAuth(r.id, meta, t, google ? undefined : p.client, now);
    });
    return this.refresh(r.id, now);
  }

  /**
   * 로그인 연결 끊기. 토큰을 먼저 지우고(기다리는 사이 다시 로그인한 토큰을 지우지 않게) 뒤에 인가 서버에 폐기를 알린다(실패는 무시).
   */
  async oauthDisconnect(id: number, now = Date.now()): Promise<Connection> {
    const r = this.row(id);
    if (!r) throw notFound();
    if (r.oauth_json) {
      const login = this.transaction(() => {
        const held = this.oauthHeld(r);
        this.clearOAuth(id, now);
        return held;
      });
      await this.revokeQuietly(login);
    }
    const connection = this.get(id);
    if (!connection) throw notFound(); // 폐기를 알리는 사이 지워졌다
    return connection;
  }

  /** Google 연결은 고정 Google 주소만 부르므로 DNS 검사 대신 그 주소인지만 본다. */
  private oauthDeps(kind: ConnectionKind): OAuthDeps {
    const check = kind === 'google' ? googleCheck : (raw: unknown) => checkUrl(raw, this.policy);
    return { check, fetch: this.mcp.fetch };
  }

  private saveOAuth(id: number, meta: OAuthMeta, t: Tokens, client: OAuthClient | undefined, now: number) {
    const secret: OAuthSecret = { accessToken: t.accessToken, refreshToken: t.refreshToken, client };
    this.vault.put(this.userId, oauthName(id), JSON.stringify(secret), now, false);
    this.db
      .prepare(
        `UPDATE connections SET auth_header = NULL, secret_name = NULL, oauth_json = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`,
      )
      .run(JSON.stringify(meta), now, this.userId, id);
  }

  private clearOAuth(id: number, now: number) {
    this.vault.remove(this.userId, oauthName(id));
    this.db
      .prepare('UPDATE connections SET oauth_json = NULL, updated_at = ? WHERE user_id = ? AND id = ?')
      .run(now, this.userId, id);
  }

  private setOAuthStatus(id: number, meta: OAuthMeta, status: OAuthStatus) {
    this.db
      .prepare('UPDATE connections SET oauth_json = ? WHERE user_id = ? AND id = ? AND oauth_json = ?')
      .run(JSON.stringify({ ...meta, status }), this.userId, id, JSON.stringify(meta));
  }

  /**
   * 접근 토큰. 만료가 REFRESH_EARLY_MS 안이면(fresh면 언제나) 갱신하되, 같은 연결의 갱신은 한 번만 보내고 함께 기다린다.
   * 만료와 상태는 부르는 쪽이 앞서 읽은 행이 아니라 지금 행으로 본다(그사이 다른 갱신이 끝났을 수 있다).
   */
  private accessToken(id: number, now: number, fresh = false): Promise<string> {
    const r = this.row(id);
    if (!r?.oauth_json) return Promise.reject(reauth());
    const meta = JSON.parse(r.oauth_json) as OAuthMeta;
    if (meta.status !== 'connected') return Promise.reject(reauth());
    const secret = JSON.parse(this.reveal(oauthName(r.id))) as OAuthSecret;
    if (!fresh && (meta.expiresAt === null || meta.expiresAt - now > REFRESH_EARLY_MS))
      return Promise.resolve(secret.accessToken);
    let p = this.refreshing.get(r.id);
    if (!p) {
      p = this.renew(r, meta, secret, now, fresh).finally(() => this.refreshing.delete(r.id));
      this.refreshing.set(r.id, p);
    }
    return p;
  }

  /** fresh(401을 받은 뒤)면 지금 토큰은 이미 거절됐으니, 갱신하지 못해도 그 토큰을 다시 돌려주지 않는다. */
  private async renew(r: Row, meta: OAuthMeta, s: OAuthSecret, now: number, fresh: boolean): Promise<string> {
    const id = r.id;
    const stillValid = !fresh && meta.expiresAt !== null && meta.expiresAt > now;
    try {
      if (!s.refreshToken) {
        if (stillValid) return s.accessToken;
        throw new AppError('invalid', 'oauth_invalid_grant', '갱신 토큰이 없어요.');
      }
      const grant = { grant_type: 'refresh_token', refresh_token: s.refreshToken };
      const client = this.clientOf(r, s);
      const t = await token({ server: meta.server, client }, grant, this.oauthDeps(r.kind), now);
      this.transaction(() => {
        // 갱신하는 사이 끊었거나 다시 로그인했으면 덮어쓰지 않는다.
        // Google은 갱신 답에도 허락한 범위가 있어 예전 연결도 갱신하면 범위를 알게 된다.
        const scopes = r.kind === 'google' && t.scope ? { scopes: scopesOf(t.scope) } : {};
        if (this.row(id)?.oauth_json === JSON.stringify(meta))
          this.saveOAuth(id, { ...meta, expiresAt: t.expiresAt, ...scopes }, t, s.client, now);
      });
      return t.accessToken;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      if (e.code === 'oauth_invalid_grant') {
        this.setOAuthStatus(id, meta, 'reauth_required');
        throw reauth();
      }
      // 잠깐의 오류(연결 실패·5xx)면 아직 만료되지 않은 토큰을 그대로 쓴다.
      if (stillValid) return s.accessToken;
      throw e;
    }
  }

  /** 폐기에 쓸 인가 서버와 토큰. 토큰을 풀 수 없으면 undefined. */
  private oauthHeld(r: Row): Held | undefined {
    try {
      const meta = JSON.parse(r.oauth_json as string) as OAuthMeta;
      const secret = JSON.parse(this.reveal(oauthName(r.id))) as OAuthSecret;
      return { meta, secret, client: this.clientOf(r, secret), kind: r.kind };
    } catch {
      return undefined;
    }
  }

  private async revokeQuietly(held: Held | undefined) {
    if (!held) return;
    try {
      await revoke({ server: held.meta.server, client: held.client }, held.secret, this.oauthDeps(held.kind));
    } catch {}
  }

  /** {name?, enabled?, auth?}. auth를 주면 토큰을 바꾼다. 주소는 바꿀 수 없다(지우고 다시 추가). */
  update(id: number, raw: unknown, now = Date.now()): Connection {
    const o = body(raw, ['name', 'enabled', 'auth']);
    const cur = this.row(id);
    if (!cur) throw notFound();
    if (cur.kind === 'google' && o.auth !== undefined)
      throw bad('Google 연결은 토큰을 넣지 않고 로그인으로 연결해요.');
    const name = o.name === undefined ? cur.name : checkName(o.name);
    if (o.enabled !== undefined && typeof o.enabled !== 'boolean') throw bad('enabled는 true·false예요.');
    const enabled = o.enabled === undefined ? cur.enabled : Number(o.enabled);
    const auth = checkAuth(o.auth);
    return this.transaction(() => {
      this.db
        .prepare('UPDATE connections SET name = ?, enabled = ?, updated_at = ? WHERE user_id = ? AND id = ?')
        .run(name, enabled, now, this.userId, id);
      if (auth) this.setAuth(id, auth, now);
      return this.get(id) as Connection;
    });
  }

  /** 연결과 토큰을 지운다. 봇이 고른 연결 목록에서도 빠진다(외래 키 CASCADE). 로그인 연결이면 폐기도 알린다(기다리지 않음). */
  remove(id: number): boolean {
    const r = this.row(id);
    const login = r?.oauth_json ? this.oauthHeld(r) : undefined;
    if (login) void this.revokeQuietly(login);
    return this.transaction(() => {
      const ok = this.db.prepare('DELETE FROM connections WHERE user_id = ? AND id = ?').run(this.userId, id);
      if (ok.changes > 0) {
        this.vault.remove(this.userId, secretName(id));
        this.vault.remove(this.userId, oauthName(id));
      }
      return ok.changes > 0;
    });
  }

  /** 봇이 쓸 연결 id 목록(id 순) */
  botConnectionIds(botId: string): number[] {
    const sql =
      'SELECT connection_id AS id FROM bot_connections WHERE user_id = ? AND bot_id = ? ORDER BY id';
    return (this.db.prepare(sql).all(this.userId, botId) as { id: number }[]).map((r) => r.id);
  }

  /** 봇이 쓸 연결을 통째로 바꾼다. 이 회원의 연결만 고를 수 있다(남의 연결 id는 404). 봇이 있는지는 부르는 쪽이 확인한다. */
  setBotConnections(botId: string, raw: unknown): number[] {
    if (!Array.isArray(raw) || raw.length > MAX_CONNECTIONS || !raw.every(isId))
      throw bad(`connectionIds는 연결 id(양의 정수) ${MAX_CONNECTIONS}개 이하 목록이에요.`);
    const ids = [...new Set(raw as number[])];
    for (const id of ids) if (!this.row(id)) throw notFound();
    return this.transaction(() => {
      this.db.prepare('DELETE FROM bot_connections WHERE user_id = ? AND bot_id = ?').run(this.userId, botId);
      const add = this.db.prepare(
        'INSERT INTO bot_connections(user_id, bot_id, connection_id) VALUES (?, ?, ?)',
      );
      for (const id of ids) add.run(this.userId, botId, id);
      return this.botConnectionIds(botId);
    });
  }

  /** 정적 토큰을 넣으면 로그인(OAuth) 토큰은 지운다. 연결 하나에 인증은 한 가지다. */
  private setAuth(id: number, auth: Auth, now: number) {
    this.vault.put(this.userId, secretName(id), auth.token, now);
    this.vault.remove(this.userId, oauthName(id));
    this.db
      .prepare(
        'UPDATE connections SET auth_header = ?, secret_name = ?, oauth_json = NULL WHERE user_id = ? AND id = ?',
      )
      .run(auth.header, secretName(id), this.userId, id);
  }

  private checkLimit() {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM connections WHERE user_id = ?').get(this.userId);
    if ((row as { n: number }).n >= MAX_CONNECTIONS)
      throw new AppError('conflict', 'too_many_connections', `연결은 ${MAX_CONNECTIONS}개까지 둘 수 있어요.`);
  }

  private row(id: number): Row | undefined {
    const sql = 'SELECT * FROM connections WHERE user_id = ? AND id = ?';
    return this.db.prepare(sql).get(this.userId, id) as Row | undefined;
  }

  private toConnection(r: Row): Connection {
    const info = r.secret_name ? this.vault.info(this.userId, r.secret_name) : undefined;
    const auth = r.auth_header && {
      header: r.auth_header,
      set: info !== undefined,
      hint: info?.hint ?? null,
    };
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      url: r.url,
      enabled: r.enabled === 1,
      auth: auth || null,
      oauth: r.oauth_json ? pickOAuth(JSON.parse(r.oauth_json) as OAuthMeta) : null,
      tools: rowTools(r),
      toolsFetchedAt: r.tools_fetched_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

const pickOAuth = ({ status, expiresAt, account, scopes }: OAuthMeta) => ({
  status,
  expiresAt,
  account: account ?? null,
  scopes: scopes ?? null,
});
/** 토큰 응답의 scope(공백으로 나눈 글) → 목록. 없으면 null(모른다). */
const scopesOf = (scope: string | undefined) =>
  scope
    ? scope
        .split(/\s+/)
        .filter((v) => v && v.length <= 200)
        .slice(0, 20)
    : null;
const notLoggedIn = () =>
  new AppError('unavailable', 'oauth_not_connected', '아직 로그인하지 않은 연결이에요. 로그인해 주세요.');
const notFound = () => new AppError('not_found', 'not_found', '없는 연결이에요.');

function body(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('요청 본문은 객체여야 해요.');
  const extra = Object.keys(raw).filter((k) => !keys.includes(k));
  if (extra.length) throw bad(`받지 않는 항목이에요: ${extra.join(', ')}`);
  return raw as Record<string, unknown>;
}

function checkName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > 40) throw bad('이름은 1~40자예요.');
  return s;
}

/** auth 검사. 오류 메시지에 토큰을 넣지 않는다. */
function checkAuth(v: unknown): Auth | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('auth는 {header?, token} 객체예요.');
  const { header = DEFAULT_HEADER, token } = v as { header?: unknown; token?: unknown };
  if (typeof header !== 'string' || !HEADER_NAME.test(header) || RESERVED_HEADERS.has(header.toLowerCase()))
    throw bad('auth.header는 쓸 수 있는 HTTP 헤더 이름이어야 해요(예: Authorization, X-API-Key).');
  // HTTP 헤더 값에 넣을 수 있는 글자(공백과 보이는 ASCII)만 받는다. 줄바꿈 같은 제어 문자는 헤더를 끊어
  // 다른 헤더를 끼워 넣을 수 있고, 한글·둥근 따옴표는 요청을 만들 때 실패한다.
  if (typeof token !== 'string' || !token.trim() || token.length > MAX_TOKEN || !/^[\x20-\x7E]+$/.test(token))
    throw bad(`auth.token은 영문·숫자·기호(ASCII)로 된 ${MAX_TOKEN}자 이하 문자열이에요.`);
  return { header, token: token.trim() };
}
