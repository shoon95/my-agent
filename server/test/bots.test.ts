import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppError } from '../src/core/errors.ts';
import { UnknownBotError } from '../src/core/errors.ts';
import { MIGRATIONS, openDb } from '../src/infra/db.ts';
import { BotRegistry } from '../src/modules/bots/registry.ts';
import type { ChatEvent } from '../src/modules/chat/events.ts';
import { ChatService } from '../src/modules/chat/service.ts';
import { Store } from '../src/modules/messages/store.ts';
import { RunStore } from '../src/modules/runs/store.ts';
import { TaskStore } from '../src/modules/tasks/store.ts';
import { FakeRunner } from './fake-runner.ts';

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db, 1);
  const bots = new BotRegistry(db, 1, { mainModel: 'sonnet-x' });
  const tasks = new TaskStore(db, 1);
  const runner = new FakeRunner();
  const chat = new ChatService(store, runner, {
    model: 'sonnet',
    cwd: '/tmp',
    userName: '상훈',
    timezone: 'UTC',
    bots,
    tasks,
    runs: new RunStore(db, 1),
  });
  return { db, store, bots, tasks, runner, chat };
}

test('처음 뜰 때 기본 봇 세 명을 만들고, 다시 떠도 덮어쓰지 않는다', () => {
  const { db, bots } = setup();
  assert.deepEqual(
    bots.list().map((b) => b.id),
    ['assistant', 'researcher', 'developer'],
  );
  assert.equal(bots.get('assistant')?.model, 'sonnet-x');
  bots.update('researcher', { title: '바꾼 역할' });
  const again = new BotRegistry(db, 1);
  assert.equal(again.get('researcher')?.title, '바꾼 역할');
});

test('봇을 만들고 고친다. 잘못된 도구·id·빈 칸은 거절한다', () => {
  const { bots } = setup();
  const b = bots.create({
    name: 'Shopper',
    title: '쇼핑',
    description: '상품을 비교한다',
    tools: [{ name: 'WebSearch', level: 'always' }],
  });
  assert.equal(b.id, 'shopper');
  assert.equal(b.builtin, false);
  assert.deepEqual(
    bots.update('shopper', {
      tools: [
        { name: 'WebFetch', level: 'always' },
        { name: 'WebFetch', level: 'block' },
      ],
    }).tools,
    [{ name: 'WebFetch', level: 'block' }],
  );
  assert.throws(
    () => bots.create({ name: 'x', title: 't', description: 'd', tools: [{ name: 'Bash', level: 'ask' }] }),
    (e: AppError) => e.code === 'bad_tools',
  );
  assert.throws(
    () => bots.update('shopper', { tools: ['WebFetch'] as unknown as [] }),
    (e: AppError) => e.code === 'bad_tools',
  );
  assert.throws(() => bots.create({ name: 'Shopper', title: 't', description: 'd' }), /같은 id/);
  assert.throws(() => bots.create({ id: 'BAD ID', name: 'n', title: 't', description: 'd' }), /id는/);
  assert.throws(() => bots.create({ name: 'n', title: '', description: 'd' }), /title/);
  assert.throws(() => bots.update('nope', {}), /없는 봇/);
});

test('기본 단계: 읽기·웹 도구는 always, 쓰기 도구는 ask. floor보다 느슨하면 below_floor', () => {
  const { bots } = setup();
  assert.deepEqual(
    bots.get('developer')?.tools.filter((g) => g.level !== 'always'),
    [
      { name: 'Write', level: 'ask' },
      { name: 'Edit', level: 'ask' },
    ],
  );
  assert.deepEqual(bots.create({ name: 'Plain', title: 't', description: 'd' }).tools, [
    { name: 'WebSearch', level: 'always' },
    { name: 'WebFetch', level: 'always' },
  ]);
  assert.throws(
    () => bots.update('developer', { tools: [{ name: 'Write', level: 'always' }] }),
    (e: AppError) =>
      e.kind === 'invalid' && e.code === 'below_floor' && /review보다 느슨하게/.test(e.message),
  );
  assert.equal(
    bots.update('developer', { tools: [{ name: 'Write', level: 'review' }] }).tools[0].level,
    'review',
  );
  // 루틴 도구도 같은 표를 따른다: 보기·만들기는 review, 지우기는 ask보다 느슨하게 둘 수 없고 block은 된다.
  const list = 'mcp__routines__routine_list';
  for (const [name, level, floor] of [
    [list, 'always', 'review'],
    ['mcp__routines__routine_create', 'always', 'review'],
    ['mcp__routines__routine_delete', 'review', 'ask'],
  ] as const) {
    assert.throws(
      () => bots.update('researcher', { tools: [{ name, level }] }),
      (e: AppError) => e.code === 'below_floor' && e.message.includes(`${floor}보다 느슨하게`),
    );
  }
  assert.deepEqual(bots.update('researcher', { tools: [{ name: list, level: 'block' }] }).tools, [
    { name: list, level: 'block' },
  ]);
});

test('예전 DB의 도구 이름 목록은 기본 단계를 붙인 목록으로 바뀐다', () => {
  const db = openDb(':memory:', MIGRATIONS.slice(0, 6));
  db.prepare(
    `INSERT INTO bots(user_id, id, name, title, description, system_prompt, tools, model, builtin, created_at, updated_at)
     VALUES (1, 'old', 'n', 't', 'd', 's', '["WebSearch","Write"]', 'm', 0, 0, 0)`,
  ).run();
  db.exec(MIGRATIONS[6]);
  assert.deepEqual(new BotRegistry(db, 1).get('old')?.tools, [
    { name: 'WebSearch', level: 'always' },
    { name: 'Write', level: 'ask' },
  ]);
});

