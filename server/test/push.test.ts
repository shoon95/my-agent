import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Accounts, sessionHash } from '../src/accounts.ts';
import type { Approval } from '../src/approvals.ts';
import type { ChatEvent } from '../src/chat.ts';
import { openDb } from '../src/db.ts';
import {
  EXPO_PUSH_URL,
  type FetchLike,
  isExpoPushToken,
  PushSender,
  PushTokens,
  preview,
  pushFor,
} from '../src/push.ts';
import type { Message } from '../src/store.ts';

const CODE = 'signup-code-123456';
const T1 = 'ExponentPushToken[aaa]';
const T2 = 'ExpoPushToken[bbb]';

async function setup() {
  const db = openDb(':memory:');
  const accounts = new Accounts(db, CODE);
  const me = { email: 'me@example.invalid', password: 'password-1', signupCode: CODE };
  const a = await accounts.signup(me);
  const b = await accounts.login(me);
  return { db, accounts, tokens: new PushTokens(db), userId: a.user.id, a: a.token, b: b.token };
}

const hash = (token: string) => sessionHash(`Bearer ${token}`) as string;

/** 받은 요청을 기록하고, tickets로 답하는 가짜 fetch */
function fakeFetch(tickets: (to: string) => unknown = () => ({ status: 'ok', id: 'x' })) {
  const calls: { url: string; init: RequestInit; body: { to: string; title: string }[] }[] = [];
  const fn: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init.body)) as { to: string; title: string }[];
    calls.push({ url, init, body });
    return new Response(JSON.stringify({ data: body.map((m) => tickets(m.to)) }));
  };
  return { fn, calls };
}

test('Expo 푸시 토큰 모양만 받는다', () => {
  assert.equal(isExpoPushToken(T1), true);
  assert.equal(isExpoPushToken(T2), true);
  for (const bad of ['', 'abc', 'ExponentPushToken[]', 'ExponentPushToken[a b]', 42, null]) {
    assert.equal(isExpoPushToken(bad), false);
  }
  assert.equal(isExpoPushToken(`ExpoPushToken[${'a'.repeat(200)}]`), false);
});

test('세션마다 토큰 하나: 다시 등록하면 바뀌고, 다른 세션의 토큰을 등록하면 옮겨 온다', async () => {
  const { tokens, userId, a, b } = await setup();
  tokens.register(userId, hash(a), T1);
  tokens.register(userId, hash(a), T2);
  assert.deepEqual(tokens.forUser(userId), [T2]);
  tokens.register(userId, hash(b), T2);
  assert.deepEqual(tokens.forUser(userId), [T2]);
  tokens.register(userId, hash(a), T1);
  assert.deepEqual(tokens.forUser(userId).sort(), [T2, T1].sort());
  tokens.unregister(hash(b));
  assert.deepEqual(tokens.forUser(userId), [T1]);
  tokens.remove(T1);
  assert.deepEqual(tokens.forUser(userId), []);
});

test('로그아웃하면 그 세션의 토큰만 지워진다', async () => {
  const { db, accounts, tokens, userId, a, b } = await setup();
  tokens.register(userId, hash(a), T1);
  tokens.register(userId, hash(b), T2);
  accounts.logout(`Bearer ${a}`);
  assert.deepEqual(tokens.forUser(userId), [T2]);
  // 본문을 읽는 사이 로그아웃해 세션이 없으면 500이 아니라 401
  assert.throws(() => tokens.register(userId, hash(a), T1), { status: 401 });
  // 세션마다 하나는 DB에서도 지킨다
  assert.throws(() =>
    db
      .prepare('INSERT INTO push_tokens(token, session_hash, user_id, created_at) VALUES (?, ?, ?, 0)')
      .run(T1, hash(b), userId),
  );
});

const ctx = { botName: '비서', connected: false, botId: 'assistant', runId: 7 };
const approval = (status: Approval['status']): ChatEvent => ({
  type: 'approval',
  approval: {
    id: 3,
    runId: 7,
    botId: 'mailer',
    tool: 'Write',
    input: { file_path: 'secret-plan.txt', content: '비밀 내용' },
    reason: '',
    status,
    createdAt: 0,
    expiresAt: 0,
    decidedAt: null,
  },
});
const done = (text: string): ChatEvent => ({ type: 'done', message: { text } as Message });

