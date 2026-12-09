import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { discover, type Login, pinnedFetch, pinnedLookup, pkce, token } from '../src/adapters/mcp/oauth.ts';
import { createApp } from '../src/compose.ts';
import type { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { checkTarget } from '../src/modules/connections/address.ts';
import { LOGIN_TTL_MS, PendingLogins } from '../src/modules/connections/oauth.ts';
import { FakeRunner } from './fake-runner.ts';

// --- 흉내 인가 서버 + 보호된 MCP 서버(도구 1개). 내준 비밀 값은 모두 issued에 모아 응답·로그·DB에 없는지 본다.
const fake = {
  header: true,
  pkce: true,
  privateAs: false,
  ttl: 3600,
  /** 인가 서버 메타데이터에 authorization_response_iss_parameter_supported: true를 넣는다 */
  issSupported: false,
  refresh: 'ok' as 'ok' | 'invalid_grant' | 'error',
  refreshCalls: 0,
  /** 늦게 답하기(ms): 갱신·코드 교환·폐기·등록 */
  slow: { refresh: 0, code: 0, revoke: 0, register: 0 },
  paths: [] as string[],
  revoked: [] as string[],
  issued: [] as string[],
};
const SECRET = `cs_${randomBytes(12).toString('hex')}`;
const codes = new Map<string, { challenge: string; redirect: string }>();
const access = new Set<string>();
const refresh = new Set<string>();
const issue = (kind: string) => {
  const v = `${kind}_${randomBytes(16).toString('hex')}`;
  fake.issued.push(v);
  return v;
};
let base = '';
const read = async (req: IncomingMessage) => {
  let s = '';
  for await (const c of req) s += c;
  return s;
};
const json = (res: import('node:http').ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', base);
  fake.paths.push(url.pathname);
  const prm = {
    resource: `${base}/mcp`,
    authorization_servers: [fake.privateAs ? 'http://10.0.0.5/as' : `${base}/as`],
    scopes_supported: ['wiki.read', 'wiki.write'],
  };
  if (url.pathname === '/mcp') {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (!access.has(token)) {
      const www = fake.header ? `Bearer resource_metadata="${base}/meta/prm", scope="wiki.read"` : 'Bearer';
      return void res.writeHead(401, { 'www-authenticate': www }).end();
    }
    const msg = JSON.parse(await read(req)) as { id?: number; method: string };
    if (msg.id === undefined) return void res.writeHead(202).end();
    const result =
      msg.method === 'initialize'
        ? {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'f', version: '1' },
          }
        : { tools: [{ name: 'read_wiki', description: '위키', annotations: { readOnlyHint: true } }] };
    return json(res, 200, { jsonrpc: '2.0', id: msg.id, result });
  }
  if (url.pathname === '/meta/prm' || url.pathname === '/.well-known/oauth-protected-resource/mcp')
    return json(res, 200, prm);
  if (url.pathname === '/.well-known/oauth-authorization-server/as')
    return json(res, 200, {
      issuer: `${base}/as`,
      authorization_endpoint: `${base}/as/authorize`,
      token_endpoint: `${base}/as/token`,
      registration_endpoint: `${base}/as/register`,
      revocation_endpoint: `${base}/as/revoke`,
      ...(fake.pkce ? { code_challenge_methods_supported: ['S256'] } : {}),
      ...(fake.issSupported ? { authorization_response_iss_parameter_supported: true } : {}),
    });
  if (url.pathname === '/as/register') {
    await new Promise((r) => setTimeout(r, fake.slow.register));
    return json(res, 201, {
      client_id: 'client-1',
      client_secret: SECRET,
      token_endpoint_auth_method: 'client_secret_basic',
    });
  }
  if (url.pathname === '/as/authorize') {
    const q = url.searchParams;
    const code = issue('code');
    codes.set(code, { challenge: q.get('code_challenge') ?? '', redirect: q.get('redirect_uri') ?? '' });
    const back = new URL(q.get('redirect_uri') ?? '');
    back.search = new URLSearchParams({ code, state: q.get('state') ?? '', iss: `${base}/as` }).toString();
    return void res.writeHead(302, { location: back.href }).end();
  }
  const form = new URLSearchParams(await read(req));
  if (url.pathname === '/as/revoke') {
    await new Promise((r) => setTimeout(r, fake.slow.revoke));
    fake.revoked.push(form.get('token') ?? '');
    return void res.writeHead(200).end();
  }
  // 토큰: 클라이언트 인증(Basic)·PKCE·redirect_uri·resource를 모두 확인한다.
  const basic = `Basic ${Buffer.from(`client-1:${SECRET}`).toString('base64')}`;
  if (req.headers.authorization !== basic || form.get('resource') !== `${base}/mcp`)
    return json(res, 401, { error: 'invalid_client' });
  // Basic으로 인증하면 본문에 client_id를 겹쳐 보내지 않는다(RFC 6749 §2.3). 엄격한 서버처럼 거절한다.
  if (form.has('client_id')) return json(res, 400, { error: 'invalid_request' });
  if (form.get('grant_type') === 'authorization_code') {
    await new Promise((r) => setTimeout(r, fake.slow.code));
    const c = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const verifier = form.get('code_verifier') ?? '';
    fake.issued.push(verifier);
    const s256 = createHash('sha256').update(verifier).digest('base64url');
    if (!c || c.challenge !== s256 || c.redirect !== form.get('redirect_uri'))
      return json(res, 400, { error: 'invalid_grant' });
  } else {
    fake.refreshCalls++;
    await new Promise((r) => setTimeout(r, 30 + fake.slow.refresh));
    if (fake.refresh === 'error') return json(res, 503, { error: 'temporarily_unavailable' });
    if (fake.refresh === 'invalid_grant' || !refresh.delete(form.get('refresh_token') ?? ''))
      return json(res, 400, { error: 'invalid_grant', error_description: SECRET });
  }
  const [a, r] = [issue('at'), issue('rt')];
  access.add(a);
  refresh.add(r);
  json(res, 200, { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: fake.ttl });
});

