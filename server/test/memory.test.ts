import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/infra/db.ts';
import { ChatService } from '../src/modules/chat/service.ts';
import { MemoryService, parseOps } from '../src/modules/memory/service.ts';
import { Store } from '../src/modules/messages/store.ts';
import { RunStore } from '../src/modules/runs/store.ts';
import { FakeRunner } from './fake-runner.ts';

function setup(replyText: string) {
  const db = openDb(':memory:');
  const store = new Store(db, 1);
  const runner = new FakeRunner();
  runner.next = () => [
    {
      type: 'done',
      sessionId: 'm',
      text: replyText,
      model: 'claude-haiku-test',
      costUsd: 0.001,
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
    },
  ];
  const memory = new MemoryService(db, store, runner, { model: 'haiku', cwd: '/tmp' });
  return { db, store, runner, memory };
}

test('대화에서 새 사실을 더하고, 추출은 haiku·도구 없음·한 번에 끝나는 일회성 실행이다', async () => {
  const { runner, memory, store } = setup(
    '```json\n{"ops":[{"op":"add","content":"아침에 커피를 마신다","category":"preference"}]}\n```',
  );
  await memory.learn('나 아침마다 커피 마셔', '좋아요');
  assert.deepEqual(
    memory.list().map((m) => [m.content, m.category]),
    [['아침에 커피를 마신다', 'preference']],
  );
  const call = runner.calls[0];
  assert.equal(call.model, 'haiku');
  assert.deepEqual(call.grants, []);
  assert.equal(call.maxTurns, 1);
  assert.equal(call.persistSession, false);
  assert.match(call.prompt, /나 아침마다 커피 마셔/);
  assert.equal(store.usageSince(0).requests, 1);
});

test('기존 기억을 고치고 지운다. 모르는 id와 중복은 버린다', () => {
  const { memory } = setup('');
  memory.apply(
    [
      { op: 'add', content: '서울에 산다', category: 'profile' },
      { op: 'add', content: '고양이를 키운다', category: 'profile' },
    ],
    new Set(),
    1,
  );
  const [cat, seoul] = memory.list();
  memory.apply(
    [
      { op: 'update', id: seoul.id, content: '부산으로 이사했다' },
      { op: 'delete', id: cat.id },
      { op: 'delete', id: 999 },
      { op: 'add', content: '부산으로 이사했다', category: 'profile' },
      { op: 'add', content: '이상한 분류', category: 'nope' },
    ],
    new Set([cat.id, seoul.id]),
    2,
  );
  assert.deepEqual(
    memory
      .list()
      .map((m) => [m.content, m.category])
      .sort(),
    [
      ['부산으로 이사했다', 'profile'],
      ['이상한 분류', 'other'],
    ],
  );
});

test('모델 출력이 JSON이 아니거나 모양이 틀리면 아무것도 바꾸지 않는다', () => {
  assert.deepEqual(parseOps('기억할 게 없어요'), []);
  assert.deepEqual(parseOps('{"ops": "x"}'), []);
  assert.deepEqual(parseOps('{"ops":[{"op":"update","id":"1","content":"a"},{"op":"zap"}]}'), []);
  assert.deepEqual(parseOps('{"ops":[{"op":"delete","id":2}]}'), [{ op: 'delete', id: 2 }]);
});

test('추출이 실패해도 예외가 새지 않는다', async () => {
  const { runner, memory } = setup('');
  runner.run = () => {
    throw new Error('down');
  };
  await memory.learn('a', 'b');
  assert.deepEqual(memory.list(), []);
});

test('비서는 기억을 시스템 프롬프트로 받고, 답이 끝나면 기억 추출을 부른다', async () => {
  const { db, memory, store } = setup('');
  memory.apply([{ op: 'add', content: '이름은 상훈', category: 'profile' }], new Set());
  const learned: string[][] = [];
  const runner = new FakeRunner();
  const chat = new ChatService(store, runner, {
    model: 'sonnet',
    cwd: '/tmp',
    userName: '상훈',
    timezone: 'UTC',
    memoryBlock: () => memory.promptBlock(),
    onReply: (u, r) => learned.push([u, r]),
    runs: new RunStore(db, 1),
  });
  await chat.send('안녕');
  assert.match(runner.calls[0].prompt, /사용자에 대해 기억하는 것:\n- \(profile\) 이름은 상훈/);
  assert.deepEqual(learned, [['안녕', '답:안녕']]);
});

test('기억이 없으면 프롬프트에 아무것도 넣지 않는다', () => {
  const { memory } = setup('');
  assert.equal(memory.promptBlock(), '');
});

test('추출 실행이 error로 끝나면 원인을 로그로 남기고 기억은 그대로다', async (t) => {
  const { runner, memory } = setup('');
  runner.next = () => [{ type: 'error', message: 'error_max_turns' }];
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => logged.push(args));
  await memory.learn('a', 'b');
  assert.deepEqual(memory.list(), []);
  assert.deepEqual(logged[0], ['기억 추출 실패:', 'error_max_turns']);
});

test('하나 더하기: 새로 남기면 id, 비었거나 같은 내용이 있으면 null', () => {
  const { memory } = setup('');
  const id = memory.add(' 병원 예약은 미리 알리지 않음 ', 'preference');
  assert.equal(typeof id, 'number');
  assert.equal(memory.add('병원 예약은 미리 알리지 않음', 'preference'), null);
  assert.equal(memory.add('  ', 'preference'), null);
  assert.equal(memory.list().find((m) => m.id === id)?.category, 'preference');
  assert.equal(memory.remove(id as number), true);
});
