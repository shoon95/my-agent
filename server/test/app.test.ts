import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import { FakeRunner } from './fake-runner.ts';

const SIGNUP = 'signup-code-123456';
let TOKEN = '';
let base = '';
const app = createApp(
  {
    signupCode: SIGNUP,
    port: 0,
    host: '127.0.0.1',
    dataDir: ':memory:',
    mainModel: 'sonnet',
    lightModel: 'haiku',
    userName: '사용자',
    timezone: 'UTC',
    corsOrigins: ['http://localhost:8081'],
    trustedProxies: [],
  },
  openDb(':memory:'),
  new FakeRunner(),
);
let auth: Record<string, string> = {};

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({
      email: 'me@example.invalid',
      password: 'password-1',
      name: '상훈',
      signupCode: SIGNUP,
    }),
  });
  TOKEN = ((await r.json()) as { token: string }).token;
  auth = { authorization: `Bearer ${TOKEN}` };
});

after(() => {
  app.server.close();
});

test('/health는 토큰 없이 열린다', async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});

test('보호된 경로는 토큰이 없거나 틀리면 401', async () => {
  assert.equal((await fetch(`${base}/v1/status`)).status, 401);
  const wrong = await fetch(`${base}/v1/status`, { headers: { authorization: 'Bearer nope' } });
  assert.equal(wrong.status, 401);
  assert.equal(((await wrong.json()) as { error: { code: string } }).error.code, 'unauthorized');
});