const config = {
  ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }),
  dataDir: ':memory:',
  secretsKey: randomBytes(32),
  mcpAllowHttp: true,
  mcpAllowPrivateHosts: ['127.0.0.1'],
  publicUrl: 'https://agent.example.com',
};
const db = openDb(':memory:');
const app = createApp(config, db, new FakeRunner());
const noUrl = createApp({ ...config, publicUrl: undefined }, openDb(':memory:'), new FakeRunner());
const policy = { allowHttp: true, allowPrivateHosts: ['127.0.0.1'] };
const deps = { check: (raw: unknown) => checkTarget(raw, policy) };
let appBase = '';
let noUrlBase = '';
const logged: string[] = [];
const original = { log: console.log, error: console.error, warn: console.warn };
const sessions = { me: '', other: '', lonely: '' };

/** 서버 응답 원문에 내준 비밀 값이 없는지 함께 본다. */
async function call(method: string, path: string, token = sessions.me, at = appBase, body?: unknown) {
  const r = await fetch(`${at}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    redirect: 'manual',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  for (const v of [...fake.issued, SECRET]) assert.ok(!raw.includes(v), `응답에 비밀 값: ${path}`);
  return {
    status: r.status,
    raw,
    location: r.headers.get('location'),
    json: raw.startsWith('{') ? JSON.parse(raw) : {},
  };
}

/** 시작 → 인가 주소를 따라감(로그인 흉내) → 콜백 주소(공개 주소를 이 서버로 바꿔)를 돌려준다. */
async function login(id: number, extra: Record<string, string> = {}) {
  const started = await call('POST', `/v1/connections/${id}/oauth/start`);
  assert.equal(started.status, 200, started.raw);
  const authorize = new URL(started.json.authorizeUrl);
  const back = new URL((await fetch(authorize, { redirect: 'manual' })).headers.get('location') ?? '');
  for (const [k, v] of Object.entries(extra)) back.searchParams.set(k, v);
  return { authorize, callback: `${back.pathname}${back.search}` };
}

/** 콜백 응답의 앱 주소에서 handle을 꺼낸다 */
const handleOf = (location: string | null) => new URL(location ?? 'x:').searchParams.get('handle') ?? '';
const finish = (id: number, handle: string, token = sessions.me) =>
  call('POST', `/v1/connections/${id}/oauth/finish`, token, appBase, { handle });

/** 시작 → 인가 → 콜백 → 앱이 finish까지 */
async function connect(id: number) {
  const done = await call('GET', (await login(id)).callback, '');
  return finish(id, handleOf(done.location));
}
type View = {
  id: number;
  oauth: { status: string; expiresAt: number } | null;
  auth: unknown;
  tools: unknown[];
};
const conn = async (id: number) =>
  ((await call('GET', '/v1/connections')).json.connections as View[]).find((c) => c.id === id);

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const a of [app, noUrl]) await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  appBase = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  noUrlBase = `http://127.0.0.1:${(noUrl.server.address() as AddressInfo).port}`;
  const up = async (a: typeof app, email: string) =>
    (await a.accounts.signup({ email, password: 'password-1', signupCode: config.signupCode })).token;
  sessions.me = await up(app, 'me@example.invalid');
  sessions.other = await up(app, 'other@example.invalid');
  sessions.lonely = await up(noUrl, 'me@example.invalid');
  for (const level of ['log', 'error', 'warn'] as const)
    console[level] = (...args: unknown[]) => logged.push(args.map(String).join(' '));
});

after(() => {
  Object.assign(console, original);
  for (const v of [...fake.issued, SECRET]) assert.ok(!logged.join('\n').includes(v), '로그에 비밀 값');
  for (const s of [server, app.server, noUrl.server]) s.close();
});

test('찾기: 401 헤더의 메타데이터 주소를 먼저, 없으면 well-known 경로를 본다. S256이 없거나 인가 서버가 내부 주소면 거절', async () => {
  fake.paths = [];
  const found = await discover(new URL(`${base}/mcp`), deps);
  assert.deepEqual(
    [found.issuer, found.resource, found.scope, found.registrationEndpoint],
    [`${base}/as`, `${base}/mcp`, 'wiki.read', `${base}/as/register`],
  );
  assert.ok(fake.paths.includes('/meta/prm'));
  fake.header = false;
  fake.paths = [];
  assert.equal((await discover(new URL(`${base}/mcp`), deps)).scope, 'wiki.read wiki.write');
  assert.ok(fake.paths.includes('/.well-known/oauth-protected-resource/mcp'));
  fake.pkce = false;
  await assert.rejects(discover(new URL(`${base}/mcp`), deps), (e: AppError) => e.code === 'oauth_no_pkce');
  fake.pkce = true;
  fake.privateAs = true;
  await assert.rejects(discover(new URL(`${base}/mcp`), deps), (e: AppError) => e.code === 'private_address');
  Object.assign(fake, { header: true, privateAs: false });
  // https만 허용하는 기본 정책이면 http 메타데이터 주소부터 막힌다.
  const strict = { check: (raw: unknown) => checkTarget(raw, { allowPrivateHosts: ['127.0.0.1'] }) };
  await assert.rejects(discover(new URL(`${base}/mcp`), strict), (e: AppError) => e.code === 'bad_url');
  const { verifier, challenge } = pkce();
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
  assert.ok(verifier.length >= 43);
});

