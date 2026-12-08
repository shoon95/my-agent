import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../core/errors.ts';
import type { McpFetch } from './client.ts';

/**
 * MCP 서버 로그인(OAuth 2.1) 중 우리 서버가 하는 일. MCP Authorization 규격을 따른다.
 * 401의 WWW-Authenticate·보호 자원 메타데이터(RFC 9728) → 인가 서버 메타데이터(RFC 8414, OpenID 설정)
 * → 동적 등록(RFC 7591) → 인가 코드 + PKCE S256(RFC 7636) + resource(RFC 8707) → 토큰 교환·갱신 → 폐기(RFC 7009).
 * 모든 바깥 주소는 부르는 쪽이 준 check(https·사설 주소 검사)를 지나고 리다이렉트는 따라가지 않는다.
 * 토큰·code·verifier·client_secret과 서버가 보낸 글은 오류 메시지에 넣지 않는다.
 */

export type OAuthDeps = { check: (raw: unknown) => Promise<URL>; fetch?: McpFetch; timeoutMs?: number };

/** 찾아낸 인가 서버 정보. 비밀이 아니라 DB에 둔다. */
export type OAuthServer = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  /** 토큰을 쓸 MCP 서버(RFC 8707 resource). 고정 인가 서버(Google)는 보내지 않는다. */
  resource?: string;
  scope?: string;
};

/** 동적 등록으로 받은 클라이언트. secret은 비밀이다. */
export type OAuthClient = {
  id: string;
  secret?: string;
  method: 'none' | 'client_secret_basic' | 'client_secret_post';
};

/** 인가 서버와 거기 등록한 클라이언트 */
export type Login = { server: OAuthServer; client: OAuthClient };

/**
 * idToken은 OpenID 서버가 함께 준 경우만(계정 이메일을 읽는 데 쓰고 저장하지 않는다).
 * scope는 서버가 실제로 허락한 범위(공백으로 나눈 글, 서버가 알려 줄 때만)
 */
export type Tokens = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number | null;
  idToken?: string;
  scope?: string;
};

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 100_000;
/** 헤더에 넣을 수 있는 보이는 ASCII만 받는다 */
const TOKEN_TEXT = /^[\x21-\x7E]{1,8192}$/;

const fail = (code: string, message: string) => new AppError('invalid', code, message);
const badMeta = () => fail('oauth_bad_metadata', '서비스의 로그인 설정(메타데이터)을 읽을 수 없어요.');
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const noSlash = (s: string) => s.replace(/\/+$/, '');

type Reply = { status: number; headers: Headers; json: Record<string, unknown> | undefined };

/** 검사한 주소로 한 번 보낸다. 답은 MAX_BYTES까지 JSON으로 읽고, read=false(probe)면 바로 닫는다. */
async function send(deps: OAuthDeps, raw: string, init: RequestInit, read = true): Promise<Reply> {
  const url = await deps.check(raw);
  const signal = AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS);
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url.href, { ...init, redirect: 'manual', signal });
  } catch {
    throw fail('oauth_unreachable', '로그인 서버에 연결하지 못했어요.');
  }
  const chunks: Uint8Array[] = [];
  try {
    for await (const c of read && res.body ? res.body : []) {
      chunks.push(c);
      if (chunks.reduce((n, x) => n + x.byteLength, 0) > MAX_BYTES) throw new Error('too large');
    }
  } catch {
    throw fail('oauth_bad_response', '로그인 서버의 답을 읽을 수 없어요.');
  } finally {
    void res.body?.cancel().catch(() => {});
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {}
  const obj = json && typeof json === 'object' && !Array.isArray(json) ? json : undefined;
  return { status: res.status, headers: res.headers, json: obj as Reply['json'] };
}

/** 후보 주소를 차례로 GET해 처음으로 200 JSON 객체를 준 것. 주소 검사 실패는 그대로 던진다. */
async function firstJson(deps: OAuthDeps, urls: (string | undefined)[]) {
  for (const u of urls) {
    if (!u) continue;
    const r = await send(deps, u, { headers: { accept: 'application/json' } }).catch((e: AppError) => {
      if (!e.code?.startsWith('oauth_')) throw e;
    });
    if (r?.status === 200 && r.json) return r.json;
  }
  return undefined;
}