test('맞는 토큰이면 상태를 돌려준다', async () => {
  const r = await fetch(`${base}/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 200);
  const body = (await r.json()) as { ok: boolean; schemaVersion: number };
  assert.equal(body.ok, true);
  assert.equal(body.schemaVersion, 5);
});

test('없는 경로는 404', async () => {
  const r = await fetch(`${base}/nope`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 404);
});

test('/v1/chat은 SSE로 user → text → done을 보내고, 기록과 사용량에 남는다', async () => {
  const r = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '안녕?' }),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/);
  const raw = await r.text();
  const events = [...raw.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
  assert.deepEqual(events, ['user', 'text', 'text', 'done']);
  assert.match(raw, /"text":"답:안녕\?"/);

  const msgs = (await (await fetch(`${base}/v1/messages`, { headers: auth })).json()) as {
    messages: { role: string; text: string }[];
  };
  assert.deepEqual(
    msgs.messages.map((m) => m.role),
    ['user', 'assistant'],
  );
  const usage = (await (await fetch(`${base}/v1/usage`, { headers: auth })).json()) as {
    today: { requests: number };
  };
  // 대화 1번 + (끝났다면) 기억 추출 1번
  assert.ok(usage.today.requests >= 1);
});

test('/v1/chat은 빈 메시지와 JSON이 아닌 본문을 400으로 거절한다', async () => {
  const empty = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ text: '  ' }),
  });
  assert.equal(empty.status, 400);
  const bad = await fetch(`${base}/v1/chat`, { method: 'POST', headers: auth, body: '{' });
  assert.equal(bad.status, 400);
});

test('읽을 수 없는 경로는 400이고 서버는 계속 응답한다', async () => {
  const net = await import('node:net');
  const port = (app.server.address() as AddressInfo).port;
  const status = await new Promise<string>((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () =>
      sock.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'),
    );
    let data = '';
    sock.on('data', (d) => {
      data += d;
    });
    sock.on('end', () => resolve(data.split('\r\n')[0]));
    sock.on('error', reject);
  });
  assert.match(status, / 400 /);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test('/v1/memory로 기억을 보고 지운다', async () => {
  const me = app.accounts.user(1);
  assert.ok(me);
  app.scope(me).memory.apply([{ op: 'add', content: '테스트 사실', category: 'other' }], new Set());
  const list = (await (await fetch(`${base}/v1/memory`, { headers: auth })).json()) as {
    memories: { id: number; content: string }[];
  };
  const target = list.memories.find((m) => m.content === '테스트 사실');
  assert.ok(target);
  const del = await fetch(`${base}/v1/memory/${target.id}`, { method: 'DELETE', headers: auth });
  assert.equal(del.status, 200);
  const again = await fetch(`${base}/v1/memory/${target.id}`, { method: 'DELETE', headers: auth });
  assert.equal(again.status, 404);
});

test('봇을 만들면 온보딩 메시지가 남고, 봇 대화·목록·할 일 API가 동작한다', async () => {
  const created = await fetch(`${base}/v1/bots`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ name: 'Mailer', title: '메일', description: '메일을 정리한다' }),
  });
  assert.equal(created.status, 200);
  const intro = (await (await fetch(`${base}/v1/bots/mailer/messages`, { headers: auth })).json()) as {
    messages: { role: string; text: string }[];
  };
  assert.match(intro.messages[0].text, /메일을 정리한다/);

  const r = await fetch(`${base}/v1/bots/mailer/chat`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ text: '오늘 메일 정리해 줘' }),
  });
  assert.match(await r.text(), /event: done/);

  const list = (await (await fetch(`${base}/v1/bots`, { headers: auth })).json()) as {
    bots: { id: string }[];
  };
  assert.ok(list.bots.some((b) => b.id === 'mailer'));
  const patched = await fetch(`${base}/v1/bots/mailer`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ title: '메일 담당' }),
  });
  assert.equal(((await patched.json()) as { bot: { title: string } }).bot.title, '메일 담당');
  assert.equal(
    (await fetch(`${base}/v1/bots/nope/chat`, { method: 'POST', headers: auth, body: '{}' })).status,
    404,
  );
  assert.equal((await fetch(`${base}/v1/tasks?status=running`, { headers: auth })).status, 200);
});

test('허용한 출처만 CORS 헤더를 받고, 사전 요청(OPTIONS)에 204로 답한다', async () => {
  const ok = await fetch(`${base}/health`, { headers: { origin: 'http://localhost:8081' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:8081');
  const other = await fetch(`${base}/health`, { headers: { origin: 'http://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  const pre = await fetch(`${base}/v1/chat`, {
    method: 'OPTIONS',
    headers: { origin: 'http://localhost:8081' },
  });
  assert.equal(pre.status, 204);
});

test('/v1/chat 본문이 null이면 500이 아니라 400', async () => {
  const r = await fetch(`${base}/v1/chat`, { method: 'POST', headers: auth, body: 'null' });
  assert.equal(r.status, 400);
});

test('/v1/messages는 limit·before로 나눠 받는다', async () => {
  const all = (await (await fetch(`${base}/v1/messages?limit=200`, { headers: auth })).json()) as {
    messages: { id: number }[];
  };
  assert.ok(all.messages.length >= 2);
  const last = all.messages.at(-1)?.id ?? 0;
  const page = (await (
    await fetch(`${base}/v1/messages?limit=1&before=${last}`, { headers: auth })
  ).json()) as {
    messages: { id: number }[];
  };
  assert.equal(page.messages.length, 1);
  assert.ok(page.messages[0].id < last);
});

test('HTTP로 로그인·내 기기 목록·한 기기 로그아웃이 되고, 다른 회원의 데이터는 보이지 않는다', async () => {
  const signup = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({
      email: 'other@example.invalid',
      password: 'password-2',
      name: '다른',
      signupCode: SIGNUP,
    }),
  });
  const other = ((await signup.json()) as { token: string }).token;
  const login = await fetch(`${base}/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'other@example.invalid', password: 'password-2', device: '태블릿' }),
  });
  assert.equal(login.status, 200);
  const tablet = ((await login.json()) as { token: string }).token;
  const meRes = (await (
    await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${tablet}` } })
  ).json()) as {
    user: { name: string };
    sessions: unknown[];
  };
  assert.equal(meRes.user.name, '다른');
  assert.equal(meRes.sessions.length, 2);
  // 처음 회원(auth)의 대화는 다른 회원 토큰으로 보이지 않는다
  const mine = (await (await fetch(`${base}/v1/messages`, { headers: auth })).json()) as {
    messages: unknown[];
  };
  const theirs = (await (
    await fetch(`${base}/v1/messages`, { headers: { authorization: `Bearer ${other}` } })
  ).json()) as {
    messages: unknown[];
  };
  assert.ok(mine.messages.length > 0);
  assert.equal(theirs.messages.length, 0);
  // 한 기기만 로그아웃
  assert.equal(
    (
      await fetch(`${base}/v1/auth/logout`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tablet}` },
      })
    ).status,
    200,
  );
  assert.equal(
    (await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${tablet}` } })).status,
    401,
  );
  assert.equal((await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${other}` } })).status, 200);
  assert.equal((await fetch(`${base}/v1/auth/login`, { method: 'POST', body: 'null' })).status, 400);
});