test('승인 요청은 연결 여부와 상관없이 알리고, 도구 입력은 넣지 않는다', () => {
  for (const connected of [true, false]) {
    const msg = pushFor(approval('pending'), { ...ctx, connected });
    assert.deepEqual(msg, {
      title: '비서 승인 요청',
      body: 'Write 실행을 승인해 주세요',
      data: { type: 'approval', approvalId: 3, botId: 'mailer' },
    });
    assert.ok(!JSON.stringify(msg).includes('secret-plan') && !JSON.stringify(msg).includes('비밀'));
  }
  assert.equal(pushFor(approval('approved'), ctx), null);
});

test('답과 실패는 이벤트 채널이 끊겼을 때만 알린다', () => {
  assert.deepEqual(pushFor(done('안녕하세요'), ctx), {
    title: '비서',
    body: '안녕하세요',
    data: { type: 'reply', botId: 'assistant', runId: 7 },
  });
  assert.equal(pushFor(done('안녕'), { ...ctx, connected: true }), null);
  const failed = { type: 'run', run: { id: 7, status: 'failed', error: '내부 오류 원문' } } as ChatEvent;
  assert.deepEqual(pushFor(failed, ctx), {
    title: '비서',
    body: '답을 만들지 못했어요.',
    data: { type: 'error', botId: 'assistant', runId: 7 },
  });
  assert.equal(pushFor(failed, { ...ctx, connected: true }), null);
  // 실행 중 error 이벤트만으로는 알리지 않는다(뒤에 답이 나올 수 있다). 실행이 끝나지 않은 run 이벤트도 알리지 않는다.
  assert.equal(pushFor({ type: 'error', message: 'x' }, ctx), null);
  for (const status of ['queued', 'running', 'done'])
    assert.equal(pushFor({ type: 'run', run: { id: 7, status } } as ChatEvent, ctx), null);
  assert.equal(pushFor({ type: 'text', text: '안녕' }, ctx), null);
  assert.equal(pushFor({ type: 'tool', name: 'Write' }, ctx), null);
});

test('답 미리보기는 한 줄로 앞 80자만, 잘랐으면 …', () => {
  assert.equal(preview('  첫 줄\n\n둘째 줄  '), '첫 줄 둘째 줄');
  const long = preview('가'.repeat(100));
  assert.equal(long, `${'가'.repeat(80)}…`);
  assert.equal(preview('가'.repeat(80)), '가'.repeat(80));
  assert.equal(pushFor(done('  '), ctx)?.body, '답이 왔어요.');
});

test('100개씩 나눠 보내고, 접근 토큰이 있으면 Authorization을 붙인다', async () => {
  const { db } = await setup();
  const { fn, calls } = fakeFetch();
  const sender = new PushSender(new PushTokens(db), { fetch: fn, accessToken: 'expo-test-token' });
  const many = Array.from({ length: 150 }, (_, i) => `ExpoPushToken[t${i}]`);
  await sender.send(many, { title: '제목', body: '본문', data: {} });
  assert.deepEqual(
    calls.map((c) => c.body.length),
    [100, 50],
  );
  assert.equal(calls[0].url, EXPO_PUSH_URL);
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer expo-test-token');
  assert.equal(calls[0].body[0].title, '제목');

  const plain = fakeFetch();
  await new PushSender(new PushTokens(db), { fetch: plain.fn }).send([T1], {
    title: 't',
    body: 'b',
    data: {},
  });
  assert.equal((plain.calls[0].init.headers as Record<string, string>).authorization, undefined);
});

test('DeviceNotRegistered 토큰은 지우고 나머지는 남긴다', async () => {
  const { tokens, userId, a, b } = await setup();
  tokens.register(userId, hash(a), T1);
  tokens.register(userId, hash(b), T2);
  const { fn } = fakeFetch((to) =>
    to === T1 ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' },
  );
  await new PushSender(tokens, { fetch: fn }).notify(userId, { title: 't', body: 'b', data: {} });
  assert.deepEqual(tokens.forUser(userId), [T2]);
});

test('네트워크·HTTP 오류는 던지지 않고 토큰도 지우지 않는다', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { tokens, userId, a } = await setup();
  tokens.register(userId, hash(a), T1);
  const msg = { title: 't', body: 'b', data: {} };
  const down: FetchLike = async () => {
    throw new TypeError('fetch failed');
  };
  await new PushSender(tokens, { fetch: down }).notify(userId, msg);
  const http500: FetchLike = async () => new Response('oops', { status: 500 });
  await new PushSender(tokens, { fetch: http500 }).notify(userId, msg);
  assert.deepEqual(tokens.forUser(userId), [T1]);
  const { fn, calls } = fakeFetch();
  await new PushSender(tokens, { fetch: fn }).notify(999, msg);
  assert.equal(calls.length, 0);
});