/** 메타데이터가 밝힌 resource가 이 MCP 주소를 덮는가(같은 출처, 경로가 앞부분). */
function covers(resource: unknown, mcp: URL): boolean {
  if (typeof resource !== 'string' || !URL.canParse(resource)) return false;
  const r = new URL(resource);
  const path = noSlash(r.pathname);
  return r.origin === mcp.origin && (mcp.pathname === path || mcp.pathname.startsWith(`${path}/`));
}

const PROBE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'my-agent', version: '1' } },
});

/** MCP 서버의 인가 서버를 찾는다. 인증 없이 MCP 요청을 보내 401 헤더를 먼저 보고, 없으면 well-known 주소를 차례로 본다. */
export async function discover(mcp: URL, deps: OAuthDeps): Promise<OAuthServer> {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const probe = await send(deps, mcp.href, { method: 'POST', headers, body: PROBE }, false);
  const www = probe.status === 401 ? (probe.headers.get('www-authenticate') ?? '') : '';
  const param = (k: string) => new RegExp(`\\b${k}="([^"]*)"`, 'i').exec(www)?.[1];
  const base = `${mcp.origin}/.well-known/oauth-protected-resource`;
  const path = noSlash(mcp.pathname);
  const prm = await firstJson(deps, [param('resource_metadata'), path && base + path, base]);

  // 보호 자원 메타데이터가 없으면 MCP 서버의 출처를 인가 서버로 본다(2025-03-26 규격과의 호환).
  let issuer = mcp.origin;
  let resource = mcp.origin + path;
  let scope = param('scope');
  if (prm) {
    const as = Array.isArray(prm.authorization_servers) ? str(prm.authorization_servers[0]) : undefined;
    if (!as || (prm.resource !== undefined && !covers(prm.resource, mcp))) throw badMeta();
    issuer = as;
    resource = str(prm.resource) ?? resource;
    const scopes = prm.scopes_supported;
    if (!scope && Array.isArray(scopes) && scopes.length && scopes.every((s) => typeof s === 'string'))
      scope = scopes.join(' ');
  }

  // 경로가 있는 issuer는 RFC 8414 경로 끼우기 → OpenID 경로 끼우기 → OpenID 경로 붙이기 순서다.
  const iss = await deps.check(issuer);
  const [o, ip] = [iss.origin, noSlash(iss.pathname)];
  const m = await firstJson(deps, [
    `${o}/.well-known/oauth-authorization-server${ip}`,
    `${o}/.well-known/openid-configuration${ip}`,
    ip && `${o}${ip}/.well-known/openid-configuration`,
  ]);
  if (!m) throw fail('oauth_unsupported', '이 서비스는 표준 로그인(OAuth)을 알려 주지 않아요.');
  const server: OAuthServer = {
    issuer: str(m.issuer) ?? '',
    authorizationEndpoint: str(m.authorization_endpoint) ?? '',
    tokenEndpoint: str(m.token_endpoint) ?? '',
    registrationEndpoint: str(m.registration_endpoint),
    revocationEndpoint: str(m.revocation_endpoint),
    resource,
    scope,
  };
  if (noSlash(server.issuer) !== noSlash(issuer) || !server.authorizationEndpoint || !server.tokenEndpoint)
    throw badMeta();
  // 규격: S256을 밝히지 않은 인가 서버와는 진행하지 않는다.
  const methods = m.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes('S256'))
    throw fail('oauth_no_pkce', '이 서비스는 PKCE(S256)를 지원하지 않아 안전하게 연결할 수 없어요.');
  // 브라우저로 여는 인가 주소를 포함해 모든 주소를 미리 검사한다(https·공개 주소).
  const {
    authorizationEndpoint: a,
    tokenEndpoint: t,
    registrationEndpoint: g,
    revocationEndpoint: v,
  } = server;
  for (const e of [a, t, g, v]) if (e) await deps.check(e);
  return server;
}

