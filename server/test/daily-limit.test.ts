import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import type { RoutineRun } from '../src/modules/routines/store.ts';
import { DailyLimits, type LimitStatus } from '../src/modules/usage/limit.ts';
import { FakeRunner } from './fake-runner.ts';

const MIN = 60_000;
const SEOUL = 'Asia/Seoul';
const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

// --- 한도 계산(앱 없이)

/** 회원 두 명이 있는 db와 시계를 옮길 수 있는 한도 */
function solo(defaultUsd?: number) {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO users(email, name, password_hash, created_at) VALUES
    ('a@example.invalid', 'a', 'h', 0), ('b@example.invalid', 'b', 'h', 0)`);
  const t = { now: utc(2026, 12, 8, 3) }; // 서울 12/8 12:00
  const limits = new DailyLimits(db, { defaultUsd, timeZone: SEOUL, now: () => t.now });
  const use = (cost: number, at = t.now, userId = 1, kind = 'chat') =>
    db
      .prepare(
        `INSERT INTO usage(user_id, kind, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
         VALUES (?, ?, 'm', 1, 1, 0, ?, ?)`,
      )
      .run(userId, kind, cost, at);
  return { db, t, limits, use };
}

test('경계: 한도 바로 아래는 열려 있고, 같거나 넘으면 닫힌다(검토·기억·확인 판단도 더한다)', () => {
  const { limits, use } = solo(0.5);
  use(0.25);
  use(0.125, undefined, 1, 'memory');
  assert.deepEqual(limits.status(1), {
    dailyUsd: 0.5,
    custom: false,
    usedUsd: 0.375,
    remainingUsd: 0.125,
    resetsAt: utc(2026, 12, 8, 15), // 서울 12/9 00:00
    exceeded: false,
  } satisfies LimitStatus);
  assert.equal(limits.blocked(1), null);
  limits.check(1);
  use(0.0625, undefined, 1, 'review');
  use(0.0625, undefined, 1, 'check');
  const equal = limits.status(1);
  assert.deepEqual([equal.usedUsd, equal.remainingUsd, equal.exceeded], [0.5, 0, true], '같으면 다 쓴 것');
  use(0.25);
  const over = limits.status(1);
  assert.deepEqual(
    [over.usedUsd, over.remainingUsd, over.exceeded],
    [0.75, 0, true],
    '남은 값은 0 아래로 안 간다',
  );
  assert.throws(
    () => limits.check(1),
    (e: unknown) =>
      e instanceof AppError &&
      e.kind === 'too_many' &&
      e.code === 'daily_limit' &&
      e.message === '오늘 쓸 수 있는 한도를 다 썼어요. 00:00에 다시 열려요.',
  );
  assert.equal(limits.status(2).exceeded, false, '다른 회원은 따로 센다');
});

test('회원 시간대 자정에 다시 열린다: 어제 쓴 것은 세지 않는다', () => {
  const { t, limits, use } = solo(0.5);
  t.now = utc(2026, 12, 8, 14, 59); // 서울 12/8 23:59
  use(0.5, utc(2026, 12, 7, 15)); // 서울 12/8 00:00 — 오늘 처음
  use(1, utc(2026, 12, 7, 14, 59)); // 서울 12/7 23:59 — 어제
  const late = limits.status(1);
  assert.deepEqual([late.usedUsd, late.exceeded, late.resetsAt], [0.5, true, utc(2026, 12, 8, 15)]);
  t.now = utc(2026, 12, 8, 15); // 서울 12/9 00:00
  const next = limits.status(1);
  assert.deepEqual([next.usedUsd, next.remainingUsd, next.exceeded], [0, 0.5, false]);
  assert.equal(next.resetsAt, utc(2026, 12, 9, 15));
});

test('한도 없음: 기본값이 없으면 얼마를 써도 열려 있고, 회원별 값이 기본값보다 앞선다', () => {
  const none = solo();
  none.use(1000);
  const s = none.limits.status(1);
  assert.deepEqual([s.dailyUsd, s.remainingUsd, s.exceeded, s.custom], [null, null, false, false]);
  none.limits.check(1);

  const { limits, use } = solo(0.5);
  use(1);
  assert.equal(limits.status(1).exceeded, true);
  const unlimited = limits.set(1, { dailyUsd: null });
  assert.deepEqual([unlimited.dailyUsd, unlimited.custom, unlimited.exceeded], [null, true, false]);
  assert.equal(limits.set(1, { dailyUsd: 2 }).remainingUsd, 1);
  assert.equal(limits.set(2, { dailyUsd: 0 }).exceeded, true, '0이면 아예 쓸 수 없다');
  const back = limits.reset(1);
  assert.deepEqual([back.dailyUsd, back.custom, back.exceeded], [0.5, false, true]);
  for (const bad of [null, [], {}, { dailyUsd: -1 }, { dailyUsd: '1' }, { dailyUsd: 10_001 }])
    assert.throws(
      () => limits.set(1, bad),
      (e: unknown) => e instanceof AppError && e.code === 'bad_limit',
    );
});

test('한도 알림은 회원마다 하루 한 번', () => {
  const { t, limits } = solo(0.5);
  assert.equal(limits.firstNoticeToday(1), true);
  assert.equal(limits.firstNoticeToday(1), false);
  assert.equal(limits.firstNoticeToday(2), true);
  t.now = utc(2026, 12, 8, 15); // 서울 다음 날 00:00
  assert.equal(limits.firstNoticeToday(1), true);
  assert.equal(limits.firstNoticeToday(1), false);
});

// --- 앱에서

const SIGNUP = 'signup-code-123456';
const runner = new FakeRunner();
/** 대화는 한 번에 0.01, 가벼운 모델(대화 뒤 기억 추출 등)은 0으로 해서 대화 횟수로 한도를 맞춘다. */
const fakeNext: FakeRunner['next'] = (opts, n) =>
  new FakeRunner()
    .next(opts, n)
    .map((e) => (e.type === 'done' && opts.model === 'haiku' ? { ...e, costUsd: 0 } : e));
const pushes: { data: Record<string, unknown>; title: string; body: string }[] = [];
// 대화의 사용량은 실제 시각으로 기록되므로 시계도 지금에서 시작한다.
let clock = Date.now();
const app = createApp(
  {
    ...loadConfig({
      SIGNUP_CODE: SIGNUP,
      TZ_NAME: SEOUL,
      DAILY_LIMIT_USD: '0.015',
      // 먼저 가입하는 boss가 회원 1번이다.
      ADMIN_USER_IDS: ' 1 ',
    }),
    dataDir: ':memory:',
  },
  openDb(':memory:'),
  runner,
  {
    now: () => clock,
    pushFetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as typeof pushes;
      pushes.push(...body);
      return new Response(JSON.stringify({ data: body.map(() => ({ status: 'ok' })) }));
    },
  },
);
let base = '';
let boss = '';
let member = '';
let memberId = 0;

async function signup(email: string): Promise<string> {
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password-1', signupCode: SIGNUP }),
  });
  return ((await r.json()) as { token: string }).token;
}

type ErrorBody = { error: { code: string; message: string } };

async function api<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
  token = member,
): Promise<{ status: number; body: T }> {
  const r = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: r.status, body: (await r.json()) as T };
}

/** 대화를 보내고 끝까지 읽는다. 거절되면 JSON 오류를 돌려준다. */
async function chat(token = member): Promise<{ status: number; error?: ErrorBody['error'] }> {
  const r = await fetch(`${base}/v1/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ text: '안녕' }),
  });
  if (r.headers.get('content-type')?.includes('json')) return { status: r.status, ...(await r.json()) };
  await r.text();
  return { status: r.status };
}

