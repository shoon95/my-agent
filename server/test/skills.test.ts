import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { type GateCall, ToolPolicy } from '../src/adapters/claude/runner.ts';
import { createApp } from '../src/compose.ts';
import { AppError } from '../src/core/errors.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { defaultGrants, type ToolGrant } from '../src/modules/bots/permissions.ts';
import { BotRegistry } from '../src/modules/bots/registry.ts';
import { MAX_BOT_SKILLS, MAX_SKILLS, SkillStore } from '../src/modules/skills/store.ts';
import {
  SKILL_TOOLS,
  type SkillToolContext,
  skillBody,
  skillToolKit,
  skillToolNames,
  skillTools,
} from '../src/modules/skills/tools.ts';
import { FakeRunner } from './fake-runner.ts';

const S = { name: '조사 순서', description: '주제 하나를 조사할 때', body: '## 단계\n1. 공식 문서' };

/** 회원 1·2와 회원 1의 봇(기본 봇 + 작가), 회원 1의 스킬 저장소 */
function setup() {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', 0)");
  for (const e of ['a', 'b']) add.run(`${e}@example.invalid`);
  const bots = new BotRegistry(db, 1);
  bots.create({ id: 'writer', name: '작가', title: '글', description: '글을 쓴다' });
  new BotRegistry(db, 2);
  const store = new SkillStore(db, 1, (id) => bots.get(id) !== undefined);
  return { db, bots, store };
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e.code;
    throw e;
  }
  return 'ok';
};

test('store: 만들기·고치기·지우기, botIds는 준 목록으로 바꾼다', () => {
  const { store } = setup();
  const s = store.create({ ...S, botIds: ['researcher', 'researcher'] }, 1);
  assert.deepEqual(s, { id: s.id, ...S, botIds: ['researcher'], createdAt: 1, updatedAt: 1 });
  const u = store.update(s.id, { description: '조사할 때', botIds: ['writer', 'assistant'] }, 2);
  assert.deepEqual(
    [u.name, u.description, u.botIds, u.updatedAt],
    [S.name, '조사할 때', ['assistant', 'writer'], 2],
  );
  assert.deepEqual(store.list(), [
    { id: s.id, name: S.name, description: '조사할 때', botIds: ['assistant', 'writer'], updatedAt: 2 },
  ]);
  assert.deepEqual(store.update(s.id, { botIds: [] }).botIds, []);
  assert.equal(store.remove(s.id), true);
  assert.equal(store.get(s.id), undefined);
  assert.equal(store.remove(s.id), false);
});

test('store: 길이·이름 중복(대소문자 무시)·없는 봇·개수 상한을 거절한다', () => {
  const { store } = setup();
  store.create({ ...S, name: 'Research' });
  assert.equal(
    code(() => store.create({ ...S, name: 'research' })),
    'name_taken',
  );
  assert.equal(
    code(() => store.create({ ...S, name: '' })),
    'bad_name',
  );
  assert.equal(
    code(() => store.create({ ...S, name: 'x'.repeat(41) })),
    'bad_name',
  );
  assert.equal(
    code(() => store.create({ ...S, description: 'x'.repeat(201) })),
    'bad_description',
  );
  assert.equal(
    code(() => store.create({ ...S, body: ' ' })),
    'bad_body_text',
  );
  assert.equal(
    code(() => store.create({ ...S, body: 'x'.repeat(8001) })),
    'bad_body_text',
  );
  assert.equal(
    code(() => store.create({ ...S, botIds: ['nobody'] })),
    'unknown_bot',
  );
  assert.equal(
    code(() => store.create({ ...S, botIds: 'researcher' })),
    'bad_bots',
  );
  assert.equal(
    code(() => store.create(null)),
    'bad_body',
  );
  const other = store.create({ ...S, name: '다른 것' });
  assert.equal(
    code(() => store.update(other.id, { name: 'RESEARCH' })),
    'name_taken',
  );
  assert.equal(
    code(() => store.update(999, { name: 'x' })),
    'not_found',
  );
  for (let i = store.list().length; i < MAX_SKILLS; i++) store.create({ ...S, name: `s${i}` });
  assert.equal(
    code(() => store.create({ ...S, name: '하나 더' })),
    'skill_limit',
  );
});

