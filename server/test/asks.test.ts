import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { type AnswerDeps, answerAsk } from '../src/modules/asks/service.ts';
import { type Ask, AskStore, answerText, cleanAsk, MAX_PENDING_PER_BOT } from '../src/modules/asks/store.ts';
import { ASK_TOOLS, askToolKit, askTools } from '../src/modules/asks/tools.ts';
import { ASK_RULE } from '../src/modules/bots/permissions.ts';
import { FakeRunner } from './fake-runner.ts';

const HOUR = 3_600_000;
const T = 1_000_000;
const OPTIONS = [
  { label: '네' },
  { label: '아니요' },
  { label: '앞으로 늘', remember: '병원 일정은 1시간 전에 늘 알려 주길 원한다' },
];

function setup(ttlMs?: number) {
  const db = openDb(':memory:');
  return { db, asks: new AskStore(db, 1, { ttlMs }) };
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as AppError).code;
  }
  return 'no error';
};

test('검사: 질문과 버튼 2~3개를 다듬고, 잘못된 카드는 거절한다', () => {
  assert.deepEqual(cleanAsk(' 알려 드릴까요? ', [{ label: ' 네 ' }, { label: '아니요', remember: ' ' }]), {
    question: '알려 드릴까요?',
    options: [{ label: '네' }, { label: '아니요' }],
  });
  for (const [q, o] of [
    ['', OPTIONS],
    ['q'.repeat(301), OPTIONS],
    ['질문', [{ label: '네' }]],
    ['질문', [...OPTIONS, { label: '넷' }]],
    ['질문', [{ label: '네' }, { label: '네' }]],
    ['질문', [{ label: '' }, { label: '아니요' }]],
    ['질문', [{ label: '네' }, { label: '아니요', remember: 3 }]],
    ['질문', 'x'],
  ] as const)
    assert.equal(
      code(() => cleanAsk(q, o)),
      'bad_ask',
      JSON.stringify([q, o]),
    );
});

test('카드: 만들고 목록·하나 보기, 다른 사람의 카드는 없는 것으로 본다', () => {
  const { db, asks } = setup();
  const a = asks.create('assistant', '내일 3시 치과네요. 1시간 전에 알려 드릴까요?', OPTIONS, T);
  assert.deepEqual(
    [a.botId, a.status, a.answer, a.options.length, a.expiresAt - a.createdAt],
    ['assistant', 'pending', null, 3, 24 * HOUR],
  );
  assert.deepEqual(
    asks.list({ status: 'pending' }, T).map((x) => x.id),
    [a.id],
  );
  assert.deepEqual(asks.list({ botId: 'researcher' }, T), []);
  assert.equal(new AskStore(db, 2).get(a.id, T), undefined);
  assert.equal(new AskStore(db, 2).answer(a.id, 0, T), undefined);
});

test('답하기: 한 번만 답할 수 있고, 없는 버튼 번호는 거절한다', () => {
  const { asks } = setup();
  const a = asks.create('assistant', '질문', OPTIONS, T);
  assert.equal(
    code(() => asks.answer(a.id, 3, T)),
    'bad_choice',
  );
  assert.equal(
    code(() => asks.answer(a.id, 1.5, T)),
    'bad_choice',
  );
  const done = asks.answer(a.id, 2, T + 1);
  assert.deepEqual([done?.status, done?.answer, done?.answeredAt], ['answered', 2, T + 1]);
  assert.equal(
    code(() => asks.answer(a.id, 0, T + 2)),
    'already_answered',
  );
});

test('만료: 시간이 지난 카드는 expired가 되고 답할 수 없다', () => {
  const { asks } = setup(HOUR);
  const a = asks.create('assistant', '질문', OPTIONS, T);
  assert.equal(asks.get(a.id, T + HOUR - 1)?.status, 'pending');
  assert.equal(
    code(() => asks.answer(a.id, 0, T + HOUR)),
    'expired',
  );
  assert.equal(asks.get(a.id, T + HOUR)?.status, 'expired');
});

