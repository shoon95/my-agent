import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { Store } from '../src/modules/messages/store.ts';
import { RECENT_CHAT_MS, RoutineScheduler } from '../src/modules/routines/store.ts';
import { updateSettings } from '../src/modules/settings/service.ts';
import { FakeRunner } from './fake-runner.ts';

const NOON = Date.UTC(2026, 11, 8, 3);
const zone = 'Asia/Seoul';

function setup(t: TestContext, limit = 100) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON });
  const db = openDb(':memory:');
  const users = [1, 2].map((id) => {
    const email = `example${id}@example.invalid`;
    db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'x', 'h', ?)").run(
      email,
      NOON,
    );
    return { id, email, name: 'x', createdAt: NOON };
  });
  const runner = new FakeRunner();
  const config = {
    ...loadConfig({ SIGNUP_CODE: 'signup-code-123456' }),
    dataDir: ':memory:',
    secretsKey: randomBytes(32),
    timezone: zone,
    routineDailyRunLimit: limit,
  };
  const app = createApp(config, db, runner, { now: () => Date.now() });
  const s = app.routines;
  const advance = async (ms = 2_000) => {
    t.mock.timers.tick(ms);
    await s.idle();
  };
  t.after(() => {
    s.stop();
    db.close();
  });
  const [a, b] = users.map((u) => app.scope(u));
  s.start();
  return { db, a, b, s, advance, calls: runner.calls, runner };
}

test('맡긴 일의 완료·실패를 첫 신호부터 2초간 모은다. 다른 회원과 섞거나 이미 끝난 일을 다시 보내지 않는다', async (t) => {
  const { a, b, calls, advance, s } = setup(t);
  await advance();
  for (let i = 0; i < 20; i++) {
    const task = a.tasks.start('developer', 'assistant', `처리-${i}`, '');
    a.tasks.finish(task.id, i !== 0, `결과-${i}`);
    await advance(i === 19 ? 99 : 100);
  }
  assert.equal(calls.length, 0);
  b.store.addMessage('assistant', '다른 회원', 'developer');
  await advance(1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /처리-0.*실패/);
  assert.match(calls[0].prompt, /처리-19.*끝남/);
  assert.doesNotMatch(calls[0].prompt, /다른 회원/);
  a.tasks.finish(1, true, '뒤늦은 완료');
  await advance();
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /다른 회원/);
  await s.tick();
  assert.equal(calls.length, 2);
});

test('자기 답과 예약은 건너뛰고, 승인 대기와 작업 보고는 본다. 결정이 끝난 승인은 건너뛴다', async (t) => {
  const { a, calls, advance } = setup(t);
  await advance();
  a.store.addMessage('assistant', '내 답', 'assistant');
  a.store.addMessage('assistant', '먼저 말하기', 'developer', Date.now(), 'routine');
  await advance();
  assert.equal(calls.length, 0);
  const pending = a.approvals.request(1, 'developer', 'Write', {}, '쓰기');
  await advance();
  assert.match(calls[0].prompt, /Write 승인을 기다림/);
  a.approvals.decide(1, false);
  await pending;
  const decided = a.approvals.request(2, 'developer', 'Edit', {}, '편집');
  a.approvals.decide(2, false);
  await decided;
  await advance();
  assert.equal(calls.length, 1);
  a.store.addMessage('assistant', '작업 보고', 'assistant', Date.now(), 'job');
  await advance();
  assert.equal(calls.length, 2);
});

test('최근 대화와 조용한 시간에는 보류하고, 풀리면 한 번만 본다. 일일 상한을 넘지 않는다', async (t) => {
  const { db, a, s, calls, advance } = setup(t, 1);
  await advance();
  a.store.addMessage('user', '대화 중', 'developer');
  a.store.addMessage('assistant', '나중에', 'developer');
  await advance();
  assert.equal(calls.length, 0);
  db.prepare('UPDATE routines SET next_run_at = ?').run(NOON + 60 * 60_000);
  updateSettings(db, 1, { quietStart: '12:00', quietEnd: '12:30' });
  await advance(RECENT_CHAT_MS);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 0);
  await advance(10 * 60_000);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 1);
  a.store.addMessage('assistant', '한도 초과', 'developer');
  await advance();
  assert.equal(calls.length, 1);
});

test('시작 전에는 동작하지 않고, 재시작하면 미처리 소식만 가져온다', async (t) => {
  const { a, s, calls, advance } = setup(t);
  a.store.addMessage('assistant', '시작 직전', 'developer');
  s.stop();
  await advance();
  assert.equal(calls.length, 0);
  s.start();
  await advance();
  assert.equal(calls.length, 1);
  s.start();
  await advance();
  assert.equal(calls.length, 1);
});

test('실패한 판단은 다시 보고, 같은 시각 예약과 겹쳐도 중복 판단하지 않는다', async (t) => {
  const { a, s, calls, db, runner, advance } = setup(t);
  await advance();
  const ok = runner.next;
  runner.next = (opts, n) => (n === 1 ? [{ type: 'error', message: '일시 장애' }] : ok(opts, n));
  a.store.addMessage('assistant', '실패해도 다시', 'developer');
  await advance();
  assert.equal(calls.length, 1);
  db.prepare('UPDATE routines SET next_run_at = ? WHERE user_id = 1').run(Date.now());
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /실패해도 다시/);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 2);
});

test('저장이 취소된 소식은 판단하지 않는다', async (t) => {
  const { a, calls, advance } = setup(t);
  await advance();
  assert.throws(
    () =>
      a.store.transaction(() => {
        a.store.addMessage('assistant', '취소한 답', 'developer');
        throw new Error('취소');
      }),
    /취소/,
  );
  await advance();
  assert.equal(calls.length, 0);
});

test('내부 소식은 외부 조회를 기다리지 않고, 그 사이 도착한 소식은 한 번에 이어서 본다', async (t) => {
  const { db, s } = setup(t);
  s.stop();
  const calls: string[] = [];
  const first = Promise.withResolvers<void>();
  const times: number[] = [];
  const scheduler = new RoutineScheduler(db, {
    timeZone: zone,
    chat: () => undefined,
    now: () => Date.now(),
    outsideNews: async (id, _r, since) => {
      if (id !== 1) return [];
      times.push(since('mail'));
      return [{ source: 'mail', items: [] }];
    },
    judge: async (_id, _r, news) => {
      calls.push(news);
      if (calls.length === 1) await first.promise;
      return { speak: false };
    },
  });
  const store = new Store(db, 1, () => scheduler.wake(1));
  scheduler.start();
  t.after(() => scheduler.stop());
  t.mock.timers.tick(2000);
  await scheduler.idle();
  assert.equal(times.length, 1);
  store.addMessage('assistant', '첫 소식', 'developer');
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 1);
  assert.equal(times.length, 1);
  store.addMessage('assistant', '다음 소식', 'developer');
  store.addMessage('assistant', '마지막 소식', 'developer');
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 1);
  first.resolve();
  await scheduler.idle();
  t.mock.timers.tick(2000);
  await scheduler.idle();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /첫 소식/);
  assert.match(calls[1], /다음 소식/);
  assert.match(calls[1], /마지막 소식/);
  scheduler.start();
  t.mock.timers.tick(2000);
  await scheduler.idle();
  assert.equal(calls.length, 2);
  assert.equal(times.length, 2);
  assert.ok(times[1] < NOON);
});
