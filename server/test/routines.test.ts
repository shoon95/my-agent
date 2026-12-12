import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import type { ChatService } from '../src/modules/chat/service.ts';
import { nextRunAt, parseSchedule, type Schedule } from '../src/modules/routines/schedule.ts';
import {
  ensureAssistantChecks,
  type Routine,
  type RoutineRun,
  RoutineScheduler,
  RoutineStore,
  seedExampleRoutines,
} from '../src/modules/routines/store.ts';
import { DEFAULT_SETTINGS, quietUntil } from '../src/modules/settings/service.ts';
import { FakeRunner } from './fake-runner.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SEOUL = 'Asia/Seoul';
const NY = 'America/New_York';
const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

// --- 다음 실행 시각

test('daily: 오늘 그 시각 전이면 오늘, 지났으면 내일(서울)', () => {
  const s: Schedule = { kind: 'daily', time: '09:00' };
  // 서울 12/8 08:00 → 12/8 09:00(= 00:00Z)
  assert.equal(nextRunAt(s, utc(2026, 12, 7, 23), SEOUL), utc(2026, 12, 8, 0));
  // 서울 12/8 10:00 → 12/9 09:00
  assert.equal(nextRunAt(s, utc(2026, 12, 8, 1), SEOUL), utc(2026, 12, 9, 0));
  // 딱 그 시각이면 다음 날
  assert.equal(nextRunAt(s, utc(2026, 12, 8, 0), SEOUL), utc(2026, 12, 9, 0));
});

test('weekly: 주가 넘어가도 다음 요일을 찾는다', () => {
  // 서울 2026-12-12(토) 10:00
  const sat = utc(2026, 12, 12, 1);
  assert.equal(nextRunAt({ kind: 'weekly', days: [1], time: '09:00' }, sat, SEOUL), utc(2026, 12, 14, 0));
  assert.equal(nextRunAt({ kind: 'weekly', days: [2, 6], time: '09:00' }, sat, SEOUL), utc(2026, 12, 15, 0));
  assert.equal(nextRunAt({ kind: 'weekly', days: [6], time: '11:00' }, sat, SEOUL), utc(2026, 12, 12, 2));
});

test('interval은 마지막 실행에서 minutes 뒤, once는 지나면 null, endAt을 넘으면 null', () => {
  const t = utc(2026, 12, 8, 3);
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, t, SEOUL), t + 30 * MIN);
  assert.equal(nextRunAt({ kind: 'once', at: t + MIN }, t, SEOUL), t + MIN);
  assert.equal(nextRunAt({ kind: 'once', at: t }, t, SEOUL), null);
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, t, SEOUL, t + 29 * MIN), null);
  assert.equal(nextRunAt({ kind: 'interval', minutes: 30 }, t, SEOUL, t + 30 * MIN), t + 30 * MIN);
});