test('상한: 한 봇이 답을 기다리게 둘 수 있는 카드 수를 넘으면 거절한다(다른 봇·답한 카드는 세지 않는다)', () => {
  const { asks } = setup();
  const ids = Array.from(
    { length: MAX_PENDING_PER_BOT },
    () => asks.create('assistant', '질문', OPTIONS, T).id,
  );
  assert.equal(
    code(() => asks.create('assistant', '질문', OPTIONS, T)),
    'too_many_asks',
  );
  asks.create('researcher', '질문', OPTIONS, T);
  asks.answer(ids[0], 0, T);
  asks.create('assistant', '질문', OPTIONS, T);
});

function deps(asks: AskStore, admit = () => {}) {
  const log = { sent: [] as [string, string][], remembered: [] as string[], published: [] as Ask[] };
  const d: AnswerDeps = {
    asks,
    chat: {
      admit,
      send: async (text, _l, botId) => {
        log.sent.push([botId, text]);
      },
    },
    remember: (c) => {
      log.remembered.push(c);
      return () => void log.remembered.splice(log.remembered.indexOf(c), 1);
    },
    publish: (a) => log.published.push(a),
  };
  return { d, log };
}

test('답 처리: 고른 답을 그 봇에게 사용자 메시지로 넘기고, remember가 있는 버튼만 기억에 남긴다', () => {
  const { asks } = setup();
  const a = asks.create('researcher', '1시간 전에 알려 드릴까요?', OPTIONS, T);
  const b = asks.create('researcher', '맡길까요?', OPTIONS, T);
  const { d, log } = deps(asks);
  const answered = answerAsk(d, a.id, 2, T);
  answerAsk(d, b.id, 0, T);
  assert.equal(answered?.status, 'answered');
  assert.deepEqual(
    log.remembered,
    ['병원 일정은 1시간 전에 늘 알려 주길 원한다'],
    '네를 고른 카드는 기억하지 않는다',
  );
  assert.deepEqual(log.sent[0], [
    'researcher',
    '[묻기 카드에 답함]\n질문: 1시간 전에 알려 드릴까요?\n고른 답: 앞으로 늘\n(이 답은 기억으로 남겼어요: 병원 일정은 1시간 전에 늘 알려 주길 원한다)',
  ]);
  assert.equal(log.sent[1][1], answerText(asks.get(b.id, T) as Ask));
  assert.deepEqual(
    log.published.map((x) => x.id),
    [a.id, b.id],
  );
  assert.equal(answerAsk(d, 999, 0, T), undefined);
  assert.equal(
    code(() => answerAsk(d, a.id, '0', T)),
    'bad_choice',
  );
});

test('답 처리: 한도로 새 실행을 못 하면 카드를 그대로 두고 거절한다', () => {
  const { asks } = setup();
  const a = asks.create('assistant', '질문', OPTIONS, T);
  const { d, log } = deps(asks, () => {
    throw new AppError('too_many', 'daily_limit', '오늘 한도를 다 썼어요.');
  });
  assert.equal(
    code(() => answerAsk(d, a.id, 0, T)),
    'daily_limit',
  );
  assert.equal(asks.get(a.id, T)?.status, 'pending');
  assert.deepEqual([log.sent, log.remembered], [[], []]);
});

test('답 처리: 카드·버튼 오류는 한도보다 먼저 알린다(이미 답한 카드는 한도여도 409)', () => {
  const { asks } = setup();
  const a = asks.create('assistant', '질문', OPTIONS, T);
  asks.answer(a.id, 0, T);
  const { d } = deps(asks, () => {
    throw new AppError('too_many', 'daily_limit', '오늘 한도를 다 썼어요.');
  });
  assert.equal(
    code(() => answerAsk(d, a.id, 0, T)),
    'already_answered',
  );
  const b = asks.create('assistant', '질문', OPTIONS, T);
  assert.equal(
    code(() => answerAsk(d, b.id, 9, T)),
    'bad_choice',
  );
});

