import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { AVAILABLE_TOOLS, type Bot, type ToolOption } from '../src/modules/bots/registry.ts';
import type { Routine } from '../src/modules/routines/store.ts';
import { FakeRunner } from './fake-runner.ts';

const SIGNUP = 'signup-code-123456';
const MIN = 60_000;
let clock = Date.UTC(2026, 11, 8);
const app = createApp(
  { ...loadConfig({ SIGNUP_CODE: SIGNUP, TZ_NAME: 'UTC' }), dataDir: ':memory:' },
  openDb(':memory:'),
  new FakeRunner(),
  { now: () => clock },
);
let base = '';
let me = '';
let other = '';

async function signup(email: string, device = '폰'): Promise<string> {
  const r = await fetch(`${base}/v1/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password-1', signupCode: SIGNUP, device }),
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

type Cloned = { bot: Bot; routinesCopied: number; error?: { code: string } };
const clone = (id: string, body: unknown = {}, token = me) =>
  api<Cloned>(`/v1/bots/${id}/clone`, { method: 'POST', body }, token);
const routines = async (botId: string) =>
  (await api<{ routines: Routine[] }>(`/v1/routines?botId=${botId}`)).body.routines;
const addRoutine = (botId: string, schedule: unknown = { kind: 'daily', time: '09:00' }) =>
  api('/v1/routines', { method: 'POST', body: { botId, name: '소식', instruction: '찾아 줘', schedule } });
const botIds = async () => (await api<{ bots: Bot[] }>('/v1/bots')).body.bots.map((b) => b.id);

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  me = await signup('me@example.invalid');
  other = await signup('other@example.invalid');
});

beforeEach(() => {
  app.db.exec('DELETE FROM routines; DELETE FROM bots WHERE builtin = 0; DELETE FROM messages');
});

after(() => {
  app.server.close();
  app.server.closeAllConnections();
});

test('bot-options: 도구는 AVAILABLE_TOOLS 순서로 한국어 이름·설명과 기본 단계·floor를, 모델은 세 가지를 준다', async () => {
  const { status, body } = await api<{ tools: ToolOption[]; models: { id: string }[] }>('/v1/bot-options');
  assert.equal(status, 200);
  assert.deepEqual(
    body.tools.map((t) => t.name),
    AVAILABLE_TOOLS,
  );
  for (const t of body.tools) assert.ok(t.label && t.summary && !/^[A-Za-z_]+$/.test(t.label), t.name);
  const pick = (name: string) => body.tools.find((t) => t.name === name);
  assert.equal(pick('mcp__asks__ask_user')?.defaultFor, 'all');
  for (const name of ['job_start', 'job_list', 'job_status']) {
    assert.deepEqual(pick(`mcp__jobs__${name}`)?.defaultFor, ['developer']);
  }
  assert.deepEqual(pick('WebSearch'), {
    name: 'WebSearch',
    label: '웹 검색',
    summary: '웹에서 자료를 찾아요',
    default: 'always',
    floor: 'always',
  });
  assert.deepEqual([pick('Write')?.default, pick('Write')?.floor], ['ask', 'review']);
  assert.deepEqual(
    [pick('mcp__routines__routine_list')?.floor, pick('mcp__routines__routine_create')?.floor],
    ['review', 'review'],
  );
  assert.deepEqual(
    body.models.map((m) => m.id),
    ['haiku', 'sonnet', 'opus'],
  );
  assert.equal((await api('/v1/bot-options', {}, 'nope')).status, 401);
});

test('복제: 설정을 그대로 가져오고, 이름이 없으면 "사본", id가 겹치면 -2를 붙인다', async () => {
  const researcher = (await api<{ bots: Bot[] }>('/v1/bots')).body.bots.find((b) => b.id === 'researcher');
  const a = await clone('researcher');
  assert.equal(a.status, 200);
  assert.equal(a.body.bot.name, '리서처 사본');
  assert.equal(a.body.bot.builtin, false);
  const pick = ({ title, description, systemPrompt, tools, model }: Bot) => ({
    title,
    description,
    systemPrompt,
    tools,
    model,
  });
  assert.deepEqual(pick(a.body.bot), pick(researcher as Bot));
  // 한글 이름은 시각으로 id를 만들어서 같은 때 두 번 복제하면 겹친다
  const b = await clone('researcher');
  assert.equal(b.body.bot.id, `${a.body.bot.id}-2`);
  const named = await clone('researcher', { name: '  Web Scout  ' });
  assert.deepEqual([named.body.bot.id, named.body.bot.name], ['web-scout', 'Web Scout']);
  assert.equal((await clone('researcher', { name: 'Web Scout' })).body.bot.id, 'web-scout-2');
  const long = await clone('researcher', { name: 'x'.repeat(60) });
  assert.equal((await clone('researcher', { name: 'x'.repeat(60) })).body.bot.id, `${long.body.bot.id}-2`);
  assert.equal((await clone('researcher', { name: 3 })).body.error?.code, 'bad_field');
});

test('복제: 루틴은 꺼진 채로 복사하고, 지난 once는 건너뛰며, 대화·기억은 가져오지 않는다', async () => {
  const user = app.accounts.user(1);
  assert.ok(user);
  const s = app.scope(user);
  s.store.addMessage('user', '리서처와 나눈 대화', 'researcher');
  s.memory.apply([{ op: 'add', content: '테스트 사실', category: 'other' }], new Set());
  const memories = s.memory.list().length;
  await addRoutine('researcher');
  await addRoutine('researcher', { kind: 'once', at: clock + MIN });
  clock += 2 * MIN;
  const c = await clone('researcher');
  assert.equal(c.body.routinesCopied, 1);
  const [copy] = await routines(c.body.bot.id);
  assert.deepEqual(
    [copy.name, copy.enabled, copy.nextRunAt, copy.schedule],
    ['소식', false, null, { kind: 'daily', time: '09:00' }],
  );
  assert.equal((await routines('researcher'))[0].enabled, true, '원래 루틴은 그대로');
  const msgs = s.store.listMessages(c.body.bot.id);
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].text, /리서처 봇을 복제해.*1개는 꺼 둔 채로/);
  assert.equal(s.memory.list().length, memories);
});

test('복제: 루틴 상한에 걸리면 넣을 수 있는 만큼만 넣고 복제는 성공한다', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await addRoutine('researcher')).status, 200);
  for (let i = 0; i < 6; i++) assert.equal((await addRoutine('assistant')).status, 200);
  // 회원 전체 20개 중 16개를 써서 4개만 들어간다
  const a = await clone('researcher');
  assert.deepEqual([a.status, a.body.routinesCopied], [200, 4]);
  assert.equal((await routines(a.body.bot.id)).length, 4);
  const b = await clone('researcher');
  assert.deepEqual([b.status, b.body.routinesCopied], [200, 0]);
});

test('복제: 없는 봇·다른 회원의 봇은 404, 중간에 실패하면 봇도 루틴도 남지 않는다', async () => {
  assert.equal((await clone('nope')).status, 404);
  await api('/v1/bots', {
    method: 'POST',
    body: { name: 'Mailer', title: '메일', description: '메일 정리' },
  });
  const stolen = await clone('mailer', {}, other);
  assert.deepEqual([stolen.status, stolen.body.error?.code], [404, 'not_found']);
  assert.equal((await api<{ bots: Bot[] }>('/v1/bots', {}, other)).body.bots.length, 3);

  await addRoutine('researcher');
  const user = app.accounts.user(1);
  assert.ok(user);
  const store = app.scope(user).store;
  const before = await botIds();
  store.addMessage = () => {
    throw new Error('저장 실패');
  };
  try {
    assert.equal((await clone('researcher')).status, 500);
  } finally {
    delete (store as Partial<typeof store>).addMessage;
  }
  assert.deepEqual(await botIds(), before);
  assert.equal((await api<{ routines: Routine[] }>('/v1/routines')).body.routines.length, 1);
});

test('me: 요청한 기기의 세션에만 current가 true이고, 세션 키는 내보내지 않는다', async () => {
  const login = await fetch(`${base}/v1/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'me@example.invalid', password: 'password-1', device: '태블릿' }),
  });
  const tablet = ((await login.json()) as { token: string }).token;
  type Me = { sessions: Record<string, unknown>[] };
  const current = async (token: string) =>
    (await api<Me>('/v1/me', {}, token)).body.sessions.map((s) => `${s.device}:${s.current}`).sort();
  assert.deepEqual(await current(me), ['태블릿:false', '폰:true']);
  assert.deepEqual(await current(tablet), ['태블릿:true', '폰:false']);
  const { sessions } = (await api<Me>('/v1/me', {}, tablet)).body;
  assert.deepEqual(Object.keys(sessions[0]).sort(), ['createdAt', 'current', 'device', 'lastUsedAt']);
});