test('서머타임(뉴욕): 바뀌는 날에도 벽시계 시각에 돌고, 없는 시각은 뒤로 민다', () => {
  const nine: Schedule = { kind: 'daily', time: '09:00' };
  // 3/8 서머타임 시작: 9시는 EDT(UTC-4)
  assert.equal(nextRunAt(nine, utc(2026, 3, 7, 15), NY), utc(2026, 3, 8, 13));
  // 그 전날은 EST(UTC-5)
  assert.equal(nextRunAt(nine, utc(2026, 3, 6, 15), NY), utc(2026, 3, 7, 14));
  // 3/8 02:30은 없는 시각 → 03:30 EDT
  assert.equal(nextRunAt({ kind: 'daily', time: '02:30' }, utc(2026, 3, 7, 12), NY), utc(2026, 3, 8, 7, 30));
  // 11/1 서머타임 끝: 9시는 EST
  assert.equal(nextRunAt(nine, utc(2026, 10, 31, 14), NY), utc(2026, 11, 1, 14));
  // 두 번 오는 01:30은 한 번만(다음은 다음 날)
  const first = nextRunAt({ kind: 'daily', time: '01:30' }, utc(2026, 10, 31, 12), NY) as number;
  assert.equal(new Date(first).toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(nextRunAt({ kind: 'daily', time: '01:30' }, first, NY), utc(2026, 11, 2, 6, 30));
});

test('일정 검사: 틀린 모양은 bad_schedule', () => {
  const now = utc(2026, 12, 8);
  const bad: unknown[] = [null, { kind: 'hourly' }, { kind: 'once', at: now }, { kind: 'once', at: '내일' }];
  bad.push(
    { kind: 'daily', time: '24:00' },
    { kind: 'daily', time: '9:00' },
    { kind: 'daily', time: '09:00', x: 1 },
  );
  bad.push({ kind: 'weekly', days: [], time: '09:00' }, { kind: 'weekly', days: [1, 1], time: '09:00' });
  bad.push({ kind: 'weekly', days: [7], time: '09:00' }, { kind: 'interval', minutes: 14 });
  bad.push({ kind: 'interval', minutes: 10081 }, { kind: 'interval', minutes: 15.5 });
  // Object.prototype에 있는 이름도 모르는 종류다(500이 아니라 400).
  bad.push({ kind: 'toString' }, { kind: 'constructor' }, { kind: '__proto__' }, { kind: 1 });
  for (const raw of bad)
    assert.throws(() => parseSchedule(raw, now), { code: 'bad_schedule' }, JSON.stringify(raw));
  assert.deepEqual(parseSchedule({ kind: 'weekly', days: [5, 1], time: '07:05' }, now), {
    kind: 'weekly',
    days: [1, 5],
    time: '07:05',
  });
});

// --- API와 스케줄러

const SIGNUP = 'signup-code-123456';
const runner = new FakeRunner();
const pushes: { data: Record<string, unknown>; body: string }[] = [];
/** 서울 2026-12-08 09:00 */
let clock = utc(2026, 12, 8, 0);
const app = createApp(
  { ...loadConfig({ SIGNUP_CODE: SIGNUP, TZ_NAME: SEOUL }), dataDir: ':memory:' },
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
let me = '';
let other = '';

async function signup(email: string): Promise<string> {
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password-1', signupCode: SIGNUP }),
  });
  return ((await r.json()) as { token: string }).token;
}

async function api<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown } = {},
  token = me,
): Promise<{ status: number; body: T }> {
  const r = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: r.status, body: (await r.json()) as T };
}

const create = async (body: Record<string, unknown>) =>
  (
    await api<{ routine: Routine }>('/v1/routines', {
      method: 'POST',
      body: { botId: 'assistant', name: '아침 소식', instruction: '새 소식 찾아 줘', ...body },
    })
  ).body.routine;
const history = async (id: number) =>
  (await api<{ runs: RoutineRun[] }>(`/v1/routines/${id}/runs`)).body.runs;
/** 실행 기록의 상태들(새것부터) */
const statuses = async (id: number) => (await history(id)).map((h) => h.status).join(',');
const routine = async (id: number) =>
  (await api<{ routines: Routine[] }>('/v1/routines')).body.routines.find((r) => r.id === id) as Routine;
const routineCalls = () => runner.calls.filter((c) => c.prompt.includes('[예약 실행:'));
const messages = async () =>
  (await api<{ messages: { role: string; text: string; source: string }[] }>('/v1/messages')).body.messages;
/** 시계를 minutes만큼 옮기고 tick한 뒤 실행이 끝나기를 기다린다. */
async function advance(minutes: number) {
  clock += minutes * MIN;
  await app.routines.tick();
  await app.routines.idle();
}
const daily = { kind: 'daily', time: '09:30' };

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  me = await signup('me@example.invalid');
  other = await signup('other@example.invalid');
});

beforeEach(async () => {
  await app.routines.idle();
  // 하루 상한은 대화 실행(runs)을 세므로 앞 테스트의 실행과 설정도 지운다.
  app.db.exec('DELETE FROM routines; DELETE FROM runs; DELETE FROM user_settings');
  clock = utc(2026, 12, 8, 0);
  runner.calls = [];
  runner.delayMs = 0;
  runner.next = new FakeRunner().next;
  pushes.length = 0;
});

after(() => {
  app.server.close();
  app.server.closeAllConnections();
});

