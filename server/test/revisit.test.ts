import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ToolPolicy } from '../src/adapters/claude/runner.ts';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { Store } from '../src/modules/messages/store.ts';
import { judgeCheck, verdict } from '../src/modules/routines/check.ts';
import { completeRevisits, dueRevisits, scheduleRevisit } from '../src/modules/routines/revisit.ts';
import { type Routine, RoutineStore } from '../src/modules/routines/store.ts';
import { ROUTINE_TOOLS, routineToolKit, routineTools } from '../src/modules/routines/tools.ts';
import { FakeRunner } from './fake-runner.ts';

const now = Date.parse('2026-12-10T03:00:00Z');
const MIN = 60_000;
const SEOUL = 'Asia/Seoul';
const name = 'mcp__routines__routine_revisit';

test('다시 보기: 상한, 회원 구분과 재시작, 확인 도중 새로 잡은 때를 보존한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-revisit-'));
  let db = openDb(dir);
  try {
    const first = now + 15 * MIN;
    const last = now + 30 * 24 * 60 * MIN;
    const add = (at: number, topic: string) => scheduleRevisit(db, 1, at, topic, now);
    for (const at of [now, first - 1, last + 1, Number.NaN]) assert.equal(add(at, '항목'), false);
    assert.equal(add(last, '   '), false);
    assert.equal(add(last, '가'.repeat(101)), false);
    assert.ok(add(first, '일정 준비'));
    assert.equal(add(last, '일정  준비 '), false);
    assert.ok(add(last, '다음 달'));
    for (let i = 0; i < 8; i++) assert.ok(add(first + i + 1, `일${i}`));
    assert.equal(add(first, '초과'), false);
    assert.ok(scheduleRevisit(db, 2, first, '회원2', now));
    db.close();
    db = openDb(dir);
    assert.deepEqual(dueRevisits(db, 1, first - 1), []);
    assert.deepEqual(dueRevisits(db, 1, first), [{ at: first, topic: '일정 준비' }]);
    completeRevisits(db, 1, first);
    assert.equal(dueRevisits(db, 1, last).length, 9);
    assert.deepEqual(dueRevisits(db, 2, first), [{ at: first, topic: '회원2' }]);
    completeRevisits(db, 1, last);
    assert.deepEqual(dueRevisits(db, 1, last), []);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('판단의 다시 보기: 둘째 줄 하나만 읽고 시간대·일광 절약 전환을 적용한다', () => {
  const line = 'REVISIT: 2026-12-10T12:15 약속';
  const revisit = { at: now + 15 * MIN, topic: '약속' };
  assert.deepEqual(verdict(`SILENT\n${line}`, SEOUL), { speak: false, revisit });
  assert.deepEqual(verdict(`SPEAK: 준비\r\n${line}`, SEOUL), { speak: true, about: '준비', revisit });
  assert.deepEqual(verdict(`SPEAK: 준비\n${line}`), { speak: true, about: '준비' });
  for (const text of [
    line,
    `기타\n${line}`,
    `SILENT\n${line}\n${line}`,
    'SILENT\nREVISIT: 2026-02-30T11:00 오류',
  ])
    assert.deepEqual(verdict(text, SEOUL), { speak: false });
  const ny = (t: string) => verdict(`SILENT\nREVISIT: 2026-03-08T${t} 확인`, 'America/New_York').revisit?.at;
  assert.equal(ny('01:59'), Date.parse('2026-03-08T06:59Z'));
  assert.equal(ny('03:00'), Date.parse('2026-03-08T07:00Z'));
});

test('다시 보기 도구: 직접 대화에서만 예약 만들기 권한을 상속하며 지시 루틴은 만들지 않는다', async () => {
  const db = openDb(':memory:');
  const store = new RoutineStore(db, 1, SEOUL);
  const ctx = {
    store,
    timeZone: SEOUL,
    botId: 'assistant',
    hasBot: () => true,
    readOnly: false,
    revisit: (at: number, topic: string) => scheduleRevisit(db, 1, at, topic, now),
  };
  const input = { at: '2026-12-10T12:15', topic: '점심 약속' };
  const kit = routineToolKit(ctx);
  const levels: string[] = [];
  for (const level of ['always', 'ask', 'block'] as const) {
    const p = new ToolPolicy({
      grants: [{ name: ROUTINE_TOOLS.create, level }],
      cwd: '/tmp',
      toolKit: kit,
      agents: { news: { description: '뉴스', prompt: 'p', grants: [], model: 'sonnet' } },
      gate: async (c) => {
        levels.push(c.level);
        return { behavior: 'allow' };
      },
    });
    assert.equal(
      (await p.decide(name, input, undefined, 'x')).behavior,
      level === 'block' ? 'deny' : 'allow',
    );
    assert.equal((await p.decide(name, input, 'news', 'y')).behavior, 'deny');
    assert.ok(!p.toolsOf('news').includes(name));
  }
  assert.deepEqual(levels, ['review', 'ask']);
  const t = routineTools(ctx).find((t) => t.name === 'routine_revisit');
  assert.ok(t);
  assert.equal((await t.handler(input as never, {})).isError, undefined);
  assert.deepEqual(dueRevisits(db, 1, now + 15 * MIN), [{ at: now + 15 * MIN, topic: input.topic }]);
  assert.deepEqual(store.list(), []);
  db.close();
});

test('실제 대화 조립: 단톡방, 예약 실행, 다른 봇에게 다시 보기 도구를 노출하지 않는다', async () => {
  const db = openDb(':memory:');
  const user = { id: 1, email: 'test@example.invalid', name: 't', createdAt: 0 };
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('test@example.invalid', 't', 'h', 0)",
  );
  const runner = new FakeRunner();
  const app = createApp(
    { ...loadConfig({ SIGNUP_CODE: 'signup-code-123456', TZ_NAME: SEOUL }), dataDir: ':memory:' },
    db,
    runner,
    { now: () => now },
  );
  const { chat } = app.scope(user);
  await chat.send('약속');
  await chat.sendToRoom('assistant', { roomId: 1, seq: 1, prompt: '약속', saveReply: () => 2 });
  await chat.send('약속', () => {}, 'assistant', { source: 'routine' });
  await chat.send('약속', () => {}, 'researcher');
  // 마지막 대화에서 분리한 기억 기록까지 마친 뒤 DB를 닫는다.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    runner.calls.filter((c) => c.toolKit).map((c) => c.toolKit?.openTools().includes(name)),
    [true, false, false, false],
  );
  db.close();
});