test('state: 32바이트 일회용, 10분 지나면 무효, 같은 연결을 다시 시작하면 전 것은 무효', () => {
  const logins = new PendingLogins('https://agent.example.com');
  const p = { userId: 1, connectionId: 2, verifier: 'v', redirectUri: 'r' } as never;
  const s1 = logins.add(p, 0);
  assert.match(s1, /^[\w-]{43}$/);
  const s2 = logins.add(p, 0);
  assert.equal(logins.take(s1, 1), undefined);
  assert.equal(logins.take(s2, LOGIN_TTL_MS), undefined);
  const s3 = logins.add(p, 0);
  assert.ok(logins.take(s3, 1));
  assert.equal(logins.take(s3, 1), undefined);
  assert.throws(
    () => new PendingLogins(undefined).callbackUrl(),
    (e: AppError) => e.code === 'public_url_missing',
  );
});

test('로그인 연결: 등록·PKCE·resource로 토큰을 받아 봉인하고 도구 목록을 받는다. 콜백은 한 번만, 남의 연결은 404', async () => {
  const made = await fetch(`${appBase}/v1/connections`, {
    method: 'POST',
    headers: { authorization: `Bearer ${sessions.me}` },
    body: JSON.stringify({ name: '위키', url: `${base}/mcp` }),
  }).then((r) => r.json() as Promise<{ connection: { id: number }; toolsError: { code: string } }>);
  const id = made.connection.id;
  assert.equal(made.toolsError.code, 'mcp_status');
  assert.equal((await call('POST', `/v1/connections/${id}/oauth/start`, sessions.other)).status, 404);
  const lonely = await call('POST', '/v1/connections/1/oauth/start', sessions.lonely, noUrlBase);
  assert.deepEqual([lonely.status, lonely.json.error.code], [503, 'public_url_missing']);

  const { authorize, callback } = await login(id);
  const q = authorize.searchParams;
  assert.deepEqual(
    ['response_type', 'client_id', 'redirect_uri', 'code_challenge_method', 'resource', 'scope'].map((k) =>
      q.get(k),
    ),
    ['code', 'client-1', 'https://agent.example.com/v1/oauth/callback', 'S256', `${base}/mcp`, 'wiki.read'],
  );
  const done = await call('GET', callback, '');
  const handle = handleOf(done.location);
  assert.match(handle, /^[\w-]{43}$/);
  assert.deepEqual(
    [done.status, done.location],
    [302, `myagent://oauth?connection=${id}&result=authorized&handle=${handle}`],
  );
  assert.match(done.raw, /로그인했어요/);
  // 콜백만으로는 연결되지 않는다. 시작한 회원이 앱에서 finish를 불러야 토큰을 받는다.
  assert.equal((await conn(id))?.oauth ?? null, null);
  const finished = await finish(id, handle);
  assert.equal(finished.status, 200, finished.raw);
  assert.equal(finished.json.connection.oauth.status, 'connected');
  const again = await finish(id, handle);
  assert.deepEqual([again.status, again.json.error.code], [400, 'oauth_expired']);
  const c = await conn(id);
  assert.equal(c?.auth, null);
  assert.equal(c?.oauth?.status, 'connected');
  assert.ok(Math.abs((c?.oauth?.expiresAt ?? 0) - Date.now() - 3600_000) < 10_000);
  assert.equal(c?.tools.length, 1);
  // 같은 콜백을 다시 쓰면 만료로 본다.
  assert.equal((await call('GET', callback, '')).location, 'myagent://oauth?result=expired');
  // 토큰·client_secret은 보관함에만 있고 힌트도 남기지 않는다.
  assert.deepEqual(
    db
      .prepare('SELECT name, hint FROM secrets')
      .all()
      .map((r) => ({ ...r })),
    [{ name: `connection:${id}:oauth`, hint: null }],
  );
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  for (const { name } of tables.filter((t) => !['secrets', 'user_keys'].includes(t.name))) {
    const dump = JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all());
    for (const v of [...fake.issued, SECRET]) assert.ok(!dump.includes(v), `${name}에 비밀 값`);
  }

  // 사용자가 거절했거나 iss가 다르면 토큰을 바꾸지 않는다.
  const denied = await login(id, { error: 'access_denied' });
  assert.equal(
    (await call('GET', denied.callback, '')).location,
    `myagent://oauth?connection=${id}&result=denied`,
  );
  const mixed = await login(id, { iss: 'https://evil.example.com' });
  assert.equal(
    (await call('GET', mixed.callback, '')).location,
    `myagent://oauth?connection=${id}&result=failed`,
  );
  assert.equal(
    (await call('GET', '/v1/oauth/callback?state=nope&code=x', '')).location,
    'myagent://oauth?result=expired',
  );

  // 로그인 CSRF: 한 회원이 만든 인가 주소를 다른 회원이 열어 승인해도, 그 회원(또는 다른 연결 id)이 finish하면 거절되고
  // handle은 지워져 시작한 회원도 쓸 수 없다(시작한 회원은 애초에 handle을 받지 못한다).
  const tokens = () => fake.issued.filter((v) => /^(at|rt)_/.test(v)).length;
  const issuedBefore = tokens();
  const stolen = handleOf((await call('GET', (await login(id)).callback, '')).location);
  const other = await finish(id, stolen, sessions.other);
  assert.deepEqual([other.status, other.json.error.code], [400, 'oauth_expired']);
  assert.equal((await finish(id, stolen)).status, 400);
  const wrongId = handleOf((await call('GET', (await login(id)).callback, '')).location);
  assert.equal((await finish(id + 99, wrongId)).status, 400);
  assert.equal((await finish(id, '')).status, 400);
  assert.equal(tokens(), issuedBefore, '거절된 finish는 토큰을 받지 않는다');
});

