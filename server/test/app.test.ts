import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { openDb } from '../src/infra/db.ts';
import { FakeRunner } from './fake-runner.ts';

const SIGNUP = 'signup-code-123456';
const runner = new FakeRunner();
/** 보낸 푸시(네트워크로 나가지 않는다) */
const pushes: { to: string; title: string; body: string; data: Record<string, unknown> }[] = [];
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
    maxConcurrentRuns: 3,
    routineDailyRunLimit: 100,
  },
  openDb(':memory:'),
  runner,
  {
    pingMs: 50,
    pushFetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as typeof pushes;
      pushes.push(...body);
      return new Response(JSON.stringify({ data: body.map(() => ({ status: 'ok' })) }));
    },
  },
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
  // 열려 있는 이벤트 채널 연결까지 닫아야 ping 타이머가 멈춘다.
  app.server.closeAllConnections();
});

/** SSE 응답을 조건이 맞을 때까지(또는 끝날 때까지) 읽고 연결을 닫는다. */
async function readSse(r: Response, until: (raw: string) => boolean): Promise<string> {
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let raw = '';
  while (!until(raw)) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return raw;
}

type SseEvent = { id?: string; event: string; data: Record<string, unknown> };

function parseSse(raw: string): SseEvent[] {
  return raw.split('\n\n').flatMap((block) => {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    if (!event) return [];
    const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null');
    return [{ id: /^id: (.+)$/m.exec(block)?.[1], event, data }];
  });
}

/** 실행이 done으로 끝났다는 마지막 run 이벤트를 받았는지 */
const runDone = (raw: string) => /event: run\ndata: .*"status":"done"/.test(raw);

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
  assert.equal(body.schemaVersion, 19);
});

test('없는 경로는 404', async () => {
  const r = await fetch(`${base}/nope`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 404);
});

test('/v1/chat은 SSE로 user → run → text → done → run을 보내고, 기록과 사용량에 남는다', async () => {
  const r = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '안녕?' }),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/);
  const raw = await r.text();
  const events = [...raw.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
  assert.deepEqual(events, ['user', 'run', 'run', 'text', 'text', 'done', 'run']);
  assert.match(raw, /"text":"답:안녕\?"/);

  const msgs = (await (await fetch(`${base}/v1/messages`, { headers: auth })).json()) as {
    messages: { role: string; text: string; source: string }[];
  };
  assert.deepEqual(
    msgs.messages.map((m) => [m.role, m.source]),
    [
      ['user', 'chat'],
      ['assistant', 'chat'],
    ],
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
  // 웹 앱이 이벤트 채널에 다시 붙을 때 보내는 Last-Event-ID가 사전 요청에서 막히지 않는다.
  const allowed = (pre.headers.get('access-control-allow-headers') ?? '').split(',').map((h) => h.trim());
  assert.ok(allowed.includes('last-event-id'));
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

test('/v1/events는 대화 이벤트에 id·botId·runId를 붙여 보내고, Last-Event-ID로 다시 붙으면 놓친 것만 보낸다', async () => {
  const live = await fetch(`${base}/v1/events`, { headers: auth });
  assert.match(live.headers.get('content-type') ?? '', /text\/event-stream/);
  const reading = readSse(live, (raw) => runDone(raw) && raw.includes(': ping'));
  const chat = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ text: '이벤트' }),
  });
  await chat.text();
  const raw = await reading;
  assert.match(raw, /^retry: 3000$/m);
  assert.match(raw, /^: ping$/m);
  const got = parseSse(raw);
  assert.deepEqual(
    got.map((e) => e.event),
    ['user', 'run', 'run', 'text', 'text', 'done', 'run'],
  );
  const runId = got[0].data.runId;
  assert.equal(typeof runId, 'number');
  assert.ok(got.every((e) => e.id && e.data.botId === 'assistant' && e.data.runId === runId));
  assert.equal((got[0].data.message as { text: string }).text, '이벤트');
  assert.equal((got[6].data.run as { status: string }).status, 'done');

  const again = await fetch(`${base}/v1/events`, { headers: { ...auth, 'last-event-id': got[2].id ?? '' } });
  const missed = parseSse(await readSse(again, runDone));
  assert.deepEqual(
    missed.map((e) => e.id),
    got.slice(3).map((e) => e.id),
  );

  const stale = await fetch(`${base}/v1/events`, { headers: { ...auth, 'last-event-id': 'zzz-1' } });
  const reset = parseSse(await readSse(stale, (r) => r.includes('event: reset')));
  assert.equal(reset[0].event, 'reset');
  assert.ok(reset[0].id);
});

