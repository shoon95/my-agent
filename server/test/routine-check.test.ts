import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunOptions } from '../src/adapters/claude/runner.ts';
import { openDb } from '../src/infra/db.ts';
import type { ChatEvent } from '../src/modules/chat/events.ts';
import { Store } from '../src/modules/messages/store.ts';
import { judgeCheck } from '../src/modules/routines/check.ts';
import { type Routine, RoutineScheduler, RoutineStore } from '../src/modules/routines/store.ts';
import type { Run } from '../src/modules/runs/store.ts';
import type { Task } from '../src/modules/tasks/store.ts';
import { FakeRunner } from './fake-runner.ts';

const MIN = 60_000;
const SEOUL = 'Asia/Seoul';
/** 서울 2026-12-08 12:00 (조용한 시간 밖) */
const NOON = Date.UTC(2026, 11, 8, 3);

/** 회원 한 명과 30분마다 도는 check 루틴, 보낸 지시를 세는 가짜 대화 */
function setup(judge?: (userId: number, r: Routine) => Promise<boolean>) {
  const db = openDb(':memory:');
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('x@example.invalid', 'x', 'h', 0)",
  );
  const store = new RoutineStore(db, 1, SEOUL);
  const messages = new Store(db, 1);
  const r = store.create(
    'assistant',
    {
      name: '알아서',
      kind: 'check',
      instruction: '알릴 게 있나 봐 줘',
      schedule: { kind: 'interval', minutes: 30 },
    },
    NOON - 30 * MIN,
  );
  const sent: string[] = [];
  const judged: Routine[] = [];
  const chat = {
    send: (text: string, listener: (e: ChatEvent) => void) => {
      sent.push(text);
      listener({ type: 'run', run: { id: 7, status: 'queued' } as Run });
      listener({ type: 'run', run: { id: 7, status: 'done', replyMessageId: 9 } as Run });
      return Promise.resolve();
    },
  };
  let now = NOON;
  const s = new RoutineScheduler(db, {
    timeZone: SEOUL,
    chat: () => chat,
    now: () => now,
    judge:
      judge &&
      ((userId, routine) => {
        judged.push(routine);
        return judge(userId, routine);
      }),
  });
  const run = async () => {
    await s.tick();
    await s.idle();
    return store.history(r.id)?.[0];
  };
  return { db, store, messages, r, s, sent, judged, run, setNow: (t: number) => (now = t) };
}

test('check 루틴: 판단이 말하자면 지시를 보내고, 아니면 보내지 않고 silent와 사유를 남긴다', async () => {
  const yes = setup(async () => true);
  const h1 = await yes.run();
  assert.deepEqual([yes.sent, h1?.status, h1?.runId], [['알릴 게 있나 봐 줘'], 'done', 7]);
  assert.equal(yes.judged[0].kind, 'check');

  const no = setup(async () => false);
  const h2 = await no.run();
  assert.deepEqual([no.sent, h2?.status, h2?.runId], [[], 'silent', null]);
  assert.match(h2?.note ?? '', /알릴 일이 없다고 판단/);
});

test('check 루틴: 판단이 실패하거나 판단기가 없으면 말하지 않는다', async () => {
  const broken = setup(async () => {
    throw new Error('모델 오류');
  });
  const h = await broken.run();
  assert.deepEqual([broken.sent, h?.status], [[], 'silent']);
  assert.match(h?.note ?? '', /판단하지 못해서/);

  const none = setup();
  assert.equal((await none.run())?.status, 'silent');
  assert.deepEqual(none.sent, []);
});

test('check 루틴: 사용자가 20분 안에 말했으면 판단하지 않고 건너뛴다', async () => {
  const t = setup(async () => true);
  t.messages.addMessage('user', '방금 한 말', 'researcher', NOON - 19 * MIN, 'chat');
  const h = await t.run();
  assert.deepEqual([h?.status, t.judged.length, t.sent.length], ['skipped', 0, 0]);
  assert.match(h?.note ?? '', /최근 20분 안에 대화해서/);

  // 20분이 지났거나, 루틴이 남긴 메시지·봇의 답은 사용자가 말한 것으로 세지 않는다.
  const u = setup(async () => true);
  u.messages.addMessage('user', '예전에 한 말', 'assistant', NOON - 21 * MIN, 'chat');
  u.messages.addMessage('user', '루틴 지시', 'assistant', NOON - MIN, 'routine');
  u.messages.addMessage('assistant', '봇 답', 'assistant', NOON - MIN, 'chat');
  assert.equal((await u.run())?.status, 'done');
});

test('task 루틴은 판단·최근 대화 규칙 없이 바로 보낸다', async () => {
  const t = setup(async () => false);
  t.store.update(t.r.id, { kind: 'task' }, NOON - 30 * MIN);
  t.messages.addMessage('user', '방금 한 말', 'assistant', NOON - MIN, 'chat');
  assert.equal((await t.run())?.status, 'done');
  assert.deepEqual([t.judged.length, t.sent.length], [0, 1]);
});