test('API: 만들고, 보고, 고치고, 지운다', async () => {
  const r = await create({ schedule: daily, quiet: true });
  assert.deepEqual([r.nextRunAt, r.enabled, r.quiet], [clock + 30 * MIN, true, true]);
  assert.equal((await api<{ routines: Routine[] }>('/v1/routines?botId=assistant')).body.routines.length, 1);
  assert.equal((await api<{ routines: Routine[] }>('/v1/routines?botId=researcher')).body.routines.length, 0);
  const patch = async (body: unknown) =>
    (await api<{ routine: Routine }>(`/v1/routines/${r.id}`, { method: 'PATCH', body })).body.routine;
  const renamed = await patch({ name: '저녁 소식', schedule: { kind: 'interval', minutes: 60 } });
  assert.deepEqual([renamed.name, renamed.nextRunAt], ['저녁 소식', clock + 60 * MIN]);
  assert.equal((await patch({ enabled: false })).nextRunAt, null);
  // 끝나는 때가 다음 때보다 앞이면 꺼진다
  const ended = await patch({ enabled: true, endAt: clock + MIN });
  assert.deepEqual([ended.enabled, ended.nextRunAt], [false, null]);
  assert.equal((await api(`/v1/routines/${r.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await api(`/v1/routines/${r.id}`, { method: 'DELETE' })).status, 404);
});

test('API: 틀린 입력은 400, 없는 봇·루틴은 404, 봇마다 10개·회원 전체 20개까지', async () => {
  const post = (body: Record<string, unknown>, token = me) =>
    api<{ error: { code: string; message: string } }>(
      '/v1/routines',
      {
        method: 'POST',
        body: { botId: 'assistant', name: '이름', instruction: '지시', schedule: daily, ...body },
      },
      token,
    );
  const code = async (body: Record<string, unknown>) => (await post(body)).body.error.code;
  assert.equal(await code({ schedule: { kind: 'daily', time: '25:00' } }), 'bad_schedule');
  assert.equal(await code({ schedule: { kind: 'once', at: clock - 1 } }), 'bad_schedule');
  assert.equal(await code({ name: '가'.repeat(41) }), 'bad_routine');
  assert.equal(await code({ instruction: '  ' }), 'bad_routine');
  assert.equal(await code({ quiet: 'yes' }), 'bad_routine');
  assert.equal(await code({ botId: undefined }), 'bad_routine');
  assert.equal((await post({ botId: 'nope' })).status, 404);
  assert.equal((await api('/v1/routines/999', { method: 'PATCH', body: { name: 'x' } })).status, 404);
  assert.equal((await api('/v1/routines/999/runs')).status, 404);
  assert.equal((await api('/v1/routines/999/run', { method: 'POST' })).status, 404);

  for (let i = 0; i < 10; i++) assert.equal((await post({ botId: 'researcher' })).status, 200);
  const full = await post({ botId: 'researcher' });
  assert.deepEqual([full.status, full.body.error.code], [409, 'too_many_routines']);
  assert.equal((await post({})).status, 200, '다른 봇은 따로 센다');
  for (let i = 0; i < 9; i++) assert.equal((await post({})).status, 200);
  // 봇 둘이 10개씩이면 세 번째 봇도 회원 전체 상한(20개)에 걸린다
  const over = await post({ botId: 'developer' });
  assert.deepEqual([over.status, over.body.error.code], [409, 'too_many_routines']);
  assert.match(over.body.error.message, /모든 봇을 합쳐 회원 한 명당 20개/);
  assert.equal((await post({ botId: 'developer' }, other)).status, 200, '다른 회원은 따로 센다');
});

test('API: 다른 회원의 루틴은 보이지도 바뀌지도 않는다', async () => {
  const r = await create({ schedule: daily });
  assert.deepEqual((await api('/v1/routines', {}, other)).body, { routines: [] });
  for (const m of ['PATCH', 'DELETE', 'GET', 'POST']) {
    const path = `/v1/routines/${r.id}${m === 'GET' ? '/runs' : m === 'POST' ? '/run' : ''}`;
    const res = await api(path, { method: m, body: m === 'GET' ? undefined : { name: 'x' } }, other);
    assert.equal(res.status, 404, `${m} ${path}`);
  }
  assert.equal((await routine(r.id)).name, '아침 소식');
});

test('tick: 때가 된 루틴을 한 번 돌리고, 지시는 routine 메시지로 남고 다음 때로 옮긴다', async () => {
  const r = await create({ schedule: daily });
  await advance(0);
  assert.equal(routineCalls().length, 0, '아직 때가 아니다');
  clock += 31 * MIN;
  // 겹친 tick도 한 번만 시작한다
  await Promise.all([app.routines.tick(), app.routines.tick()]);
  await app.routines.idle();
  assert.equal(routineCalls().length, 1);
  assert.match(routineCalls()[0].prompt, /\[예약 실행: 아침 소식\][\s\S]*새 소식 찾아 줘$/);
  assert.doesNotMatch(routineCalls()[0].prompt, /조용히/);
  const [ask, reply] = (await messages()).slice(-2);
  assert.deepEqual(
    [ask.role, ask.text, ask.source, reply.role, reply.source],
    ['user', '새 소식 찾아 줘', 'routine', 'assistant', 'routine'],
  );
  const [h] = await history(r.id);
  assert.deepEqual([h.status, typeof h.runId], ['done', 'number']);
  const after = await routine(r.id);
  assert.deepEqual([after.lastRunAt, after.nextRunAt], [clock, utc(2026, 12, 9, 0, 30)]);
});

test('tick: 밀린 실행은 한 번으로 합치고, once는 한 번 돌고 스스로 꺼진다', async () => {
  const r = await create({ schedule: daily });
  const once = await create({ schedule: { kind: 'once', at: clock + MIN } });
  await advance(3 * 24 * 60 + 120); // 12/11 11:00
  await advance(0);
  assert.equal(routineCalls().length, 2);
  assert.equal((await routine(r.id)).nextRunAt, utc(2026, 12, 12, 0, 30));
  const off = await routine(once.id);
  assert.deepEqual([off.enabled, off.nextRunAt], [false, null]);
});

test('tick: 이전 실행이 아직 돌면 건너뛰고(skipped), 지금 실행도 409', async () => {
  const r = await create({ schedule: { kind: 'interval', minutes: 15 } });
  runner.delayMs = 40;
  clock += 15 * MIN;
  await app.routines.tick();
  assert.equal((await api(`/v1/routines/${r.id}/run`, { method: 'POST' })).status, 409);
  await advance(15);
  assert.equal(routineCalls().length, 1);
  assert.equal(await statuses(r.id), 'skipped,done');
  assert.equal((await history(r.id))[0].note, '이전 실행이 아직 끝나지 않았어요.');
  assert.equal((await routine(r.id)).nextRunAt, clock + 15 * MIN);
});

test('조용히: [[조용히]]만 답하면 silent로 남고, 대화에 아무것도 안 보이며 푸시도 없다', async () => {
  await api('/v1/push-token', { method: 'PUT', body: { token: 'ExpoPushToken[routine]' } });
  try {
    const r = await create({ schedule: daily, quiet: true });
    const before = (await messages()).length;
    const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 };
    runner.next = () => [
      { type: 'done', sessionId: 's-q', text: ' [[조용히]]\n', model: 'm', costUsd: 0, usage },
    ];
    await advance(31);
    assert.match(routineCalls()[0].prompt, /정확히 \[\[조용히\]\]/);
    assert.equal(await statuses(r.id), 'silent');
    assert.equal((await messages()).length, before);
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(pushes.length, 0);

    // 알릴 것이 있으면 평소처럼 답이 남고 푸시가 간다(지금 실행)
    runner.next = new FakeRunner().next;
    const run = await api<{ run: RoutineRun }>(`/v1/routines/${r.id}/run`, { method: 'POST' });
    assert.equal(run.body.run.status, 'running');
    await app.routines.idle();
    assert.equal(await statuses(r.id), 'done,silent');
    assert.equal((await messages()).length, before + 2);
    for (let i = 0; i < 50 && !pushes.length; i++) await new Promise((res) => setTimeout(res, 10));
    assert.deepEqual(
      pushes.map((p) => p.data.type),
      ['reply'],
    );
  } finally {
    await api('/v1/push-token', { method: 'DELETE' });
  }
});

test('실패한 실행은 failed와 오류 문장을 남긴다', async () => {
  const r = await create({ schedule: daily, quiet: true });
  runner.next = () => [{ type: 'error', message: '검색 실패' }];
  await advance(31);
  const [h] = await history(r.id);
  assert.deepEqual([h.status, h.note], ['failed', '검색 실패']);
});

test('실행 기록은 루틴마다 최근 20개만 남는다', async () => {
  const r = await create({ schedule: daily });
  for (let i = 0; i < 23; i++) {
    await api(`/v1/routines/${r.id}/run`, { method: 'POST' });
    await app.routines.idle();
  }
  const runs = await history(r.id);
  assert.equal(runs.length, 20);
  assert.ok(runs[0].id > runs[19].id, '새것부터');
  const left = app.db.prepare('SELECT COUNT(*) AS n FROM routine_runs WHERE routine_id = ?').get(r.id);
  assert.deepEqual({ ...left }, { n: 20 });
});

/** 앱 없이 회원 한 명의 db와 루틴 저장소 */
function solo(timeZone = SEOUL) {
  const db = openDb(':memory:');
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('x@example.invalid', 'x', 'h', 0)",
  );
  return { db, store: new RoutineStore(db, 1, timeZone) };
}
const check = { name: '확인', instruction: '봐 줘', schedule: daily };

test('실행이 예외로 끝나도 기록을 running으로 두지 않아 다음 때 다시 돈다', async () => {
  const { db, store } = solo();
  const r = store.create('assistant', check, clock);
  let calls = 0;
  const chat = {
    send: () => {
      calls++;
      return Promise.reject(new Error('터짐'));
    },
  } as unknown as ChatService;
  let now = r.nextRunAt as number;
  const s = new RoutineScheduler(db, { timeZone: SEOUL, chat: () => chat, now: () => now });
  for (const _ of [1, 2]) {
    await s.tick();
    await s.idle();
    now = (store.get(r.id)?.nextRunAt as number) + 1;
  }
  assert.equal(calls, 2);
  assert.deepEqual(
    store.history(r.id)?.map((h) => h.status),
    ['failed', 'failed'],
  );
});

// --- 먼저 말 걸기 규칙(회원 설정)

test('조용한 시간 판정: 밤을 넘는 구간과 같은 날 구간, 시작=끝이면 없다', () => {
  const at = (h: number, mi = 0) => utc(2026, 12, 8, h - 9, mi); // 서울 12/8 h:mi
  const night = DEFAULT_SETTINGS; // 23:00~08:00
  assert.equal(quietUntil(night, at(23), SEOUL), at(32), '23:00부터 → 다음 날 08:00까지');
  assert.equal(quietUntil(night, at(7, 59), SEOUL), at(8));
  assert.equal(quietUntil(night, at(8), SEOUL), null, '끝 시각은 조용한 시간이 아니다');
  assert.equal(quietUntil(night, at(22, 59), SEOUL), null);
  const lunch = { ...night, quietStart: '13:00', quietEnd: '14:00' };
  assert.equal(quietUntil(lunch, at(13, 30), SEOUL), at(14));
  assert.equal(quietUntil(lunch, at(14), SEOUL), null);
  assert.equal(quietUntil(lunch, at(23, 30), SEOUL), null);
  assert.equal(quietUntil({ ...night, quietEnd: '23:00' }, at(23), SEOUL), null);
});

test('설정 API: 기본값, 부분 수정, 틀리면 400 bad_settings, 회원마다 따로', async () => {
  const get = async (token = me) =>
    (await api<{ settings: unknown }>('/v1/settings', {}, token)).body.settings;
  const patch = (body: unknown) => api<{ settings: unknown }>('/v1/settings', { method: 'PATCH', body });
  assert.deepEqual(await get(), { quietStart: '23:00', quietEnd: '08:00' });
  const saved = await patch({ quietStart: '22:30' });
  assert.deepEqual(saved.body.settings, { quietStart: '22:30', quietEnd: '08:00' });
  assert.deepEqual(await get(), saved.body.settings);
  assert.deepEqual(await get(other), DEFAULT_SETTINGS);
  const bad: unknown[] = [null, [], { quietStart: '24:00' }, { quietEnd: '8:00' }, { quietEnd: 800 }];
  // 하루 먼저 말 걸기 횟수는 없앤 설정이라 모르는 설정이다.
  bad.push({ dailyProactiveMax: 6 }, { mood: 'happy' });
  for (const body of bad) {
    const r = await patch(body);
    assert.deepEqual([r.status, (r.body as { error?: { code: string } }).error?.code], [400, 'bad_settings']);
  }
  assert.deepEqual(await get(), saved.body.settings, '틀린 요청은 아무것도 바꾸지 않는다');
});

test('조용한 시간: 때가 와도 돌지 않고 끝날 때로 미뤘다가 한 번 돌고, 그다음은 원래 일정대로', async () => {
  clock = utc(2026, 12, 8, 13, 30); // 서울 22:30
  const r = await create({ schedule: { kind: 'interval', minutes: 60 } });
  await advance(60); // 23:30
  assert.equal(routineCalls().length, 0);
  assert.equal((await routine(r.id)).nextRunAt, utc(2026, 12, 8, 23), '다음 날 08:00으로 미룬다');
  assert.equal(await statuses(r.id), '', '미룬 것은 기록하지 않는다');
  await advance(4 * 60); // 03:30에도 그대로
  assert.equal((await routine(r.id)).nextRunAt, utc(2026, 12, 8, 23));
  await advance(5 * 60 + 5); // 08:35: 밀린 것은 한 번만
  await advance(0);
  assert.equal(routineCalls().length, 1);
  assert.equal(await statuses(r.id), 'done');
  assert.equal((await routine(r.id)).nextRunAt, clock + 60 * MIN);
});

test('먼저 말한 횟수는 세지 않는다: 하루에 여러 번 말해도 다음 때에 또 돈다', async () => {
  const r = await create({ schedule: { kind: 'interval', minutes: 15 } });
  for (let i = 0; i < 8; i++) await advance(15);
  assert.equal(routineCalls().length, 8);
  assert.equal(await statuses(r.id), Array(8).fill('done').join(','));
});

test('지금 실행은 조용한 시간을 따르지 않는다', async () => {
  clock = utc(2026, 12, 8, 15); // 서울 자정
  const r = await create({ schedule: daily });
  await api(`/v1/routines/${r.id}/run`, { method: 'POST' });
  await app.routines.idle();
  assert.equal(await statuses(r.id), 'done');
});

/** 이 회원의 비서 기본 살피기 루틴(kv에 적어 둔 것, API에는 보이지 않는다) */
const assistantChecks = (userId: number) =>
  app.db
    .prepare(
      `SELECT id, enabled, quiet, schedule, end_at AS endAt, next_run_at AS nextRunAt FROM routines
       WHERE id IN (SELECT CAST(v AS INTEGER) FROM kv WHERE k = ?) ORDER BY id`,
    )
    .all(`assistant-check:${userId}`) as {
    id: number;
    enabled: number;
    quiet: number;
    schedule: string;
    endAt: number | null;
    nextRunAt: number | null;
  }[];
const myId = async (token = me) => (await api<{ user: { id: number } }>('/v1/me', {}, token)).body.user.id;

test('가입하면 비서의 살피기 루틴이 켜진 채 생기고(목록에는 안 보임), 예시 아침 브리핑은 꺼져 있으며 다시 만들어도 겹치지 않는다', async () => {
  const token = await signup('new@example.invalid');
  const list = async () => (await api<{ routines: Routine[] }>('/v1/routines', {}, token)).body.routines;
  const made = await list();
  assert.deepEqual(
    made.map((r) => [r.botId, r.name, r.kind, r.schedule, r.enabled, r.quiet, r.nextRunAt !== null]),
    [['assistant', '아침 브리핑', 'task', { kind: 'daily', time: '08:00' }, false, true, false]],
  );
  const id = await myId(token);
  assert.deepEqual(
    assistantChecks(id).map((r) => [r.enabled, r.quiet, JSON.parse(r.schedule), r.nextRunAt]),
    [[1, 1, { kind: 'interval', minutes: 15 }, clock + 15 * MIN]],
  );
  seedExampleRoutines(new RoutineStore(app.db, id, SEOUL), clock);
  ensureAssistantChecks(app.db, clock, SEOUL);
  assert.equal((await list()).length, 1);
  assert.equal(assistantChecks(id).length, 1);
});

test('비서의 살피기 루틴: 목록에 안 보이고, 보기·고치기·지우기·지금 실행·기록은 404', async () => {
  const id = await myId();
  ensureAssistantChecks(app.db, clock, SEOUL, id);
  const [hidden] = assistantChecks(id);
  const visible = await create({ schedule: daily });
  for (const path of ['/v1/routines', '/v1/routines?botId=assistant'])
    assert.deepEqual(
      (await api<{ routines: Routine[] }>(path)).body.routines.map((r) => r.id),
      [visible.id],
      path,
    );
  const at = `/v1/routines/${hidden.id}`;
  for (const [method, path] of [
    ['PATCH', at],
    ['DELETE', at],
    ['GET', `${at}/runs`],
    ['POST', `${at}/run`],
    ['POST', `${at}/webhook/secret`],
    ['GET', `${at}/webhook/deliveries`],
  ] as const) {
    const res = await api<{ error: { code: string } }>(path, {
      method,
      body: method === 'PATCH' ? { enabled: false } : undefined,
    });
    assert.deepEqual([res.status, res.body.error.code], [404, 'not_found'], `${method} ${path}`);
  }
  assert.deepEqual(
    assistantChecks(id).map((r) => r.enabled),
    [1],
    '그대로 켜져 있다',
  );
  // 비서에게 보이는 루틴은 따로 10개까지 만들 수 있다(기본 살피기 루틴은 세지 않는다).
  for (let i = 1; i < 10; i++) assert.equal((await create({ schedule: daily })).botId, 'assistant');
});

test('kind=check로 만들거나 바꾸면 400 bad_routine. 예전 다른 봇의 check 루틴은 보이고 고치고 지울 수 있다', async () => {
  const post = await api<{ error: { code: string; message: string } }>('/v1/routines', {
    method: 'POST',
    body: { botId: 'assistant', name: '살피기', instruction: '봐 줘', schedule: daily, kind: 'check' },
  });
  assert.deepEqual([post.status, post.body.error.code], [400, 'bad_routine']);
  assert.match(post.body.error.message, /먼저 살피기는 비서의 기본 동작/);
  const r = await create({ botId: 'researcher', schedule: daily });
  const patch = (body: unknown) =>
    api<{ routine: Routine; error: { code: string } }>(`/v1/routines/${r.id}`, { method: 'PATCH', body });
  const bad = await patch({ kind: 'check' });
  assert.deepEqual([bad.status, bad.body.error.code], [400, 'bad_routine']);
  // 예전에 만들어 둔 다른 봇의 check 루틴
  app.db.prepare("UPDATE routines SET kind = 'check' WHERE id = ?").run(r.id);
  assert.equal((await routine(r.id)).kind, 'check');
  assert.equal((await patch({ name: '새 이름' })).body.routine.kind, 'check');
  assert.equal((await api(`/v1/routines/${r.id}/runs`)).status, 200);
  assert.equal((await patch({ kind: 'task' })).body.routine.kind, 'task');
  assert.equal((await api(`/v1/routines/${r.id}`, { method: 'DELETE' })).status, 200);
});

test('ensureAssistantChecks: 없으면 회원마다 만들고, 꺼졌거나 끝나는 때·한 번 일정이면 기본 간격으로 다시 켜며, 여러 번 불러도 겹치지 않는다', async () => {
  const [a, b] = [await myId(), await myId(other)];
  const users = (app.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  app.db.prepare("DELETE FROM kv WHERE k LIKE 'assistant-check:%'").run();
  assert.equal(
    ensureAssistantChecks(app.db, clock, SEOUL),
    users,
    '루틴을 앞에서 모두 지워서 회원마다 만든다',
  );
  assert.equal(ensureAssistantChecks(app.db, clock, SEOUL), 0, '두 번째는 바꿀 것이 없다');
  assert.deepEqual([assistantChecks(a).length, assistantChecks(b).length], [1, 1]);
  const [ca] = assistantChecks(a);
  const [cb] = assistantChecks(b);
  // a는 꺼지고 끝나는 때가 지났고, b는 켜져 있고 다음 때도 있지만 한 번만 도는 일정이다(돌고 나면 꺼진다).
  app.db
    .prepare('UPDATE routines SET enabled = 0, end_at = ?, next_run_at = NULL WHERE id = ?')
    .run(clock - MIN, ca.id);
  app.db
    .prepare('UPDATE routines SET schedule = ?, next_run_at = ? WHERE id = ?')
    .run(JSON.stringify({ kind: 'once', at: clock + DAY }), clock + DAY, cb.id);
  clock += 5 * MIN;
  assert.equal(ensureAssistantChecks(app.db, clock, SEOUL), 2);
  const [fa] = assistantChecks(a);
  const [fb] = assistantChecks(b);
  assert.deepEqual([fa.id, fa.enabled, fa.endAt, fa.nextRunAt], [ca.id, 1, null, clock + 15 * MIN]);
  assert.deepEqual(
    [fb.id, fb.enabled, JSON.parse(fb.schedule), fb.nextRunAt],
    [cb.id, 1, { kind: 'interval', minutes: 15 }, clock + 15 * MIN],
    '한 번만 도는 일정은 기본 간격으로 바꾼다',
  );
  assert.equal(ensureAssistantChecks(app.db, clock, SEOUL), 0);
  assert.equal(assistantChecks(a).length + assistantChecks(b).length, 2);
});

test('ensureAssistantChecks: 예전 가입 때 만든 손대지 않은 알아서 확인은 기본으로 삼고, 사용자가 만든 비서 check는 그대로 보이고 건드리지 않는다', async () => {
  const id = await myId();
  app.db.prepare("DELETE FROM kv WHERE k LIKE 'assistant-check:%'").run();
  const insert = (name: string, instruction: string, enabled: number, endAt: number | null) =>
    Number(
      app.db
        .prepare(
          `INSERT INTO routines(user_id, bot_id, name, kind, instruction, schedule, quiet, enabled, end_at, next_run_at,
             trigger_kind, created_at, updated_at) VALUES (?, 'assistant', ?, 'check', ?, ?, 1, ?, ?, NULL, 'schedule', ?, ?)`,
        )
        .run(
          id,
          name,
          instruction,
          JSON.stringify({ kind: 'interval', minutes: 30 }),
          enabled,
          endAt,
          clock,
          clock,
        ).lastInsertRowid,
    );
  // 사용자가 행사 끝날 때까지만 돌게 만들고 끝난 비서 check, 예전 설정에서 꺼 둔 기본 알아서 확인
  const custom = insert('행사 소식', '행사 소식 챙겨 줘', 0, clock - MIN);
  const seeded = insert(
    '알아서 확인',
    '새 소식(다른 봇과의 대화, 맡긴 일의 결과, 실패, 기다리는 승인)과 기억을 보고 지금 먼저 알려 줄 일이 있을 때만 짧게 말해 줘. 없으면 조용히 넘어가.',
    0,
    null,
  );
  ensureAssistantChecks(app.db, clock, SEOUL, id);
  assert.deepEqual(
    assistantChecks(id).map((r) => [r.id, r.enabled]),
    [[seeded, 1]],
  );
  const shown = await routine(custom);
  assert.deepEqual(
    [shown.kind, shown.enabled, shown.endAt],
    ['check', false, clock - MIN],
    '그대로 보이고 꺼진 채',
  );
  assert.equal((await api(`/v1/routines/${custom}`, { method: 'DELETE' })).status, 200, '지울 수 있다');
  assert.equal((await api(`/v1/routines/${seeded}`)).status, 404);
});

test('failStale: 서버가 꺼져 running으로 남은 기록은 failed와 사유가 되고, 그 루틴은 다시 돈다', async () => {
  const { db, store } = solo();
  const r = store.create('assistant', check, clock);
  db.prepare("INSERT INTO routine_runs(routine_id, status, created_at) VALUES (?, 'running', 0)").run(r.id);
  let calls = 0;
  const chat = { send: async () => void calls++ } as unknown as ChatService;
  let now = r.nextRunAt as number;
  const s = new RoutineScheduler(db, { timeZone: SEOUL, chat: () => chat, now: () => now });
  await s.tick();
  assert.equal(calls, 0, '남은 running 때문에 건너뛴다');
  s.failStale();
  const stale = store.history(r.id)?.at(-1);
  assert.deepEqual([stale?.status, stale?.note], ['failed', '서버가 다시 시작돼서 끝내지 못했어요.']);
  now = (store.get(r.id)?.nextRunAt as number) + 1;
  await s.tick();
  await s.idle();
  assert.equal(calls, 1);
});

test('만들다 다음 때를 못 정하면(잘못된 시간대) 반쯤 만든 루틴이 남지 않는다', () => {
  const { db, store } = solo('Bad/Zone');
  assert.throws(() => store.create('assistant', check, clock), RangeError);
  assert.deepEqual({ ...db.prepare('SELECT COUNT(*) AS n FROM routines').get() }, { n: 0 });
});

test('하루 자동 실행 상한: 조용히 끝난 실행까지 세어 닿으면 skipped로 넘긴다', async () => {
  const r = await create({ schedule: { kind: 'interval', minutes: 15 }, quiet: true });
  const { id } = (await api<{ user: { id: number } }>('/v1/me')).body.user;
  // 오늘 이미 스스로 돈 실행 99개(조용히 끝나 답 없음)가 있다고 둔다. 실제 시각으로 세므로 지금 시각으로 넣는다.
  const at = Date.now();
  const insert = app.db.prepare(
    "INSERT INTO runs(user_id, bot_id, source, proactive, status, user_message_id, created_at, updated_at) VALUES (?, 'assistant', 'routine', 1, 'done', 0, ?, ?)",
  );
  for (let i = 0; i < 99; i++) insert.run(id, at, at);
  const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 };
  runner.next = () => [{ type: 'done', sessionId: 's', text: '[[조용히]]', model: 'm', costUsd: 0, usage }];
  try {
    await advance(15);
    assert.equal(await statuses(r.id), 'silent', '100번째는 돈다');
    await advance(15);
    assert.equal(await statuses(r.id), 'skipped,silent');
    assert.equal(
      (await history(r.id))[0].note,
      '오늘 자동 실행 상한(100번)에 닿았어요. 조용히 끝난 실행과 check 판단도 세요.',
    );
  } finally {
    runner.next = new FakeRunner().next;
  }
});