const limit = async (token = member) =>
  (await api<{ limit: LimitStatus }>('/v1/usage', {}, token)).body.limit;

/** 만든 비서 루틴을 check로 바꾼다(비서의 기본 살피기 루틴처럼 API에는 보이지 않는다). 기록은 routineRuns로 본다. */
const asAssistantCheck = (id: number) => {
  app.db.prepare("UPDATE routines SET kind = 'check' WHERE id = ?").run(id);
  return id;
};
const routineRuns = (id: number) =>
  app.db
    .prepare('SELECT status, note FROM routine_runs WHERE routine_id = ? ORDER BY id DESC')
    .all(id) as Pick<RoutineRun, 'status' | 'note'>[];

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  boss = await signup('boss@example.invalid');
  member = await signup('member@example.invalid');
  assert.equal((await api<{ user: { id: number } }>('/v1/me', {}, boss)).body.user.id, 1);
  memberId = (await api<{ user: { id: number } }>('/v1/me')).body.user.id;
  await api('/v1/push-token', { method: 'PUT', body: { token: 'ExpoPushToken[member]' } });
  // 조용한 시간이 루틴 시험에 끼어들지 않게 한다.
  await api('/v1/settings', { method: 'PATCH', body: { quietStart: '00:00', quietEnd: '00:00' } });
});

beforeEach(async () => {
  await app.routines.idle();
  app.db.exec(
    'DELETE FROM usage; DELETE FROM usage_limits; DELETE FROM routines; DELETE FROM runs; DELETE FROM kv',
  );
  clock = Date.now();
  runner.calls = [];
  runner.next = fakeNext;
  pushes.length = 0;
});