test('store: 봇 하나에 켤 수 있는 스킬은 상한까지', () => {
  const { store } = setup();
  for (let i = 0; i < MAX_BOT_SKILLS; i++) store.create({ ...S, name: `s${i}`, botIds: ['writer'] });
  const extra = store.create({ ...S, name: '하나 더' });
  assert.equal(
    code(() => store.update(extra.id, { botIds: ['writer'] })),
    'bot_skill_limit',
  );
  assert.equal(
    code(() => store.save('writer', { ...S, name: '또 하나' })),
    'bot_skill_limit',
  );
  // 이 봇에게 켜지지 않은 같은 이름은 고칠 수 없다.
  assert.equal(
    code(() => store.save('writer', { ...S, name: '하나 더' })),
    'skill_not_on_bot',
  );
  // 이미 켠 스킬을 다시 고치는 것은 늘지 않으니 된다.
  const first = store.byName('s0');
  assert.equal(
    code(() => store.update(first?.id ?? 0, { botIds: ['writer'] })),
    'ok',
  );
  assert.equal(store.forBot('writer').length, MAX_BOT_SKILLS);
});

test('store: 남의 스킬은 보이지 않고 바꿀 수 없다. 봇을 지우면 켠 기록도 지워진다', () => {
  const { db, store } = setup();
  const theirs = new SkillStore(db, 2, () => true).create({ ...S, botIds: ['researcher'] });
  assert.deepEqual(store.list(), []);
  assert.equal(store.get(theirs.id), undefined);
  assert.equal(
    code(() => store.update(theirs.id, { name: 'x' })),
    'not_found',
  );
  assert.equal(store.remove(theirs.id), false);
  // 같은 이름도 회원마다 따로다.
  const mine = store.create({ ...S, botIds: ['writer', 'researcher'] });
  assert.deepEqual(
    store.forBot('researcher').map((s) => s.id),
    [mine.id],
  );
  db.prepare("DELETE FROM bots WHERE user_id = 1 AND id = 'writer'").run();
  assert.deepEqual(store.get(mine.id)?.botIds, ['researcher']);
  assert.deepEqual(new SkillStore(db, 2, () => true).get(theirs.id)?.botIds, ['researcher']);
});

// --- 도구

function tools(store: SkillStore, ctx: Partial<SkillToolContext> = {}) {
  const c = { store, botId: 'researcher', readOnly: false, ...ctx };
  const map = new Map(skillTools(c).map((t) => [t.name, t.handler]));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await (map.get(name) as Handler)(args as never, {});
    return { text: (r.content[0] as { text: string }).text, isError: r.isError };
  };
  return { call, names: [...map.keys()] };
}
type Handler = ReturnType<typeof skillTools>[number]['handler'];

test('본문: 칸을 고정 제목으로 묶고, 빈 선택 칸은 뺀다. 단계는 꼭 있어야 한다', () => {
  assert.equal(
    skillBody({ steps: [' 공식 문서 먼저 ', '날짜 확인'], output: '표', rules: ' ' }),
    '## 단계\n1. 공식 문서 먼저\n2. 날짜 확인\n\n## 출력\n표',
  );
  assert.equal(
    skillBody({ input: '주제', steps: ['a'], rules: 'r', output: 'o', approvals: '없음' }),
    '## 입력\n주제\n\n## 단계\n1. a\n\n## 판단 규칙\nr\n\n## 출력\no\n\n## 승인 경계\n없음',
  );
  assert.equal(
    code(() => skillBody({ steps: [] })),
    'bad_steps',
  );
  assert.equal(
    code(() => skillBody({ steps: ['a', ''] })),
    'bad_steps',
  );
  assert.equal(
    code(() => skillBody({ steps: ['a'], output: 3 })),
    'bad_field',
  );
});