test('/v1/runs는 기다리거나 도는 실행만 보여 준다', async () => {
  runner.delayMs = 30;
  try {
    const r = await fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '느린 질문' }),
    });
    const active = (await (await fetch(`${base}/v1/runs`, { headers: auth })).json()) as {
      runs: { botId: string; status: string }[];
    };
    assert.equal(active.runs.length, 1);
    assert.equal(active.runs[0].botId, 'assistant');
    assert.ok(['queued', 'running'].includes(active.runs[0].status));
    await r.text();
  } finally {
    runner.delayMs = 0;
  }
  const done = (await (await fetch(`${base}/v1/runs`, { headers: auth })).json()) as { runs: unknown[] };
  assert.deepEqual(done.runs, []);
});

test('/v1/approvals로 승인 요청을 보고 답하면 기다리던 대화가 이어지고, 이벤트 채널에도 approval이 간다', async () => {
  runner.gateCall = { tool: 'Write', input: { file_path: 'a.txt' }, level: 'ask' };
  try {
    const live = await fetch(`${base}/v1/events`, { headers: auth });
    const reading = readSse(live, runDone);
    const chat = await fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '파일 써 줘' }),
    });
    const streaming = chat.text();
    let pending: { id: number; tool: string; status: string }[] = [];
    for (let i = 0; i < 100 && !pending.length; i++) {
      await new Promise((r) => setTimeout(r, 10));
      pending = (
        (await (await fetch(`${base}/v1/approvals?status=pending`, { headers: auth })).json()) as {
          approvals: typeof pending;
        }
      ).approvals;
    }
    assert.equal(pending[0]?.tool, 'Write');
    const decide = (id: number | string, body: unknown) =>
      fetch(`${base}/v1/approvals/${id}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    assert.equal((await decide(pending[0].id, { decision: 'maybe' })).status, 400);
    assert.equal((await decide(99999, { decision: 'approve' })).status, 404);
    const ok = await decide(pending[0].id, { decision: 'approve' });
    assert.equal(((await ok.json()) as { approval: { status: string } }).approval.status, 'approved');
    assert.equal((await decide(pending[0].id, { decision: 'deny' })).status, 409);

    const raw = await streaming;
    assert.match(raw, /event: approval\ndata: .*"status":"pending"/);
    assert.match(raw, /event: done/);
    const got = parseSse(await reading).filter((e) => e.event === 'approval');
    assert.deepEqual(
      got.map((e) => (e.data.approval as { status: string }).status),
      ['pending', 'approved'],
    );
    assert.equal(got[0].data.botId, 'assistant');
    assert.equal((await fetch(`${base}/v1/approvals?status=nope`, { headers: auth })).status, 400);
  } finally {
    runner.gateCall = undefined;
  }
});

test('/v1/push-token은 이 세션의 토큰을 등록·삭제하고, 모양이 틀리면 400', async () => {
  const put = (body: unknown, headers = auth) =>
    fetch(`${base}/v1/push-token`, { method: 'PUT', headers, body: JSON.stringify(body) });
  assert.equal((await put({ token: 'x' }, {})).status, 401);
  const bad = await put({ token: 'not-a-token' });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: { code: string } }).error.code, 'bad_push_token');
  const ok = await put({ token: 'ExpoPushToken[app-test]' });
  assert.deepEqual(await ok.json(), { ok: true });
  const me = (await (await fetch(`${base}/v1/me`, { headers: auth })).json()) as { user: { id: number } };
  const tokens = () =>
    app.db.prepare('SELECT token FROM push_tokens WHERE user_id = ?').all(me.user.id) as { token: string }[];
  assert.deepEqual(
    tokens().map((r) => r.token),
    ['ExpoPushToken[app-test]'],
  );
  assert.equal((await fetch(`${base}/v1/push-token`, { method: 'DELETE', headers: auth })).status, 200);
  assert.deepEqual(tokens(), []);
});

test('승인 요청은 앱이 이벤트 채널에 붙어 있어도 푸시 한 번, 답은 붙어 있으면 푸시하지 않는다', async () => {
  pushes.length = 0;
  const token = 'ExpoPushToken[app-approval]';
  await fetch(`${base}/v1/push-token`, { method: 'PUT', headers: auth, body: JSON.stringify({ token }) });
  runner.gateCall = { tool: 'Write', input: { file_path: 'secret.txt' }, level: 'ask' };
  try {
    const live = await fetch(`${base}/v1/events`, { headers: auth });
    const reading = readSse(live, runDone);
    const chat = fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '써 줘' }),
    });
    for (let i = 0; i < 100 && !pushes.length; i++) await new Promise((r) => setTimeout(r, 10));
    const id = pushes[0]?.data.approvalId;
    await fetch(`${base}/v1/approvals/${id}`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ decision: 'approve' }),
    });
    await (await chat).text();
    await reading;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].to, token);
    assert.equal(pushes[0].data.type, 'approval');
    assert.ok(!JSON.stringify(pushes[0]).includes('secret.txt'));
  } finally {
    runner.gateCall = undefined;
    await fetch(`${base}/v1/push-token`, { method: 'DELETE', headers: auth });
  }
});

test('이벤트 채널이 끊겨 있으면 답이 끝났을 때 푸시 한 번', async () => {
  pushes.length = 0;
  await fetch(`${base}/v1/push-token`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ token: 'ExpoPushToken[app-reply]' }),
  });
  try {
    await (
      await fetch(`${base}/v1/chat`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ text: '안녕' }),
      })
    ).text();
    for (let i = 0; i < 50 && !pushes.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(pushes.length, 1);
    assert.deepEqual(pushes[0].data, { type: 'reply', botId: 'assistant', runId: pushes[0].data.runId });
    assert.equal(pushes[0].body, '답이 왔어요.');
  } finally {
    await fetch(`${base}/v1/push-token`, { method: 'DELETE', headers: auth });
  }
});

test('실행 중 오류가 나도 답이 나오면 답 푸시만, 실행이 실패로 끝나면 실패 푸시 한 번', async () => {
  pushes.length = 0;
  await fetch(`${base}/v1/push-token`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ token: 'ExpoPushToken[app-error]' }),
  });
  const original = runner.next;
  const chat = async (text: string) =>
    (
      await fetch(`${base}/v1/chat`, { method: 'POST', headers: auth, body: JSON.stringify({ text }) })
    ).text();
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
  };
  try {
    runner.next = (opts, n) => [{ type: 'error', message: '잠깐 오류' }, ...original(opts, n)];
    await chat('되살아나기');
    await settle();
    assert.deepEqual(
      pushes.map((p) => p.data.type),
      ['reply'],
    );
    pushes.length = 0;
    runner.next = () => [
      { type: 'error', message: '첫 오류' },
      { type: 'error', message: '둘째 오류' },
    ];
    await chat('실패하기');
    await settle();
    assert.deepEqual(
      pushes.map((p) => [p.data.type, p.body]),
      [['error', '답을 만들지 못했어요.']],
    );
  } finally {
    runner.next = original;
    await fetch(`${base}/v1/push-token`, { method: 'DELETE', headers: auth });
  }
});

test('로그아웃하면 그 세션으로 열린 /v1/events 연결이 닫히고, 다른 세션의 연결은 남는다', async () => {
  const login = await fetch(`${base}/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'me@example.invalid', password: 'password-1' }),
  });
  const second = { authorization: `Bearer ${((await login.json()) as { token: string }).token}` };
  const mine = await fetch(`${base}/v1/events`, { headers: second });
  const kept = await fetch(`${base}/v1/events`, { headers: auth });
  const closed = readSse(mine, () => false); // 서버가 닫아야만 끝난다
  assert.equal((await fetch(`${base}/v1/auth/logout`, { method: 'POST', headers: second })).status, 200);
  assert.match(await closed, /^retry: 3000$/m);

  const reading = readSse(kept, runDone);
  await (
    await fetch(`${base}/v1/chat`, { method: 'POST', headers: auth, body: JSON.stringify({ text: '남음' }) })
  ).text();
  assert.ok(runDone(await reading));
});
