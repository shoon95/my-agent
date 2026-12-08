import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { discover, pkce } from '../src/adapters/mcp/oauth.ts';
import { createApp } from '../src/compose.ts';
import type { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { checkUrl } from '../src/modules/connections/address.ts';
import { LOGIN_TTL_MS, PendingLogins } from '../src/modules/connections/oauth.ts';
import { FakeRunner } from './fake-runner.ts';

// --- 흉내 인가 서버 + 보호된 MCP 서버(도구 1개). 내준 비밀 값은 모두 issued에 모아 응답·로그·DB에 없는지 본다.
const fake = {
  header: true,
  pkce: true,
  privateAs: false,
  ttl: 3600,
  refresh: 'ok' as 'ok' | 'invalid_grant',
  refreshCalls: 0,
  /** 늦게 답하기(ms): 갱신·코드 교환·폐기 */
  slow: { refresh: 0, code: 0, revoke: 0 },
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
    });
  if (url.pathname === '/as/register')
    return json(res, 201, {
      client_id: 'client-1',
      client_secret: SECRET,
      token_endpoint_auth_method: 'client_secret_basic',
    });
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
const deps = { check: (raw: unknown) => checkUrl(raw, policy) };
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
  const strict = { check: (raw: unknown) => checkUrl(raw, { allowPrivateHosts: ['127.0.0.1'] }) };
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