test('실행 직전 갱신: 만료가 가까우면 한 번만 갱신하고, 거절되면 다시 로그인 필요로 두고 그 연결을 뺀다. 끊으면 폐기한다', async () => {
  const user = app.accounts.authenticate(`Bearer ${sessions.me}`);
  assert.ok(user);
  const s = app.scope(user);
  const id = (await conn(1))?.id as number;
  fake.ttl = 30; // 60초 안에 만료 → 실행 직전에 갱신
  assert.equal((await connect(id)).status, 200);
  s.connections.setBotConnections('assistant', [id]);
  fake.refreshCalls = 0; // 콜백 뒤 목록 받기에서 이미 한 번 갱신했다
  const before = fake.issued.filter((v) => v.startsWith('at_')).at(-1);
  const runs = await Promise.all([s.connections.forRun(['assistant']), s.connections.forRun(['assistant'])]);
  assert.equal(fake.refreshCalls, 1, '동시에 불러도 갱신은 한 번');
  const after = fake.issued.filter((v) => v.startsWith('at_')).at(-1);
  assert.notEqual(after, before);
  for (const r of runs) assert.deepEqual(r[0]?.headers, { Authorization: `Bearer ${after}` });

  fake.refresh = 'invalid_grant';
  assert.deepEqual(await s.connections.forRun(['assistant']), []);
  assert.equal((await conn(id))?.oauth?.status, 'reauth_required');
  assert.match(logged.join('\n'), new RegExp(`#${id}\\)을 이번 실행에서 뺐어요: oauth_reauth_required`));
  const listed = await call('POST', `/v1/connections/${id}/refresh`);
  assert.equal(listed.json.toolsError.code, 'oauth_reauth_required');

  const lastRefresh = fake.issued.filter((v) => v.startsWith('rt_')).at(-1);
  const cut = await call('DELETE', `/v1/connections/${id}/oauth`);
  assert.equal(cut.json.connection.oauth, null);
  assert.equal(fake.revoked.at(-1), lastRefresh);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM secrets').get() as { n: number }).n, 0);
  Object.assign(fake, { ttl: 3600, refresh: 'ok' });
});

test('겹친 요청: 늦게 거절된 갱신·늦은 폐기가 새 로그인을 덮지 않고, 코드 교환 중 지운 연결은 토큰을 남기지 않는다', async () => {
  const user = app.accounts.authenticate(`Bearer ${sessions.me}`);
  assert.ok(user);
  const s = app.scope(user);
  const made = await call('POST', '/v1/connections', sessions.me, appBase, {
    name: '겹침',
    url: `${base}/mcp`,
  });
  const id = made.json.connection.id as number;
  s.connections.setBotConnections('assistant', [id]);
  const oauthSecrets = () =>
    (
      db.prepare('SELECT COUNT(*) AS n FROM secrets WHERE name = ?').get(`connection:${id}:oauth`) as {
        n: number;
      }
    ).n;

  // 앞서 읽은 행으로 판단하지 않는다: 다른 갱신이 끝난 뒤면 다시 갱신하지 않는다(돌려받은 refresh 토큰을 버리지 않게).
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  const stale = db.prepare('SELECT * FROM connections WHERE id = ?').get(id);
  fake.ttl = 3600;
  await s.connections.forRun(['assistant']);
  fake.refreshCalls = 0;
  const headers = (s.connections as unknown as { headers: (r: unknown) => Promise<unknown> }).headers.bind(
    s.connections,
  );
  const latest = fake.issued.filter((v) => v.startsWith('at_')).at(-1);
  assert.deepEqual(await headers(stale), { Authorization: `Bearer ${latest}` });
  assert.equal(fake.refreshCalls, 0, '낡은 행을 보고 한 번 더 갱신하지 않는다');

  // 거절될 갱신이 도는 사이 다시 로그인하면, 늦게 온 거절이 새 로그인을 '다시 로그인 필요'로 덮지 않는다.
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  Object.assign(fake, { refresh: 'invalid_grant', ttl: 3600 });
  fake.slow.refresh = 300;
  const failing = s.connections.forRun(['assistant']);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await connect(id)).status, 200);
  await failing;
  assert.equal((await conn(id))?.oauth?.status, 'connected');
  Object.assign(fake, { refresh: 'ok' });
  fake.slow.refresh = 0;

  // 폐기를 기다리는 사이 다시 로그인해도 새 토큰은 남는다(먼저 지우고 나중에 폐기를 알린다).
  fake.slow.revoke = 300;
  const cutting = call('DELETE', `/v1/connections/${id}/oauth`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await conn(id))?.oauth, null, '폐기 응답 전에 이미 지웠다');
  assert.equal((await connect(id)).status, 200);
  assert.equal((await cutting).status, 200);
  assert.equal((await conn(id))?.oauth?.status, 'connected');
  // 폐기를 기다리는 사이 연결을 지우면 404
  const cutting2 = call('DELETE', `/v1/connections/${id}/oauth`);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await call('DELETE', `/v1/connections/${id}`)).status, 200);
  assert.equal((await cutting2).status, 404);
  fake.slow.revoke = 0;

  // 코드를 토큰으로 바꾸는 사이 연결을 지우면 404이고 보관함에 주인 없는 토큰이 남지 않는다.
  const again = await call('POST', '/v1/connections', sessions.me, appBase, {
    name: '겹침2',
    url: `${base}/mcp`,
  });
  const id2 = again.json.connection.id as number;
  const handle = handleOf((await call('GET', (await login(id2)).callback, '')).location);
  fake.slow.code = 300;
  const finishing = finish(id2, handle);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await call('DELETE', `/v1/connections/${id2}`)).status, 200);
  assert.equal((await finishing).status, 404);
  fake.slow.code = 0;
  const left = db.prepare('SELECT name FROM secrets WHERE name LIKE ?').all(`connection:${id2}%`);
  assert.deepEqual(left, []);
  assert.equal(oauthSecrets(), 0);
});