after(() => {
  app.server.close();
  app.server.closeAllConnections();
});

test('대화: 한도를 넘으면 다음 대화는 시작 전에 429 daily_limit, 남은 한도는 0과 다시 열리는 시각', async () => {
  assert.equal((await chat()).status, 200);
  assert.equal((await chat()).status, 200, '0.01 < 0.015라 한 번 더 열려 있다');
  const before = runner.calls.length;
  const refused = await chat();
  assert.equal(refused.status, 429);
  assert.equal(refused.error?.code, 'daily_limit');
  assert.match(
    refused.error?.message ?? '',
    /^오늘 쓸 수 있는 한도를 다 썼어요\. \d\d:\d\d에 다시 열려요\.$/,
  );
  assert.equal(runner.calls.length, before, '모델을 부르지 않는다');
  const s = await limit();
  assert.deepEqual([s.dailyUsd, s.usedUsd, s.remainingUsd, s.exceeded], [0.015, 0.02, 0, true]);
  assert.ok(s.resetsAt > clock && s.resetsAt - clock <= 25 * 60 * MIN);
  assert.equal((await limit(boss)).exceeded, false, '다른 회원은 그대로');
  // 다음 자정이 되면 다시 열린다.
  clock = s.resetsAt;
  assert.equal((await chat()).status, 200);
});

test('관리자만 구성원 한도를 바꾼다(회원 본인은 못 바꾼다)', async () => {
  assert.equal((await api<{ admin: boolean }>('/v1/me', {}, boss)).body.admin, true);
  assert.equal((await api<{ admin: boolean }>('/v1/me')).body.admin, false);
  const put = (body: unknown, token = boss, id = memberId) =>
    api<{ member: LimitStatus } & ErrorBody>(`/v1/admin/users/${id}/limit`, { method: 'PUT', body }, token);
  for (const r of [
    await put({ dailyUsd: 100 }, member),
    await api<ErrorBody>(`/v1/admin/users/${memberId}/limit`, { method: 'DELETE' }),
    await api<ErrorBody>('/v1/admin/limits'),
  ])
    assert.deepEqual([r.status, r.body.error.code], [403, 'admin_only']);
  assert.equal((await limit()).custom, false, '거절된 요청은 아무것도 바꾸지 않는다');

  const list = await api<{ defaultDailyUsd: number; members: { user: { email: string } }[] }>(
    '/v1/admin/limits',
    {},
    boss,
  );
  assert.equal(list.body.defaultDailyUsd, 0.015);
  assert.deepEqual(
    list.body.members.map((m) => m.user.email),
    ['boss@example.invalid', 'member@example.invalid'],
  );
  assert.deepEqual(
    [(await put({ dailyUsd: -1 })).status, (await put({ dailyUsd: -1 })).body.error.code],
    [400, 'bad_limit'],
  );
  assert.equal((await put({ dailyUsd: 1 }, boss, 9999)).status, 404);

  const zero = await put({ dailyUsd: 0 });
  assert.deepEqual([zero.status, zero.body.member.custom, zero.body.member.exceeded], [200, true, true]);
  assert.equal((await chat()).status, 429);
  assert.equal((await put({ dailyUsd: null })).body.member.dailyUsd, null, 'null이면 한도 없음');
  assert.equal((await chat()).status, 200);
  const reset = await api<{ member: LimitStatus }>(
    `/v1/admin/users/${memberId}/limit`,
    { method: 'DELETE' },
    boss,
  );
  assert.deepEqual([reset.body.member.dailyUsd, reset.body.member.custom], [0.015, false]);
});