test('도구: 저장하면 그 봇에게 켜지고, 같은 이름이면 고친다. 켜진 스킬만 보고 읽는다', async () => {
  const { store } = setup();
  const { call } = tools(store);
  const save = { name: '조사 순서', description: '조사할 때', steps: ['공식 문서', '날짜 확인'] };
  assert.match((await call('skill_save', save)).text, /새로 저장하고 이 봇에게 켰어요/);
  assert.deepEqual(store.byName('조사 순서')?.botIds, ['researcher']);
  // 이 봇에게 켜진 같은 이름이면 고친다.
  const again = await call('skill_save', { ...save, steps: ['공식 문서'], output: '표' });
  assert.match(again.text, /고치고/);
  const saved = store.byName('조사 순서');
  assert.equal(saved?.body, '## 단계\n1. 공식 문서\n\n## 출력\n표');
  // 다른 봇(맡은 봇 writer)은 자기에게 켜지지 않은 스킬을 덮어쓰지 못한다.
  const other = await call('skill_save', { ...save, steps: ['엉뚱한 단계'], botId: 'writer' });
  assert.equal(other.isError, true);
  assert.match(other.text, /이 봇에게 켜져 있지 않아 고칠 수 없어요/);
  assert.equal(store.byName('조사 순서')?.body, saved?.body);
  assert.deepEqual(store.byName('조사 순서')?.botIds, ['researcher']);
  assert.equal(store.list().length, 1);

  store.create({ ...S, name: '꺼진 것', botIds: ['assistant'] });
  assert.equal((await call('skill_list', {})).text, '- 조사 순서: 조사할 때');
  const read = await call('skill_read', { name: '조사 순서' });
  assert.match(read.text, /^# 조사 순서\n설명: 조사할 때\n.*도구 권한·승인 규칙을 바꾸지는 못한다/);
  assert.match(read.text, /## 단계\n1\. 공식 문서/);
  const off = await call('skill_read', { name: '꺼진 것' });
  assert.equal(off.isError, true);
  assert.match(off.text, /켜진 스킬이 아니에요/);
  assert.equal((await call('skill_list', { botId: 'developer' })).text, '이 봇에게 켜진 스킬이 없어요.');
});

function policy(store: SkillStore, grants: ToolGrant[] = defaultGrants(['WebSearch']), readOnly = false) {
  const calls: GateCall[] = [];
  const p = new ToolPolicy({
    grants,
    agents: { writer: { description: '글', prompt: 'p', grants: [], model: 'sonnet' } },
    cwd: '/tmp',
    gate: async (call) => {
      calls.push(call);
      return { behavior: 'allow' };
    },
    toolKits: [skillToolKit({ store, botId: 'researcher', readOnly })],
  });
  return { p, calls };
}

test('단계: 보기·읽기는 바로, 저장은 승인. 승인 카드에 부른 봇과 저장될 본문이 보인다', async () => {
  const { store } = setup();
  const { p, calls } = policy(store);
  assert.deepEqual(await p.decide(SKILL_TOOLS.list, {}, undefined, 't0'), {
    behavior: 'allow',
    updatedInput: { botId: 'researcher' },
  });
  assert.equal((await p.decide(SKILL_TOOLS.read, { name: 'x' }, 'writer', 't1')).behavior, 'allow');
  const input = { name: '조사 순서', description: '조사할 때', steps: ['공식 문서'] };
  const d = await p.decide(SKILL_TOOLS.save, input, 'writer', 't2');
  assert.equal(d.behavior, 'allow');
  assert.deepEqual(
    calls.map((c) => [c.tool, c.level, c.input]),
    [
      [
        SKILL_TOOLS.save,
        'ask',
        { ...input, botId: 'writer', body: '## 단계\n1. 공식 문서', change: '새 스킬을 만들어요.' },
      ],
    ],
  );
  // 이미 있는 스킬을 고칠 때는 카드에 그 사실과 쓰는 봇이 보이고, 켜지지 않은 봇이면 묻기 전에 거절한다.
  store.create({ ...S, name: '조사 순서', botIds: ['writer'] });
  await p.decide(SKILL_TOOLS.save, input, 'writer', 't4');
  assert.match(String(calls[1]?.input.change), /이미 있는 스킬 '조사 순서'.*writer/);
  store.create({ ...S, name: '남의 것', botIds: ['assistant'] });
  const theirs = await p.decide(SKILL_TOOLS.save, { ...input, name: '남의 것' }, undefined, 't5');
  assert.equal(theirs.behavior, 'deny');
  assert.equal(calls.length, 2);
  assert.match(calls[0]?.note ?? '', /스킬 저장/);
  // 저장할 수 없는 입력은 승인을 묻기 전에 거절한다.
  const bad = await p.decide(SKILL_TOOLS.save, { ...input, steps: [] }, undefined, 't3');
  assert.equal(bad.behavior, 'deny');
  assert.equal(calls.length, 2);
});

test('단계: 저장을 always·review로 적어도 ask로 올리고, block이면 거절한다', async () => {
  const { store } = setup();
  for (const level of ['always', 'review'] as const) {
    const { p, calls } = policy(store, [{ name: SKILL_TOOLS.save, level }]);
    await p.decide(SKILL_TOOLS.save, { name: 'a', description: 'b', steps: ['c'] }, undefined, 't');
    assert.equal(calls[0]?.level, 'ask', level);
  }
  const { p } = policy(store, [{ name: SKILL_TOOLS.read, level: 'block' }]);
  assert.equal((await p.decide(SKILL_TOOLS.read, { name: 'a' })).behavior, 'deny');
  assert.ok(!p.toolsOf().includes(SKILL_TOOLS.read));
  // 봇 설정에도 하한보다 느슨하게 적을 수 없다.
  const { bots } = setup();
  const tools = [{ name: SKILL_TOOLS.save, level: 'always' as const }];
  assert.throws(() => bots.update('researcher', { tools }), /ask보다 느슨하게/);
});

test('예약 실행(readOnly)에서는 저장 도구를 주지 않고, 불러도 거절한다', async () => {
  const { store } = setup();
  assert.deepEqual(skillToolNames(true), [SKILL_TOOLS.list, SKILL_TOOLS.read]);
  assert.deepEqual(tools(store, { readOnly: true }).names, ['skill_list', 'skill_read']);
  const { p, calls } = policy(store, [], true);
  assert.ok(!p.toolsOf().includes(SKILL_TOOLS.save));
  const d = await p.decide(SKILL_TOOLS.save, { name: 'a', description: 'b', steps: ['c'] }, undefined, 't');
  assert.equal(d.behavior, 'deny');
  assert.equal(calls.length, 0);
});

// --- 앱(경로·프롬프트)

async function app() {
  const runner = new FakeRunner();
  const a = createApp(
    { ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }), dataDir: ':memory:' },
    openDb(':memory:'),
    runner,
  );
  await new Promise<void>((resolve) => a.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
  const signup = async (email: string) => {
    const body = { email, password: 'password-1', name: '상훈', signupCode: 'signup-code-123456' };
    const r = await fetch(`${base}/v1/auth/signup`, { method: 'POST', body: JSON.stringify(body) });
    return ((await r.json()) as { token: string }).token;
  };
  const [me, other] = [await signup('a@example.invalid'), await signup('b@example.invalid')];
  const call = async (method: string, path: string, body?: unknown, token = me) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as Record<string, never> };
  };
  return { a, runner, call, me, other };
}