test('X1 다시 시작: 같은 연결의 새 로그인을 시작하면 전 콜백이 이미 준 handle도 무효다', () => {
  const logins = new PendingLogins('https://agent.example.com');
  const p = {
    userId: 1,
    connectionId: 2,
    verifier: 'v',
    redirectUri: 'r',
    generation: 0,
    attempt: 1,
  } as never;
  const other = {
    userId: 1,
    connectionId: 3,
    verifier: 'v',
    redirectUri: 'r',
    generation: 0,
    attempt: 1,
  } as never;
  const a = logins.take(logins.add(p, 0), 1);
  assert.ok(a);
  const handleA = logins.park(a, 'code-a', 1);
  const keep = logins.park(logins.take(logins.add(other, 0), 1) as never, 'code-o', 1);
  logins.add(p, 2); // 계정 B로 다시 시작
  assert.equal(logins.claim(handleA, 1, 2, 3), undefined, '늦게 온 A의 handle은 쓸 수 없다');
  assert.ok(logins.claim(keep, 1, 3, 3), '다른 연결의 handle은 그대로');
});

test('X7 PUBLIC_URL이 http면 로그인 시작을 막는다(콜백으로 code가 온다)', () => {
  assert.throws(
    () => new PendingLogins('http://agent.example.com').callbackUrl(),
    (e: AppError) => e.code === 'public_url_insecure' && !e.message.includes('agent.example.com'),
  );
  assert.equal(
    new PendingLogins('https://agent.example.com').callbackUrl(),
    'https://agent.example.com/v1/oauth/callback',
  );
});

test('X4 iss: 인가 서버가 iss를 붙인다고 밝혔으면 콜백에 iss가 없을 때 거절한다', async () => {
  const made = await call('POST', '/v1/connections', sessions.me, appBase, {
    name: 'iss',
    url: `${base}/mcp`,
  });
  const id = made.json.connection.id as number;
  const withoutIss = (callback: string) => {
    const u = new URL(callback, appBase);
    u.searchParams.delete('iss');
    return `${u.pathname}${u.search}`;
  };
  fake.issSupported = true;
  try {
    const missing = await call('GET', withoutIss((await login(id)).callback), '');
    assert.equal(missing.location, `myagent://oauth?connection=${id}&result=failed`);
    const ok = await call('GET', (await login(id)).callback, '');
    assert.match(ok.location ?? '', /result=authorized/);
  } finally {
    fake.issSupported = false;
  }
  // 밝히지 않은 서버는 iss가 없어도 된다(state가 그 인가 서버에 묶여 있다).
  const legacy = await call('GET', withoutIss((await login(id)).callback), '');
  assert.match(legacy.location ?? '', /result=authorized/);
  // 저장한 인가 서버 정보(oauth_json)에 함께 남는다.
  fake.issSupported = true;
  try {
    assert.equal((await connect(id)).status, 200);
  } finally {
    fake.issSupported = false;
  }
  const row = db.prepare('SELECT oauth_json FROM connections WHERE id = ?').get(id) as { oauth_json: string };
  assert.equal(JSON.parse(row.oauth_json).server.issParameterSupported, true);
});

test('X2 늦은 코드 교환: 교환하는 사이 끊거나 인증을 바꾸면 늦게 온 토큰으로 다시 붙이지 않는다', async () => {
  const made = await call('POST', '/v1/connections', sessions.me, appBase, {
    name: '늦음',
    url: `${base}/mcp`,
  });
  const id = made.json.connection.id as number;
  assert.equal((await connect(id)).status, 200);
  const late = async (meanwhile: () => Promise<unknown>) => {
    const handle = handleOf((await call('GET', (await login(id)).callback, '')).location);
    fake.slow.code = 300;
    try {
      const finishing = finish(id, handle);
      await new Promise((r) => setTimeout(r, 50));
      await meanwhile();
      return await finishing;
    } finally {
      fake.slow.code = 0;
    }
  };
  const cut = await late(() => call('DELETE', `/v1/connections/${id}/oauth`));
  assert.deepEqual([cut.status, cut.json.error.code], [409, 'oauth_changed']);
  assert.equal((await conn(id))?.oauth, null, '끊은 연결이 다시 붙지 않는다');

  const swapped = await late(() =>
    call('PATCH', `/v1/connections/${id}`, sessions.me, appBase, { auth: { token: 'static-token-123' } }),
  );
  assert.deepEqual([swapped.status, swapped.json.error.code], [409, 'oauth_changed']);
  const c = await conn(id);
  assert.equal(c?.oauth, null);
  assert.ok(c?.auth, '바꾼 정적 토큰이 그대로 있다');
  const oauthSecret = db
    .prepare('SELECT COUNT(*) AS n FROM secrets WHERE name = ?')
    .get(`connection:${id}:oauth`);
  assert.equal((oauthSecret as { n: number }).n, 0);
  // 그 뒤 새로 시작한 로그인은 된다.
  assert.equal((await connect(id)).status, 200);
});