test('루틴: 한도를 넘으면 예약 실행(task·check)은 조용히 건너뛰고 알림은 하루 한 번, 지금 실행은 429', async () => {
  const create = async (body: Record<string, unknown>) =>
    (
      await api<{ routine: { id: number } }>('/v1/routines', {
        method: 'POST',
        body: {
          botId: 'assistant',
          name: '확인',
          instruction: '봐 줘',
          schedule: { kind: 'interval', minutes: 30 },
          ...body,
        },
      })
    ).body.routine.id;
  // 이 시험은 사용량을 직접 넣으므로 실제 시각과 상관없이 서울 12/8 12:00에서 시작한다(자정을 넘지 않게).
  clock = utc(2026, 12, 8, 3);
  const task = await create({});
  const check = asAssistantCheck(await create({}));
  const runs = async (id: number) => routineRuns(id);
  const advance = async (minutes: number) => {
    clock += minutes * MIN;
    await app.routines.tick();
    await app.routines.idle();
  };
  const spend = (cost: number) =>
    app.db
      .prepare(
        `INSERT INTO usage(user_id, kind, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
         VALUES (?, 'chat', 'm', 1, 1, 0, ?, ?)`,
      )
      .run(memberId, cost, clock);

  spend(1);
  for (const _ of [1, 2, 3]) await advance(30);
  assert.equal(runner.calls.length, 0, '판단 모델도 부르지 않는다');
  for (const id of [task, check]) {
    const h = await runs(id);
    assert.deepEqual(
      h.map((r) => r.status),
      ['skipped', 'skipped', 'skipped'],
    );
    assert.match(h[0].note ?? '', /한도를 다 썼어요/);
  }
  assert.equal(pushes.length, 1, '여섯 번 건너뛰어도 알림은 한 번');
  assert.equal(pushes[0].data.type, 'daily_limit');
  assert.match(pushes[0].body, /다시 열려요\. 그때까지 예약 실행은 쉬어요\.$/);
  const now = await api<ErrorBody>(`/v1/routines/${task}/run`, { method: 'POST' });
  assert.deepEqual([now.status, now.body.error.code], [429, 'daily_limit']);

  // 다음 날 자정이 지나면 다시 돈다.
  clock = (await limit()).resetsAt;
  await advance(30);
  assert.ok(runner.calls.length >= 1);
  assert.equal((await runs(task))[0].status, 'done');
  // 그날 다시 넘으면 그날 한 번 더 알린다.
  spend(1);
  await advance(30);
  await advance(30);
  assert.equal(pushes.filter((p) => p.data.type === 'daily_limit').length, 2);
});

test('대화: 줄 서 있던 대화는 차례가 왔을 때 한도를 다시 보고, 앞 실행이 넘겼으면 모델을 부르지 않고 실패한다', async () => {
  runner.delayMs = 20;
  try {
    // 0.01씩 쓰는 대화 세 개를 한꺼번에 보낸다. 셋 다 시작 전 검사는 통과해 줄을 선다.
    const sent = await Promise.all([chat(), chat(), chat()]);
    assert.deepEqual(
      sent.map((r) => r.status),
      [200, 200, 200],
    );
  } finally {
    runner.delayMs = 0;
  }
  const chats = runner.calls.filter((c) => c.model !== 'haiku').length;
  assert.equal(chats, 2, '두 번째가 0.02로 한도를 넘긴 뒤 세 번째는 모델을 부르지 않는다');
  const runs = app.db.prepare('SELECT status, error FROM runs ORDER BY id').all() as {
    status: string;
    error: string | null;
  }[];
  assert.deepEqual(
    runs.map((r) => r.status),
    ['done', 'done', 'failed'],
  );
  assert.match(runs[2].error ?? '', /^오늘 쓸 수 있는 한도를 다 썼어요\./);
});

test('check 루틴: 판단 전에는 한도 아래였다가 판단 비용으로 넘으면 보내지 않고 건너뛰며 한도 알림을 보낸다', async () => {
  clock = utc(2026, 12, 8, 3);
  // 앞 시험의 대화(실제 시각)가 "최근 대화"로 잡혀 판단을 건너뛰지 않게 지운다.
  app.db.exec('DELETE FROM messages');
  const id = asAssistantCheck(
    (
      await api<{ routine: { id: number } }>('/v1/routines', {
        method: 'POST',
        body: {
          botId: 'assistant',
          name: '확인',
          instruction: '봐 줘',
          schedule: { kind: 'interval', minutes: 30 },
        },
      })
    ).body.routine.id,
  );
  app.db
    .prepare(
      `INSERT INTO usage(user_id, kind, model, input_tokens, output_tokens, cache_read_tokens, cost_usd, created_at)
       VALUES (?, 'chat', 'm', 1, 1, 0, 0.01, ?)`,
    )
    .run(memberId, clock);
  // 판단(가벼운 모델)은 SPEAK라고 답하며 0.02를 쓴다 → 0.03으로 한도 0.015를 넘는다.
  runner.next = (opts, n) =>
    JSON.stringify(opts).includes('SPEAK')
      ? [
          {
            type: 'done',
            sessionId: `j-${n}`,
            text: 'SPEAK',
            model: 'haiku',
            costUsd: 0.02,
            usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
          },
        ]
      : fakeNext(opts, n);
  clock += 30 * MIN;
  await app.routines.tick();
  await app.routines.idle();
  assert.equal(runner.calls.length, 1, '판단만 부르고 본 실행은 부르지 않는다');
  const [run] = routineRuns(id);
  assert.equal(run.status, 'skipped');
  assert.match(run.note ?? '', /한도를 다 썼어요/);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].data.type, 'daily_limit');
});
