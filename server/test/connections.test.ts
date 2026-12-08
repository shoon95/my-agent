import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { MAX_CONNECTIONS } from '../src/modules/connections/store.ts';
import { FakeRunner } from './fake-runner.ts';

const SIGNUP = 'signup-code-123456';
/** 테스트마다 새로 만드는 가짜 토큰. 응답·로그에 나오면 안 된다. */
const TOKEN = `tok_${randomBytes(18).toString('hex')}`;
const URL_OK = 'https://mcp.example.com/mcp';
const lookup = async (host: string) => (host === 'private.example.com' ? ['192.168.0.7'] : ['93.184.216.34']);
const config = { ...loadConfig({ SIGNUP_CODE: SIGNUP }), dataDir: ':memory:' };
// 도구 목록 받기는 mcp.test.ts가 본다. 여기서는 바깥에 나가지 않고 바로 실패한다.
const opts = { lookup, mcpFetch: () => Promise.reject(new Error('offline')) };
const withKey = createApp(
  { ...config, secretsKey: randomBytes(32) },
  openDb(':memory:'),
  new FakeRunner(),
  opts,
);
const noKey = createApp(config, openDb(':memory:'), new FakeRunner(), opts);

/** 테스트 동안 콘솔에 찍힌 모든 줄(토큰이 없는지 본다) */
const logged: string[] = [];
const original = { log: console.log, error: console.error, warn: console.warn };
const bases: string[] = [];
let me = '';
let other = '';
let lonely = '';

type Conn = { id: number; name: string; url: string; enabled: boolean; auth: unknown; tools: unknown };
type BotView = { id: string; connectionIds: number[] };
type Res = Partial<{
  token: string;
  connection: Conn;
  connections: Conn[];
  connectionIds: number[];
  bots: BotView[];
  bot: BotView;
  error: { code: string; message: string };
}>;

/** 모든 응답 원문에 토큰이 없는지 함께 검사한다. */
async function call(method: string, path: string, body?: unknown, token = me, base = bases[0]) {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  assert.ok(!raw.includes(TOKEN), `응답에 토큰이 있다: ${path}`);
  return { status: r.status, body: JSON.parse(raw) as Res, code: (JSON.parse(raw) as Res).error?.code };
}
const post = (body: unknown, token = me, base = bases[0]) =>
  call('POST', '/v1/connections', body, token, base);
const del = (id: number, token = me) => call('DELETE', `/v1/connections/${id}`, undefined, token);
const botConns = async (botId: string) =>
  (await call('GET', '/v1/bots')).body.bots?.find((b) => b.id === botId)?.connectionIds;