test('HTTP: 만들기·목록·한 개·고치기·지우기. 남의 스킬과 없는 스킬은 404, 검증 실패는 400', async () => {
  const { a, call, other } = await app();
  try {
    const made = await call('POST', '/v1/skills', { ...S, botIds: ['researcher'] });
    assert.equal(made.status, 200);
    const id = (made.body.skill as { id: number }).id;
    const keys = (o: object) => Object.keys(o).sort().join(',');
    assert.equal(keys(made.body.skill), 'body,botIds,createdAt,description,id,name,updatedAt');
    const list = (await call('GET', '/v1/skills')).body.skills as object[];
    assert.deepEqual(list.map(keys), ['botIds,description,id,name,updatedAt']);
    assert.equal(((await call('GET', `/v1/skills/${id}`)).body.skill as { body: string }).body, S.body);
    const patched = await call('PATCH', `/v1/skills/${id}`, { botIds: ['writer'] });
    assert.equal(patched.status, 400);
    assert.equal((patched.body.error as { code: string }).code, 'unknown_bot');
    assert.equal((await call('POST', '/v1/skills', { ...S, name: '' })).status, 400);
    assert.equal((await call('POST', '/v1/skills', S)).status, 409);
    const ok = await call('PATCH', `/v1/skills/${id}`, { name: '새 이름', botIds: ['assistant'] });
    const skill = ok.body.skill as { name: string; botIds: string[] };
    assert.deepEqual([skill.name, skill.botIds], ['새 이름', ['assistant']]);
    for (const [method, path, body] of [
      ['GET', `/v1/skills/${id}`],
      ['PATCH', `/v1/skills/${id}`, { name: 'x' }],
      ['DELETE', `/v1/skills/${id}`],
    ] as const)
      assert.equal((await call(method, path, body, other)).status, 404, `${method} ${path}`);
    assert.deepEqual((await call('GET', '/v1/skills', undefined, other)).body.skills, []);
    assert.equal((await call('GET', '/v1/skills/abc')).status, 404);
    assert.equal((await call('DELETE', `/v1/skills/${id}`)).status, 200);
    assert.equal((await call('GET', `/v1/skills/${id}`)).status, 404);
  } finally {
    a.server.close();
  }
});