test('X3 늦은 갱신: 갱신하는 사이 인증이 바뀌면 새 토큰도 전 토큰도 이번 실행에 주지 않는다', async () => {
  const user = app.accounts.authenticate(`Bearer ${sessions.me}`);
  assert.ok(user);
  const s = app.scope(user);
  const made = await call('POST', '/v1/connections', sessions.me, appBase, {
    name: '갱신',
    url: `${base}/mcp`,
  });
  const id = made.json.connection.id as number;
  s.connections.setBotConnections('assistant', [id]);
  const during = async (mode: 'ok' | 'error', meanwhile: () => Promise<unknown>) => {
    fake.ttl = 30; // 60초 안에 만료 → 실행 직전에 갱신
    assert.equal((await connect(id)).status, 200);
    Object.assign(fake, { refresh: mode });
    fake.slow.refresh = 300;
    try {
      const running = s.connections.forRun(['assistant']);
      await new Promise((r) => setTimeout(r, 50));
      await meanwhile();
      return await running;
    } finally {
      Object.assign(fake, { refresh: 'ok', ttl: 3600 });
      fake.slow.refresh = 0;
    }
  };
  // 갱신은 성공했지만 그사이 끊었다 → 저장하지 않고 이번 실행에서 뺀다.
  assert.deepEqual(await during('ok', () => call('DELETE', `/v1/connections/${id}/oauth`)), []);
  assert.equal((await conn(id))?.oauth, null);
  assert.match(logged.join('\n'), new RegExp(`#${id}\\)을 이번 실행에서 뺐어요: oauth_changed`));
  // 갱신이 잠깐 실패(5xx)했고 그사이 정적 토큰으로 바꿨다 → 전 로그인 토큰으로 되돌아가지 않는다.
  const swap = () =>
    call('PATCH', `/v1/connections/${id}`, sessions.me, appBase, { auth: { token: 'static-token-456' } });
  assert.deepEqual(await during('error', swap), []);
  // 인증이 그대로면 잠깐의 실패 때 아직 유효한 토큰을 쓴다(기존 동작).
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  const held = fake.issued.filter((v) => v.startsWith('at_')).at(-1);
  Object.assign(fake, { refresh: 'error', ttl: 3600 });
  try {
    const run = await s.connections.forRun(['assistant']);
    assert.deepEqual(run[0]?.headers, { Authorization: `Bearer ${held}` });
  } finally {
    fake.refresh = 'ok';
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lastIssued = (kind: 'at' | 'rt') => fake.issued.filter((v) => v.startsWith(`${kind}_`)).at(-1);
/** 기다리지 않고 보낸 폐기가 도착할 때까지(최대 2초) 본다 */
async function revokedSoon(v: string | undefined) {
  for (let i = 0; i < 100 && !fake.revoked.includes(v ?? ''); i++) await sleep(20);
  return v !== undefined && fake.revoked.includes(v);
}
const newConnection = async (name: string) =>
  (await call('POST', '/v1/connections', sessions.me, appBase, { name, url: `${base}/mcp` })).json.connection
    .id as number;
const myStore = () => {
  const user = app.accounts.authenticate(`Bearer ${sessions.me}`);
  assert.ok(user);
  return app.scope(user).connections;
};
const oauthJson = (id: number) =>
  (db.prepare('SELECT oauth_json FROM connections WHERE id = ?').get(id) as { oauth_json: string | null })
    .oauth_json;

test('C2 버린 토큰 폐기: 갱신·코드 교환 중 인증이 바뀌어 저장하지 않은 새 토큰은 인가 서버에 폐기를 알린다', async () => {
  const s = myStore();
  const id = await newConnection('폐기');
  s.setBotConnections('assistant', [id]);
  fake.ttl = 30; // 60초 안에 만료 → 실행 직전에 갱신
  assert.equal((await connect(id)).status, 200);
  fake.ttl = 3600;
  fake.slow.refresh = 300;
  try {
    const running = s.forRun(['assistant']);
    await sleep(50);
    await call('DELETE', `/v1/connections/${id}/oauth`);
    assert.deepEqual(await running, []);
  } finally {
    fake.slow.refresh = 0;
  }
  assert.ok(await revokedSoon(lastIssued('rt')), '갱신 응답으로 받은 refresh 토큰을 폐기한다');

  assert.equal((await connect(id)).status, 200);
  const handle = handleOf((await call('GET', (await login(id)).callback, '')).location);
  fake.slow.code = 300;
  try {
    const finishing = finish(id, handle);
    await sleep(50);
    await call('DELETE', `/v1/connections/${id}/oauth`);
    assert.equal((await finishing).status, 409);
  } finally {
    fake.slow.code = 0;
  }
  assert.ok(await revokedSoon(lastIssued('rt')), '코드 교환으로 받은 refresh 토큰을 폐기한다');
});

test('X10 다시 로그인: 전 로그인의 코드 교환·등록이 늦게 끝나도 저장하지 않고, 마지막에 시작한 로그인이 붙는다', async () => {
  const id = await newConnection('재시작');
  const handleA = handleOf((await call('GET', (await login(id)).callback, '')).location);
  let b: Awaited<ReturnType<typeof login>> | undefined;
  fake.slow.code = 300;
  try {
    const finishingA = finish(id, handleA);
    await sleep(50);
    b = await login(id); // 계정 B로 다시 시작
    const a = await finishingA;
    assert.deepEqual([a.status, a.json.error?.code], [409, 'oauth_changed']);
  } finally {
    fake.slow.code = 0;
  }
  assert.equal((await conn(id))?.oauth ?? null, null, '늦게 온 A 토큰을 저장하지 않는다');
  assert.ok(b);
  const doneB = await call('GET', b.callback, '');
  assert.equal((await finish(id, handleOf(doneB.location))).status, 200);
  assert.equal((await conn(id))?.oauth?.status, 'connected');

  // 등록이 늦게 끝난 전 시작은 409이고, 그 뒤에 시작한 로그인의 state를 지우지 않는다.
  fake.slow.register = 300;
  const startingA = call('POST', `/v1/connections/${id}/oauth/start`);
  await sleep(50);
  fake.slow.register = 0;
  const c = await login(id);
  const lateStart = await startingA;
  assert.deepEqual([lateStart.status, lateStart.json.error?.code], [409, 'oauth_changed']);
  assert.match((await call('GET', c.callback, '')).location ?? '', /result=authorized/);
});

test('X11 첫 로그인 중 끊기: 코드 교환 중에 끊으면 늦게 온 토큰으로 연결을 만들지 않는다', async () => {
  const id = await newConnection('첫로그인');
  const handle = handleOf((await call('GET', (await login(id)).callback, '')).location);
  fake.slow.code = 300;
  try {
    const finishing = finish(id, handle);
    await sleep(50);
    assert.equal((await call('DELETE', `/v1/connections/${id}/oauth`)).status, 200);
    const late = await finishing;
    assert.deepEqual([late.status, late.json.error?.code], [409, 'oauth_changed']);
  } finally {
    fake.slow.code = 0;
  }
  assert.equal((await conn(id))?.oauth ?? null, null);
});

test('X12 늦은 거절: 거절되기 전에 다시 로그인했으면 메타데이터가 같아도 새 로그인을 다시 로그인 필요로 바꾸지 않는다', async () => {
  const s = myStore();
  const id = await newConnection('거절');
  s.setBotConnections('assistant', [id]);
  const logins = new PendingLogins('https://agent.example.com');
  // 두 로그인에 같은 시각을 주면 만료 시각까지 메타데이터가 같다. 실행 때는 만료가 60초 안이라 갱신한다.
  const at = Date.now() - 3600_000 + 10_000;
  const signIn = async () => {
    const { authorizeUrl } = await s.oauthStart(id, logins, at);
    const back = new URL((await fetch(authorizeUrl, { redirect: 'manual' })).headers.get('location') ?? '');
    const p = logins.take(back.searchParams.get('state') ?? '', at);
    assert.ok(p);
    return s.oauthFinish(p, back.searchParams.get('code') ?? '', at);
  };
  await signIn();
  const metaA = oauthJson(id);
  fake.refresh = 'invalid_grant';
  fake.slow.refresh = 300;
  try {
    const failing = s.forRun(['assistant']);
    await sleep(50);
    await signIn(); // 같은 서비스에 다시 로그인
    assert.equal(oauthJson(id), metaA, '두 로그인의 메타데이터가 같다');
    assert.deepEqual(await failing, []);
  } finally {
    fake.refresh = 'ok';
    fake.slow.refresh = 0;
  }
  assert.equal((await conn(id))?.oauth?.status, 'connected');
  assert.match(logged.join('\n'), new RegExp(`#${id}\\)을 이번 실행에서 뺐어요: oauth_changed`));
});

test('X13 수명 0: 갱신으로 받은 접근 토큰이 이미 만료면 실행에 넘기지 않고, 돌려받은 갱신 토큰은 저장한다', async () => {
  const s = myStore();
  const id = await newConnection('수명0');
  s.setBotConnections('assistant', [id]);
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  fake.ttl = 0;
  try {
    assert.deepEqual(await s.forRun(['assistant']), []);
  } finally {
    fake.ttl = 3600;
  }
  assert.match(logged.join('\n'), new RegExp(`#${id}\\)을 이번 실행에서 뺐어요: oauth_token_expired`));
  assert.equal((await conn(id))?.oauth?.status, 'connected', '갱신 토큰은 살아 있다');
  // 회전된 갱신 토큰을 저장했으니 다음 실행에서 다시 갱신해 새 토큰을 쓴다.
  const run = await s.forRun(['assistant']);
  assert.deepEqual(run[0]?.headers, { Authorization: `Bearer ${lastIssued('at')}` });
});

test('X14 지우기: 없는 연결 번호는 메모리에 기록을 남기지 않고, 지운 연결의 기록도 정리한다', async () => {
  const s = myStore();
  const memory = s as unknown as { authGens: Map<number, number>; attempts: Map<number, number> };
  for (const n of [987_654, 987_655])
    assert.equal((await call('DELETE', `/v1/connections/${n}`)).status, 404);
  assert.ok(!memory.authGens.has(987_654) && !memory.authGens.has(987_655));
  const id = await newConnection('정리');
  s.setBotConnections('assistant', [id]);
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  assert.ok(memory.authGens.has(id) && memory.attempts.has(id));
  // 갱신이 잠깐 실패하는 사이 지워도 전 토큰을 이번 실행에 넘기지 않는다.
  Object.assign(fake, { refresh: 'error', ttl: 3600 });
  fake.slow.refresh = 300;
  try {
    const running = s.forRun(['assistant']);
    await sleep(50);
    assert.equal((await call('DELETE', `/v1/connections/${id}`)).status, 200);
    assert.deepEqual(await running, []);
  } finally {
    fake.refresh = 'ok';
    fake.slow.refresh = 0;
  }
  assert.ok(!memory.authGens.has(id) && !memory.attempts.has(id));
});

test('X15 등록 중 끊기: 로그인 등록 사이 끊으면 마무리할 수 없는 로그인 주소를 주지 않는다', async () => {
  const id = await newConnection('등록중끊기');
  fake.slow.register = 300;
  try {
    const starting = call('POST', `/v1/connections/${id}/oauth/start`);
    await sleep(50);
    assert.equal((await call('DELETE', `/v1/connections/${id}/oauth`)).status, 200);
    const late = await starting;
    assert.deepEqual([late.status, late.json.error?.code], [409, 'oauth_changed']);
  } finally {
    fake.slow.register = 0;
  }
});

test('X16 응답을 기다린 시간: 갱신 응답을 기다리는 사이 만료된 접근 토큰은 실행에 넘기지 않는다', async () => {
  const s = myStore();
  const id = await newConnection('기다림');
  s.setBotConnections('assistant', [id]);
  fake.ttl = 30;
  assert.equal((await connect(id)).status, 200);
  // 수명 1초 토큰을 1.2초 걸려 받았다(요청을 시작한 시각으로 보면 아직 살아 있다).
  Object.assign(fake, { ttl: 1 });
  fake.slow.refresh = 1200;
  try {
    assert.deepEqual(await s.forRun(['assistant']), []);
  } finally {
    fake.ttl = 3600;
    fake.slow.refresh = 0;
  }
  assert.match(logged.join('\n'), new RegExp(`#${id}\\)을 이번 실행에서 뺐어요: oauth_token_expired`));
});

test('X17 코드 교환을 기다린 시간: 교환이 늦고 이어지는 갱신이 실패하면 만료된 토큰으로 도구 목록을 받지 않는다', async () => {
  const id = await newConnection('늦은 교환');
  // 수명 1초 토큰을 1.2초 걸려 받았고, 곧바로 한 갱신도 503이다.
  Object.assign(fake, { ttl: 1, refresh: 'error' });
  fake.slow.code = 1200;
  try {
    const done = await call('GET', (await login(id)).callback, '');
    // 로그인 시작 때 찾기로 부른 /mcp는 빼고, 마무리 뒤 도구 목록 요청만 센다.
    const before = fake.paths.filter((x) => x === '/mcp').length;
    const res = await finish(id, handleOf(done.location));
    assert.equal(res.status, 200);
    assert.match(
      String((res.json.toolsError as { code?: string } | null)?.code),
      /^oauth_token_(failed|expired)$/,
    );
    assert.equal(
      fake.paths.filter((x) => x === '/mcp').length,
      before,
      '만료된 토큰으로 MCP를 부르지 않는다',
    );
  } finally {
    Object.assign(fake, { ttl: 3600, refresh: 'ok' });
    fake.slow.code = 0;
  }
});

/** 토큰 주소 흉내. 받은 Host 헤더를 기록하고 body를 그대로 답한다. */
async function tokenServer(body: () => Record<string, unknown>) {
  const hosts: string[] = [];
  const srv = createServer((req, res) => {
    hosts.push(req.headers.host ?? '');
    req.resume();
    json(res, 200, body());
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, hosts, port: (srv.address() as AddressInfo).port };
}

test('X6 IP 고정: 검사한 IP로만 붙고 Host는 원래 이름이다. 검사 뒤 DNS를 다시 묻지 않는다', async () => {
  const lookup = pinnedLookup('203.0.113.7');
  const all = await new Promise((r) => lookup('rebind.example.com', { all: true }, (_e, a) => r(a)));
  assert.deepEqual(all, [{ address: '203.0.113.7', family: 4 }]);
  const one = await new Promise((r) => lookup('rebind.example.com', {}, (_e, a, f) => r([a, f])));
  assert.deepEqual(one, ['203.0.113.7', 4]);

  // 이름(.invalid)은 DNS로 풀리지 않지만, 검사가 준 IP(여기선 흉내 서버)로 붙는다. 다시 풀었다면 실패한다.
  const t = await tokenServer(() => ({ access_token: 'at_pinned', token_type: 'Bearer', expires_in: 60 }));
  let checks = 0;
  const pinned = {
    check: async (raw: unknown) => {
      checks++;
      return { url: new URL(String(raw)), address: '127.0.0.1' };
    },
  };
  const login: Login = {
    server: {
      issuer: 'https://as.rebind.invalid',
      authorizationEndpoint: 'https://as.rebind.invalid/authorize',
      tokenEndpoint: `http://as.rebind.invalid:${t.port}/token`,
      resource: 'https://mcp.example.com/mcp',
    },
    client: { id: 'c', method: 'none' },
  };
  try {
    const got = await token(login, { grant_type: 'refresh_token', refresh_token: 'rt' }, pinned, 1000);
    assert.equal(got.accessToken, 'at_pinned');
    assert.equal(checks, 1);
    assert.deepEqual(t.hosts, [`as.rebind.invalid:${t.port}`]);
    const res = await pinnedFetch('127.0.0.1')(`http://other.rebind.invalid:${t.port}/x`, { method: 'GET' });
    assert.equal(res.status, 200);
    assert.equal(t.hosts.at(-1), `other.rebind.invalid:${t.port}`);
  } finally {
    t.srv.close();
  }
});

test('X9 expires_in: 0은 이미 만료, 없으면 만료 없음, 잘못된 값은 이미 만료로 본다', async () => {
  let ttl: unknown;
  const t = await tokenServer(() => ({
    access_token: 'at_ttl',
    token_type: 'Bearer',
    ...(ttl === undefined ? {} : { expires_in: ttl }),
  }));
  const login: Login = {
    server: {
      issuer: 'x',
      authorizationEndpoint: 'x',
      tokenEndpoint: `http://127.0.0.1:${t.port}/token`,
      resource: 'https://mcp.example.com/mcp',
    },
    client: { id: 'c', method: 'none' },
  };
  const now = 1_000_000;
  const expiresAt = async (v: unknown) => {
    ttl = v;
    return (await token(login, { grant_type: 'refresh_token', refresh_token: 'rt' }, deps, now)).expiresAt;
  };
  try {
    assert.equal(await expiresAt(0), now, '0은 이미 만료');
    assert.equal(await expiresAt(undefined), null, '없으면 만료 없음');
    assert.equal(await expiresAt(3600), now + 3600_000);
    for (const bad of [-5, '3600', true, {}]) assert.equal(await expiresAt(bad), now, String(bad));
  } finally {
    t.srv.close();
  }
});

test('X5 콜백 주소(code·state가 쿼리에 있음)는 앞단 Caddy 접근 로그에서 뺀다', () => {
  const caddy = readFileSync(new URL('../../deploy/Caddyfile.example', import.meta.url), 'utf8');
  const matcher = /^\s*@(\w+)\s+path\s+\/v1\/oauth\/callback\s*$/m.exec(caddy)?.[1];
  assert.ok(matcher, '콜백 경로 matcher가 있다');
  assert.match(caddy, new RegExp(`^\\s*log_skip\\s+@${matcher}\\s*$`, 'm'));
});