test('사용자가 누른 지금 실행은 check 루틴도 판단하지 않고 보낸다', async () => {
  const t = setup(async () => false);
  t.messages.addMessage('user', '방금 한 말', 'assistant', NOON - MIN, 'chat');
  t.s.runNow(1, t.r.id);
  await t.s.idle();
  assert.deepEqual([t.judged.length, t.sent.length, t.store.history(t.r.id)?.[0].status], [0, 1, 'done']);
});

test('판단하는 동안 같은 루틴의 다음 때가 와도 겹쳐 돌지 않는다', async () => {
  let release = (_: boolean) => {};
  const t = setup(() => new Promise<boolean>((resolve) => (release = resolve)));
  await t.s.tick();
  t.setNow(NOON + 31 * MIN);
  await t.s.tick();
  release(false);
  await t.s.idle();
  assert.deepEqual(
    t.store.history(t.r.id)?.map((h) => h.status),
    ['skipped', 'silent'],
  );
});

test('kind: 기본은 task, check로 만들고 바꿀 수 있고, 모르는 값은 bad_routine', () => {
  const { store } = setup();
  const base = { name: 'a', instruction: 'b', schedule: { kind: 'daily', time: '09:00' } };
  assert.equal(store.create('assistant', base, NOON).kind, 'task');
  const c = store.create('assistant', { ...base, kind: 'check' }, NOON);
  assert.equal(c.kind, 'check');
  assert.equal(store.update(c.id, { kind: 'task' }, NOON).kind, 'task');
  for (const kind of ['speak', 1, null, 'toString'])
    assert.throws(() => store.create('assistant', { ...base, kind }, NOON), { code: 'bad_routine' });
});

// --- 판단 모델 호출

function judgeDeps(answer: string | Error) {
  const db = openDb(':memory:');
  db.exec(
    "INSERT INTO users(email, name, password_hash, created_at) VALUES ('x@example.invalid', 'x', 'h', 0)",
  );
  const store = new Store(db, 1);
  store.addMessage('user', '내일 3시 치과 예약 잊지 않게 해 줘', 'assistant', NOON - 60 * MIN, 'chat');
  store.addMessage('assistant', '네, 기억할게요', 'assistant', NOON - 59 * MIN, 'chat');
  store.addMessage('user', '다른 봇에게 한 말', 'researcher', NOON - 58 * MIN, 'chat');
  const runner = new FakeRunner();
  runner.next = () => {
    if (answer instanceof Error) throw answer;
    return [
      {
        type: 'done',
        sessionId: 's',
        text: answer,
        model: 'claude-haiku-test',
        costUsd: 0.001,
        usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0 },
      },
    ];
  };
  const deps = {
    runner,
    model: 'haiku',
    cwd: '/tmp',
    timeZone: SEOUL,
    store,
    memory: () => '사용자에 대해 기억하는 것:\n- (일정) 치과 다님',
    openTasks: () => [{ title: '채용 공고 찾기', status: 'running' } as Task],
    now: () => NOON,
  };
  return { deps, runner, db };
}
const routine = { botId: 'assistant', instruction: '알릴 게 있나 봐 줘' } as Routine;

test('judgeCheck: SPEAK면 true, 기억·할 일·그 봇의 최근 대화를 경계 표시 안에 넣고 사용량을 check로 남긴다', async () => {
  const { deps, runner, db } = judgeDeps(' speak\n');
  assert.equal(await judgeCheck(deps, routine), true);
  const call = runner.calls[0] as RunOptions;
  assert.deepEqual([call.model, call.maxTurns, call.persistSession, call.grants], ['haiku', 1, false, []]);
  const tag = /<자료-([0-9a-f]{32})>/.exec(call.prompt)?.[1];
  assert.ok(tag, '무작위 경계 표시');
  assert.ok(call.systemPrompt.includes(`<자료-${tag}>`));
  const inside = call.prompt.split(`<자료-${tag}>`)[1].split(`</자료-${tag}>`)[0];
  for (const s of ['치과 다님', '채용 공고 찾기 (running)', '사용자: 내일 3시 치과', '봇: 네, 기억할게요'])
    assert.ok(inside.includes(s), s);
  assert.ok(!inside.includes('다른 봇에게 한 말'), '그 봇의 대화만');
  assert.match(call.prompt, /확인할 것: 알릴 게 있나 봐 줘/);
  const usage = db.prepare("SELECT model FROM usage WHERE kind = 'check'").all() as { model: string }[];
  assert.deepEqual(
    usage.map((u) => u.model),
    ['claude-haiku-test'],
  );
});

test('judgeCheck: SILENT·다른 답·오류는 false', async () => {
  for (const answer of ['SILENT', 'SPEAK 하세요', '', new Error('끊김')])
    assert.equal(await judgeCheck(judgeDeps(answer).deps, routine), false, String(answer));
});