test('답 처리: 봇에게 넘기지 못하면 답을 되돌려 다시 누를 수 있다(기억은 같은 내용이 두 번 들어가지 않는다)', () => {
  const { asks } = setup();
  const a = asks.create('gone', '질문', OPTIONS, T);
  const { d, log } = deps(asks);
  d.chat.send = () => {
    throw new AppError('not_found', 'unknown_bot', '없는 봇이에요.');
  };
  assert.equal(
    code(() => answerAsk(d, a.id, 2, T)),
    'unknown_bot',
  );
  assert.deepEqual([asks.get(a.id, T)?.status, asks.get(a.id, T)?.answer], ['pending', null]);
  assert.deepEqual(log.published, []);
  // 이번에 새로 남긴 기억은 지운다(다시 열린 카드에서 다른 답을 고르면 처음 답의 기억이 남지 않게).
  assert.deepEqual(log.remembered, []);
});

test('답 처리: 보내기가 실패해도 원래 있던 같은 기억은 지우지 않는다', () => {
  const { asks } = setup();
  const a = asks.create('gone', '질문', OPTIONS, T);
  const { d } = deps(asks);
  d.remember = () => null; // 이미 있던 기억이라 새로 남기지 않음
  d.chat.send = () => {
    throw new AppError('not_found', 'unknown_bot', '없는 봇이에요.');
  };
  assert.equal(
    code(() => answerAsk(d, a.id, 2, T)),
    'unknown_bot',
  );
  assert.equal(asks.get(a.id, T)?.status, 'pending');
});

test('답 처리: 기억 저장이 실패하면 카드는 열린 채로 두고 보내지 않아, 다시 고를 수 있다', () => {
  const { asks } = setup();
  const a = asks.create('assistant', '질문', OPTIONS, T);
  const { d, log } = deps(asks);
  const save = d.remember;
  d.remember = () => {
    throw new Error('디스크');
  };
  assert.throws(() => answerAsk(d, a.id, 2, T), /디스크/);
  assert.equal(asks.get(a.id, T)?.status, 'pending');
  assert.deepEqual([log.sent.length, log.published.length], [0, 0]);
  d.remember = save;
  assert.equal(answerAsk(d, a.id, 2, T)?.status, 'answered');
  assert.deepEqual([log.sent.length, log.published.length], [1, 1]);
});

test('도구: ask_user는 카드를 만들고 알린 뒤 바로 끝난다. 맡은 봇이 부르면 그 봇의 카드가 된다', async () => {
  const { asks } = setup();
  const seen: Ask[] = [];
  const ctx = { store: asks, botId: 'assistant', notify: (a: Ask) => seen.push(a) };
  const [t] = askTools(ctx);
  const r = await t.handler({ question: '알려 드릴까요?', options: OPTIONS } as never, {});
  assert.match((r.content[0] as { text: string }).text, /묻기 카드를 보냈어요\(#1\)/);
  assert.deepEqual([seen[0]?.botId, seen[0]?.question], ['assistant', '알려 드릴까요?']);
  const bad = await t.handler({ question: '알려 드릴까요?', options: [{ label: '네' }] } as never, {});
  assert.equal(bad.isError, true, '검사 오류는 모델이 고치도록 도구 오류로 돌려준다');

  const kit = askToolKit(ctx);
  assert.deepEqual(kit.openTools(), [ASK_TOOLS.ask], '예약 실행에서도 연다');
  assert.deepEqual(kit.check(ASK_TOOLS.ask, { question: 'q' }, 'researcher'), {
    input: { question: 'q', botId: 'researcher' },
  });
  assert.equal(kit.check('Write', {}, undefined), undefined);
  assert.deepEqual(kit.withDefaults([]), [{ name: ASK_TOOLS.ask, level: 'always' }]);
  assert.deepEqual(
    kit.withDefaults([{ name: ASK_TOOLS.ask, level: 'block' }]),
    [{ name: ASK_TOOLS.ask, level: 'block' }],
    '봇 설정에서 끌 수 있다',
  );
});

// --- 앱 전체: 카드 → 답 → 봇이 이어서 일함, 기억에 남음

const SIGNUP = 'signup-code-123456';
const runner = new FakeRunner();
const app = createApp(
  { ...loadConfig({ SIGNUP_CODE: SIGNUP }), dataDir: ':memory:' },
  openDb(':memory:'),
  runner,
);
let base = '';
let token = '';

async function api<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  const r = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: r.status, body: (await r.json()) as T };
}

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email: 'ask@example.invalid', password: 'password-1', signupCode: SIGNUP }),
  });
  token = ((await r.json()) as { token: string }).token;
});
after(() => app.server.close());

