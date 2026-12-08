import { type ListOptions, listTools, type McpTool } from '../../adapters/mcp/client.ts';
import { AppError } from '../../core/errors.ts';
import type { Db } from '../../infra/db.ts';
import type { ToolRule } from '../bots/permissions.ts';
import type { Vault } from '../vault/service.ts';
import { checkUrl, type UrlPolicy } from './address.ts';
import { connectionIdOf, headerValue, type RunConnection, toolName, toolRule } from './kit.ts';

/** 회원 한 명이 둘 수 있는 연결 수 */
export const MAX_CONNECTIONS = 20;

/** mcp_http: 원격 MCP 서버(HTTP). google은 다음 이슈(OAuth)에서 쓴다. */
export type ConnectionKind = 'mcp_http' | 'google';

/** 앱에 보이는 연결. 토큰 값은 없고 "설정됨"과 끝 4자(긴 값일 때만)만 있다. */
export type Connection = {
  id: number;
  kind: ConnectionKind;
  name: string;
  url: string;
  enabled: boolean;
  auth: { header: string; set: boolean; hint: string | null } | null;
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

const bad = (message: string) => new AppError('invalid', 'bad_connection', message);
const secretName = (id: number) => `connection:${id}`;
const isId = (v: unknown) => Number.isInteger(v) && (v as number) > 0;

/** 한 회원의 바깥 서비스 연결과 봇별로 고른 연결. 토큰은 Vault에 암호화해 두고 행에는 이름만 둔다. */
export class ConnectionStore {
  private readonly db: Db;
  private readonly userId: number;
  private readonly vault: Vault;
  private readonly policy: UrlPolicy;
  private readonly mcp: ListOptions;

  /** mcp는 도구 목록을 받을 때의 설정(테스트가 fetch·시간을 바꾼다). */
  constructor(db: Db, userId: number, vault: Vault, policy: UrlPolicy = {}, mcp: ListOptions = {}) {
    this.db = db;
    this.userId = userId;
    this.vault = vault;
    this.policy = policy;
    this.mcp = mcp;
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
   * MCP 서버에서 도구 목록을 다시 받아 저장한다. 붙기 직전에 주소를 다시 검사한다(DNS가 바뀌었을 수 있다).
   * 실패하면 전에 받은 목록을 그대로 두고 toolsError에 까닭을 담는다.
   */
  async refresh(id: number, now = Date.now()): Promise<ToolsResult> {
    const r = this.row(id);
    if (!r) throw notFound();
    let toolsError: ToolsResult['toolsError'] = null;
    try {
      const tools = await listTools(await checkUrl(r.url, this.policy), this.headers(r), this.mcp);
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
        const url = await checkUrl(r.url, this.policy);
        const tools = r.tools_json ? (JSON.parse(r.tools_json) as McpTool[]) : [];
        out.push({
          id: r.id,
          name: r.name,
          url: url.href,
          headers: this.headers(r),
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

  /** 연결의 인증 헤더. 실행·목록 받기 직전에만 토큰을 푼다. 풀 수 없으면 AppError(값 없이). */
  private headers(r: Row): Record<string, string> {
    if (!r.auth_header || !r.secret_name) return {};
    let token: string | undefined;
    try {
      token = this.vault.reveal(this.userId, r.secret_name);
    } catch (e) {
      if (e instanceof AppError) throw e;
    }
    if (token === undefined)
      throw new AppError(
        'unavailable',
        'secret_unreadable',
        '저장한 토큰을 열 수 없어요. 토큰을 다시 넣어 주세요.',
      );
    return { [r.auth_header]: headerValue(r.auth_header, token) };
  }

  /** {name?, enabled?, auth?}. auth를 주면 토큰을 바꾼다. 주소는 바꿀 수 없다(지우고 다시 추가). */
  update(id: number, raw: unknown, now = Date.now()): Connection {
    const o = body(raw, ['name', 'enabled', 'auth']);
    const cur = this.row(id);
    if (!cur) throw notFound();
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

  /** 연결과 토큰을 지운다. 봇이 고른 연결 목록에서도 빠진다(외래 키 CASCADE). */
  remove(id: number): boolean {
    return this.transaction(() => {
      const ok = this.db.prepare('DELETE FROM connections WHERE user_id = ? AND id = ?').run(this.userId, id);
      if (ok.changes > 0) this.vault.remove(this.userId, secretName(id));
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

  private setAuth(id: number, auth: Auth, now: number) {
    this.vault.put(this.userId, secretName(id), auth.token, now);
    this.db
      .prepare('UPDATE connections SET auth_header = ?, secret_name = ? WHERE user_id = ? AND id = ?')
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
      tools: r.tools_json ? (JSON.parse(r.tools_json) as McpTool[]) : null,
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