test('비서만 다른 봇에게 위임하고, 위임 대상은 설명·도구·모델을 그대로 받는다', () => {
  const { bots } = setup();
  const d = bots.delegates('assistant');
  assert.deepEqual(Object.keys(d), ['researcher', 'developer']);
  assert.match(d.researcher.description, /^조사:/);
  assert.equal(d.developer.model, 'opus');
  assert.deepEqual(d.developer.grants, bots.get('developer')?.tools);
  assert.deepEqual(bots.delegates('researcher'), {});
});

test('봇마다 대화 스레드와 세션이 따로고, 봇의 모델·도구·프롬프트로 실행한다', async () => {
  const { store, bots, runner, chat } = setup();
  await chat.send('비서야', undefined, 'assistant');
  await chat.send('조사해 줘', undefined, 'researcher');
  await chat.send('또', undefined, 'researcher');
  assert.equal(store.listMessages('assistant').length, 2);
  assert.equal(store.listMessages('researcher').length, 4);
  assert.equal(runner.calls[2].resume, 's-2');
  assert.equal(runner.calls[1].model, 'sonnet');
  assert.deepEqual(runner.calls[1].grants, bots.get('researcher')?.tools);
  assert.match(runner.calls[1].prompt, /너의 이름과 역할: 리서처/);
  assert.deepEqual(runner.calls[1].agents, {});
  assert.deepEqual(Object.keys(runner.calls[0].agents ?? {}), ['researcher', 'developer']);
  assert.throws(() => chat.send('x', undefined, 'nope'), UnknownBotError);
});

test('위임을 할 일로 기록하고, 결과가 오면 done·failed로 바꾼다', async () => {
  const { tasks, runner, chat } = setup();
  runner.next = () => [
    { type: 'delegate', toolUseId: 't1', bot: 'researcher', title: '항공권 비교', prompt: '서울-도쿄' },
    { type: 'delegate', toolUseId: 't2', bot: 'developer', title: '스크립트', prompt: '...' },
    { type: 'delegate_done', toolUseId: 't1', ok: true, result: '최저가 12만원' },
    { type: 'delegate_done', toolUseId: 't2', ok: false, result: '실패' },
    {
      type: 'done',
      sessionId: 's',
      text: '정리했어요',
      model: 'm',
      costUsd: 0,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    },
  ];
  const events: ChatEvent[] = [];
  await chat.send('도쿄 항공권 알아봐', (e) => events.push(e));
  const list = tasks.list();
  assert.deepEqual(
    list.map((t) => [t.botId, t.fromBotId, t.title, t.status, t.result]),
    [
      ['developer', 'assistant', '스크립트', 'failed', '실패'],
      ['researcher', 'assistant', '항공권 비교', 'done', '최저가 12만원'],
    ],
  );
  assert.equal(events.filter((e) => e.type === 'task').length, 4);
});

test('결과가 오지 않은 위임과 서버 재시작 때 남은 일은 실패로 닫는다', async () => {
  const { db, tasks, runner, chat } = setup();
  runner.next = () => [{ type: 'delegate', toolUseId: 't1', bot: 'researcher', title: 'a', prompt: 'b' }];
  await chat.send('x');
  assert.equal(tasks.list()[0].status, 'failed');
  tasks.start('researcher', 'assistant', '남은 일', '');
  assert.equal(new TaskStore(db, 1).failStale(), 1);
  assert.equal(tasks.list({ status: 'running' }).length, 0);
});

test('바뀐 이름·기억은 대화를 이어 가도 다음 메시지부터 바로 반영된다', async () => {
  const { bots, runner, chat } = setup();
  await chat.send('안녕');
  bots.update('assistant', { name: '자비스' });
  await chat.send('너 이름이 뭐야?');
  // 두 번째는 세션을 이어 가므로 시스템 프롬프트는 SDK가 무시한다. 이름은 메시지 앞 <맥락>으로 간다.
  assert.equal(runner.calls[1].resume, 's-1');
  assert.match(runner.calls[1].prompt, /^<맥락>\n너의 이름: 자비스/);
  assert.match(runner.calls[1].prompt, /\n\n너 이름이 뭐야\?$/);
  assert.doesNotMatch(runner.calls[1].systemPrompt, /자비스/);
});

test('문자열 칸에 다른 값이 오거나 tools가 null이면 400으로 거절한다', () => {
  const { bots } = setup();
  assert.throws(() => bots.update('researcher', { title: 123 as unknown as string }), /문자열/);
  assert.throws(
    () => bots.create({ id: 123 as unknown as string, name: 'n', title: 't', description: 'd' }),
    /문자열/,
  );
  assert.throws(() => bots.update('researcher', { tools: null as unknown as [] }), /목록/);
  assert.throws(() => bots.create(null as unknown as { name: string }), /객체/);
});

test('위임이 끝나기 전에 오류가 나면 할 일 실패를 error보다 먼저 알린다', async () => {
  const { runner, chat } = setup();
  runner.next = () => [
    { type: 'delegate', toolUseId: 't1', bot: 'researcher', title: 'a', prompt: 'b' },
    { type: 'error', message: '한도 초과' },
  ];
  const events: ChatEvent[] = [];
  await chat.send('x', (e) => events.push(e));
  const types = events.map((e) => (e.type === 'task' ? `task:${e.task.status}` : e.type));
  assert.deepEqual(types, ['user', 'run', 'run', 'task:running', 'task:failed', 'error', 'run']);
});