/** 동적 클라이언트 등록(RFC 7591). 등록 주소가 없으면 지금은 연결할 수 없다. */
export async function register(server: OAuthServer, redirectUri: string, deps: OAuthDeps): Promise<Login> {
  if (!server.registrationEndpoint)
    throw fail('oauth_no_registration', '이 서비스는 앱 자동 등록을 지원하지 않아 지금은 연결할 수 없어요.');
  const r = await send(deps, server.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'my-agent',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(server.scope ? { scope: server.scope } : {}),
    }),
  });
  const id = str(r.json?.client_id);
  if ((r.status !== 200 && r.status !== 201) || !id || !TOKEN_TEXT.test(id))
    throw fail('oauth_register_failed', `서비스가 앱 등록을 받아 주지 않았어요(${r.status}).`);
  const secret = str(r.json?.client_secret);
  const asked = r.json?.token_endpoint_auth_method;
  if (!secret || asked === 'none') return { server, client: { id, method: 'none' } };
  const method = asked === 'client_secret_post' ? 'client_secret_post' : 'client_secret_basic';
  return { server, client: { id, secret, method } };
}

/** PKCE verifier(서버에만 둔다)와 S256 challenge */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** extra는 서비스마다 더 붙이는 인가 매개변수(예: Google의 access_type=offline) */
export function authorizeUrl(
  { server, client }: Login,
  redirectUri: string,
  state: string,
  challenge: string,
  extra: Record<string, string> = {},
) {
  const u = new URL(server.authorizationEndpoint);
  const q = {
    response_type: 'code',
    client_id: client.id,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(server.resource ? { resource: server.resource } : {}),
    ...(server.scope ? { scope: server.scope } : {}),
    ...extra,
  };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.href;
}

/** 토큰·폐기 주소에 보낼 폼. 등록 때 정한 방식으로 클라이언트를 인증한다. */
function form({ server, client }: Login, params: Record<string, string>): RequestInit {
  const body = new URLSearchParams(params);
  if (server.resource) body.set('resource', server.resource);
  // Basic 헤더로 인증할 때는 본문에 client_id를 겹쳐 보내지 않는다(RFC 6749 §2.3).
  const basic = Boolean(client.secret) && client.method === 'client_secret_basic';
  if (!basic) body.set('client_id', client.id);
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (client.secret && client.method === 'client_secret_post') body.set('client_secret', client.secret);
  if (basic && client.secret) {
    const pair = `${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`;
    headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
  }
  return { method: 'POST', headers, body: body.toString() };
}

/** 인가 코드 교환(grant_type=authorization_code) 또는 갱신(refresh_token). 갱신에서 새 refresh 토큰이 없으면 전 것을 쓴다. */
export async function token(
  login: Login,
  params: Record<string, string>,
  deps: OAuthDeps,
  now = Date.now(),
): Promise<Tokens> {
  const r = await send(deps, login.server.tokenEndpoint, form(login, params));
  if (r.status !== 200) {
    // 다시 로그인해야 하는 오류만 따로 알린다. 서버가 보낸 설명(error_description)은 옮기지 않는다.
    if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(String(r.json?.error)))
      throw fail('oauth_invalid_grant', '로그인이 만료됐거나 취소됐어요. 다시 로그인해 주세요.');
    throw fail('oauth_token_failed', `로그인 서버가 토큰 요청을 ${r.status} 오류로 거절했어요.`);
  }
  const access = str(r.json?.access_token);
  const type = r.json?.token_type;
  if (!access || !TOKEN_TEXT.test(access) || (type !== undefined && String(type).toLowerCase() !== 'bearer'))
    throw fail('oauth_bad_response', '로그인 서버가 쓸 수 없는 토큰을 줬어요.');
  const refresh = str(r.json?.refresh_token);
  const ttl = r.json?.expires_in;
  return {
    accessToken: access,
    refreshToken: refresh && TOKEN_TEXT.test(refresh) ? refresh : params.refresh_token,
    expiresAt: typeof ttl === 'number' && ttl > 0 ? now + Math.floor(ttl * 1000) : null,
    idToken: str(r.json?.id_token),
    scope: str(r.json?.scope),
  };
}

/** 토큰 폐기(RFC 7009). 할 수 있으면 알리고, 실패는 무시한다. */
export async function revoke(login: Login, t: Omit<Tokens, 'expiresAt'>, deps: OAuthDeps): Promise<void> {
  if (!login.server.revocationEndpoint) return;
  const [token, hint] = t.refreshToken ? [t.refreshToken, 'refresh_token'] : [t.accessToken, 'access_token'];
  const init = form(login, { token, token_type_hint: hint });
  await send(deps, login.server.revocationEndpoint, init, false).catch(() => {});
}