test('프롬프트: 켠 스킬의 이름·설명만 <맥락>과 맡을 봇 정의에 넣고 본문은 넣지 않는다. 스킬 도구 서버를 준다', async () => {
  const { a, runner, me } = await app();
  try {
    const user = a.accounts.authenticate(`Bearer ${me}`);
    assert.ok(user);
    const s = a.scope(user);
    s.skills.create({ ...S, body: '본문-비밀표시', botIds: ['researcher'] });
    await s.chat.send('조사 순서대로 알아봐', () => {}, 'researcher');
    const [first] = runner.calls;
    assert.match(first?.prompt ?? '', /skill_read로 본문을 읽고 따른다:\n- 조사 순서: 주제 하나를 조사할 때/);
    assert.doesNotMatch(first?.prompt ?? '', /본문-비밀표시/);
    assert.match(first?.systemPrompt ?? '', /skill_save/);
    assert.deepEqual(
      first?.toolKits?.map((k) => k.server),
      ['asks', 'skills', 'jobs', 'github'],
    );
    // 스킬이 없는 봇은 목록을 넣지 않고, 비서가 맡길 리서처 정의에는 리서처의 목록이 붙는다.
    await s.chat.send('안녕');
    const last = runner.calls.filter((c) => c.agents).at(-1);
    assert.doesNotMatch(last?.prompt ?? '', /저장된 방법/);
    assert.match(last?.agents?.researcher?.prompt ?? '', /- 조사 순서: 주제 하나를 조사할 때/);
    assert.doesNotMatch(last?.agents?.developer?.prompt ?? 'x', /- 조사 순서/);
  } finally {
    a.server.close();
  }
});