test('앱: 대화하는 봇은 ask_user 도구와 묻는 규칙을 받는다', async () => {
  const r = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ text: '안녕' }),
  });
  await r.text();
  // 대화 뒤에 기억 추출(도구 없음)도 돌므로 대화 실행을 고른다.
  const call = runner.calls.find((c) => c.toolKits?.length);
  assert.ok(call?.toolKits?.some((k) => k.owns(ASK_TOOLS.ask)));
  assert.ok(call?.systemPrompt?.includes(ASK_RULE));
});

test('앱: 카드에 답하면 봇이 그 답을 메시지로 받아 이어서 일하고, "앞으로 늘"은 기억에 남는다', async () => {
  const me = (await api<{ user: { id: number } }>('/v1/me')).body.user;
  const s = app.scope(app.accounts.user(me.id) as never);
  const a = s.asks.create('assistant', '내일 3시 치과네요. 1시간 전에 알려 드릴까요?', OPTIONS);
  assert.deepEqual(
    (await api<{ asks: Ask[] }>('/v1/asks?status=pending')).body.asks.map((x) => x.id),
    [a.id],
  );
  const before = runner.calls.length;
  const res = await api<{ ask: Ask }>(`/v1/asks/${a.id}`, { method: 'POST', body: { choice: 2 } });
  assert.deepEqual([res.status, res.body.ask.status, res.body.ask.answer], [200, 'answered', 2]);
  for (let i = 0; i < 100 && !runner.calls.slice(before).some((c) => c.toolKits?.length); i++)
    await new Promise((r) => setTimeout(r, 10));
  const answered = runner.calls.slice(before).find((c) => c.toolKits?.length);
  assert.match(String(answered?.prompt), /고른 답: 앞으로 늘/);
  const memories = (await api<{ memories: { content: string; category: string }[] }>('/v1/memory')).body
    .memories;
  assert.ok(
    memories.some(
      (m) => m.content === '병원 일정은 1시간 전에 늘 알려 주길 원한다' && m.category === 'preference',
    ),
  );
  const again = await api<{ error: { code: string } }>(`/v1/asks/${a.id}`, {
    method: 'POST',
    body: { choice: 0 },
  });
  assert.deepEqual([again.status, again.body.error.code], [409, 'already_answered']);
  // 봇 설정에서 묻기 카드를 끌 수 있다(편집 화면 선택지에도 있다).
  const options = (await api<{ tools: { name: string }[] }>('/v1/bot-options')).body.tools;
  assert.ok(options.some((t) => t.name === ASK_TOOLS.ask));
  const blocked = await api(`/v1/bots/assistant`, {
    method: 'PATCH',
    body: { tools: [{ name: ASK_TOOLS.ask, level: 'block' }] },
  });
  assert.equal(blocked.status, 200);
  const n = runner.calls.length;
  await (
    await fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: '안녕' }),
    })
  ).text();
  const run = runner.calls.slice(n).find((c) => c.toolKits?.length);
  assert.equal(
    run?.grants.find((g) => g.name === ASK_TOOLS.ask)?.level,
    'block',
    '끈 봇은 묻기 도구를 쓰지 않는다',
  );
  const missing = await api(`/v1/asks/9999`, { method: 'POST', body: { choice: 0 } });
  assert.equal(missing.status, 404);
  const bad = await api('/v1/asks?status=nope');
  assert.equal(bad.status, 400);
});