before(async () => {
  for (const level of ['log', 'error', 'warn'] as const)
    console[level] = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  for (const app of [withKey, noKey]) {
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    bases.push(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
  }
  const signup = async (base: string, email: string) =>
    (await call('POST', '/v1/auth/signup', { email, password: 'password-1', signupCode: SIGNUP }, '', base))
      .body.token as string;
  me = await signup(bases[0] as string, 'me@example.invalid');
  other = await signup(bases[0] as string, 'other@example.invalid');
  lonely = await signup(bases[1] as string, 'me@example.invalid');
});

after(() => {
  Object.assign(console, original);
  assert.ok(!logged.join('\n').includes(TOKEN), '로그에 토큰이 있다');
  for (const app of [withKey, noKey]) app.server.close();
});

test('연결: 만들고 목록·고치기·지우기. 응답에는 토큰 대신 설정 여부와 끝 4자만 있다', async () => {
  const made = await post({ name: ' GitHub ', url: URL_OK, auth: { token: TOKEN } });
  const c = made.body.connection as Conn;
  assert.deepEqual([made.status, c.name, c.url, c.enabled, c.tools], [200, 'GitHub', URL_OK, true, null]);
  assert.deepEqual(c.auth, { header: 'Authorization', set: true, hint: TOKEN.slice(-4) });
  // 비밀은 연결 id로 이름 붙여 보관함에 있다.
  const secret = withKey.db.prepare('SELECT name FROM secrets').get() as { name: string };
  assert.equal(secret.name, `connection:${c.id}`);
  const listed = (await call('GET', '/v1/connections')).body.connections?.map((x) => x.id);
  assert.deepEqual(listed, [c.id]);

  const token2 = `${TOKEN}-2`;
  const patch = { name: '깃허브', enabled: false, auth: { header: 'X-API-Key', token: token2 } };
  const patched = (await call('PATCH', `/v1/connections/${c.id}`, patch)).body.connection;
  assert.deepEqual(
    [patched?.name, patched?.enabled, patched?.auth],
    ['깃허브', false, { header: 'X-API-Key', set: true, hint: token2.slice(-4) }],
  );
  // 주소는 바꿀 수 없고 모르는 항목은 거절한다.
  assert.equal(
    (await call('PATCH', `/v1/connections/${c.id}`, { url: 'https://x.com' })).code,
    'bad_connection',
  );

  assert.equal((await del(c.id)).status, 200);
  assert.equal((await del(c.id)).status, 404);
  assert.equal((withKey.db.prepare('SELECT COUNT(*) AS n FROM secrets').get() as { n: number }).n, 0);
});

test('연결: 잘못된 입력·내부 주소는 400, 남의 연결은 404', async () => {
  const bad: [unknown, string][] = [
    [{ name: 'x', url: 'http://mcp.example.com/' }, 'bad_url'],
    [{ name: 'x', url: 'https://u:p@mcp.example.com/' }, 'bad_url'],
    [{ name: 'x', url: 'https://localhost:8787/' }, 'private_address'],
    [{ name: 'x', url: 'https://private.example.com/' }, 'private_address'],
    [{ name: '', url: URL_OK }, 'bad_connection'],
    [{ name: 'x', url: URL_OK, auth: { token: `${TOKEN}\r\nX-Evil: 1` } }, 'bad_connection'],
    // 메모 앱에서 복사하며 섞인 둥근 따옴표·한글은 헤더에 넣을 수 없어 저장 때 거른다.
    [{ name: 'x', url: URL_OK, auth: { token: `\u201c${TOKEN}\u201d` } }, 'bad_connection'],
    [{ name: 'x', url: URL_OK, auth: { token: `${TOKEN}토큰` } }, 'bad_connection'],
    [{ name: 'x', url: URL_OK, auth: { header: 'Host', token: TOKEN } }, 'bad_connection'],
    [{ name: 'x', url: URL_OK, extra: 1 }, 'bad_connection'],
  ];
  for (const [body, want] of bad) {
    const r = await post(body);
    assert.deepEqual([r.status, r.code], [400, want], JSON.stringify(body));
  }
  const id = (await post({ name: 'mine', url: URL_OK, auth: { token: TOKEN } })).body.connection
    ?.id as number;
  assert.deepEqual((await call('GET', '/v1/connections', undefined, other)).body.connections, []);
  assert.equal((await call('PATCH', `/v1/connections/${id}`, { name: 'z' }, other)).status, 404);
  assert.equal((await del(id, other)).status, 404);
  await del(id);
});

test('연결: 회원당 상한을 넘으면 409 too_many_connections', async () => {
  const ids: number[] = [];
  for (let i = 0; i < MAX_CONNECTIONS; i++)
    ids.push((await post({ name: `c${i}`, url: URL_OK }, other)).body.connection?.id as number);
  const over = await post({ name: 'x', url: URL_OK }, other);
  assert.deepEqual([over.status, over.code], [409, 'too_many_connections']);
  for (const id of ids) await del(id, other);
});

test('봇 연결: 이 회원의 연결만 고르고, 봇 응답에 보이며, 연결을 지우면 함께 빠진다', async () => {
  const mk = async (token = me) =>
    (await post({ name: 'n', url: URL_OK }, token)).body.connection?.id as number;
  const [a, b, theirs] = [await mk(), await mk(), await mk(other)];
  const put = (connectionIds: unknown, bot = 'researcher', token = me) =>
    call('PUT', `/v1/bots/${bot}/connections`, { connectionIds }, token);

  assert.deepEqual((await put([b, a, b])).body.connectionIds, [a, b]);
  assert.deepEqual(await botConns('researcher'), [a, b]);
  assert.deepEqual(await botConns('assistant'), []);
  // 남의 연결 id는 404이고 기존 목록은 그대로다.
  assert.equal((await put([a, theirs])).status, 404);
  assert.equal((await put([a], 'researcher', other)).status, 404);
  assert.deepEqual((await put([theirs], 'researcher', other)).body.connectionIds, [theirs]);
  assert.deepEqual(await botConns('researcher'), [a, b]);
  assert.equal((await put([a], 'nobody')).status, 404);
  assert.equal((await put('x')).code, 'bad_connection');
  assert.equal((await put([0])).code, 'bad_connection');

  await del(a);
  assert.deepEqual(await botConns('researcher'), [b]);
  assert.deepEqual((await call('PATCH', '/v1/bots/researcher', { title: '조사' })).body.bot?.connectionIds, [
    b,
  ]);
  await del(b);
  await del(theirs, other);
});

test('SECRETS_KEY가 없으면 토큰 저장만 503이고, 토큰 없는 연결과 다른 기능은 그대로다', async () => {
  const base = bases[1];
  const withToken = await post({ name: 'x', url: URL_OK, auth: { token: TOKEN } }, lonely, base);
  assert.deepEqual([withToken.status, withToken.code], [503, 'secrets_unavailable']);
  assert.match(withToken.body.error?.message ?? '', /SECRETS_KEY/);
  const plain = await post({ name: 'x', url: URL_OK }, lonely, base);
  assert.equal(plain.status, 200);
  const swap = { name: 'y', auth: { token: TOKEN } };
  assert.equal(
    (await call('PATCH', `/v1/connections/${plain.body.connection?.id}`, swap, lonely, base)).status,
    503,
  );
  // 실패한 고치기는 이름도 바꾸지 않는다.
  assert.equal(
    (await call('GET', '/v1/connections', undefined, lonely, base)).body.connections?.[0]?.name,
    'x',
  );
  assert.equal((await call('GET', '/v1/bots', undefined, lonely, base)).status, 200);
  assert.equal((await call('GET', '/v1/settings', undefined, lonely, base)).status, 200);
});