test('재확인 판단 중 권한을 회수하면 모델의 요청을 버리고 발화 판단만 남긴다', async () => {
  const db = openDb(':memory:');
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('r@example.invalid', 'r', 'h', 0)",
  );
  const runner = new FakeRunner();
  runner.next = () => [
    {
      type: 'done',
      sessionId: 's',
      text: 'SPEAK: 검토\nREVISIT: 2026-12-10T18:00 회의',
      model: 'test',
      costUsd: 0,
      usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0 },
    },
  ];
  let allowed = true;
  const deps = {
    runner,
    model: 'test',
    cwd: '/tmp',
    timeZone: SEOUL,
    store: new Store(db, 1),
    memory: () => '',
    openTasks: () => [],
    now: () => now,
    mayRevisit: () => allowed,
  };
  const routine = { botId: 'assistant', instruction: '살펴보기' } as Routine;
  assert.deepEqual((await judgeCheck(deps, routine)).revisit, { at: now + 360 * MIN, topic: '회의' });
  const pending = judgeCheck(deps, routine);
  allowed = false;
  assert.deepEqual(await pending, { speak: true, about: '검토' });
  assert.deepEqual(await judgeCheck(deps, routine), { speak: true, about: '검토' });
  assert.doesNotMatch(runner.calls.at(-1)?.systemPrompt ?? '', /REVISIT/);
  db.close();
});
