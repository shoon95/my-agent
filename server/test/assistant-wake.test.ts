import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { createApp } from '../src/compose.ts';
import { loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { Store } from '../src/modules/messages/store.ts';
import { ensureAssistantChecks, RECENT_CHAT_MS, RoutineScheduler } from '../src/modules/routines/store.ts';
import { updateSettings } from '../src/modules/settings/service.ts';
import { FakeRunner } from './fake-runner.ts';

const done = (text: string) => ({
  type: 'done' as const,
  model: 'test',
  sessionId: 'x',
  text,
  costUsd: 0,
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
});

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
  return { app, db, a, b, s, advance, calls: runner.calls, runner };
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

test('판단 실패가 이어져도 매분 반복하지 않고 새 사건은 바로 처리한다', async (t) => {
  const { s, a, advance, runner, calls } = setup(t);
  await advance();
  runner.next = () => [{ type: 'error', message: '일시 장애' }];
  a.store.addMessage('assistant', '첫 소식', 'researcher');
  await advance();
  for (let i = 0; i < 10; i++) {
    await advance(60_000);
    await s.tick();
    await s.idle();
  }
  assert.equal(calls.length, 1);
  a.store.addMessage('assistant', '다른 소식', 'researcher');
  await advance();
  assert.equal(calls.length, 2);
});

test('실제 방에서 비서 자신의 답은 제외하고 다른 봇의 답을 한 번 본다', async (t) => {
  const { a, advance, runner, db } = setup(t);
  await advance();
  const room = a.rooms.create({ name: '테스트', botIds: ['assistant', 'researcher'] });
  runner.next = () => [done('회의 결과')];
  for (const name of ['비서', '리서처']) {
    await a.roomChat.send(room.id, { text: `@${name} 결과는?` }).done;
    // 대화는 20분 전에 끝나고 답만 늦게 도착한 경우다.
    db.prepare("UPDATE room_messages SET created_at = ? WHERE role = 'user'").run(
      Date.now() - RECENT_CHAT_MS - 1,
    );
    const before = runner.calls.length;
    await advance();
    assert.equal(runner.calls.length - before, name === '비서' ? 0 : 1);
  }
  assert.match(runner.calls.at(-1)?.prompt ?? '', /단톡방 "테스트".*회의 결과/);
});

test('비서가 대기·실행 중이면 미루고 결정했거나 만료된 승인은 알리지 않는다', async (t) => {
  const { s, a, db, calls, advance } = setup(t);
  await advance();
  const run = a.runs.create('assistant', 1, Date.now(), 'routine');
  const pending = a.approvals.request(run.id, 'assistant', 'Write', {}, '쓰기');
  await advance();
  assert.equal(calls.length, 0);
  a.runs.start(run.id);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 0);
  a.approvals.decide(1, false);
  await pending;
  a.runs.finish(run.id, null);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 0);
  const expired = a.approvals.request(2, 'researcher', 'Read', {}, '읽기');
  db.prepare('UPDATE approvals SET expires_at = ? WHERE id = 2').run(Date.now() + 2000);
  a.store.addMessage('assistant', '다른 소식', 'researcher');
  await advance();
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].prompt, /Read 승인을 기다림/);
  a.approvals.expireRun(2);
  await expired;
});

test('판단 중 비서가 실행을 시작하거나 승인이 결정되면 뒤늦은 알림을 보내지 않는다', async (t) => {
  const { a, runner, calls, advance } = setup(t);
  await advance();
  const pending = a.approvals.request(1, 'researcher', 'Read', {}, '읽기');
  runner.next = () => {
    if (calls.length === 1) a.approvals.decide(1, false);
    if (calls.length === 2) a.runs.create('assistant', 2);
    return [done('SPEAK: 알림')];
  };
  await advance();
  await pending;
  assert.equal(calls.length, 1);
  a.store.addMessage('assistant', '다음 소식', 'researcher');
  await advance();
  assert.equal(calls.length, 2);
});

test('2초 안에 정기 시각이 와도 앞뒤 소식을 한 번에 본다', async (t) => {
  const { db, s, a, advance, calls } = setup(t);
  await advance();
  db.prepare('UPDATE routines SET next_run_at = ? WHERE user_id = 1').run(Date.now() + 1000);
  a.store.addMessage('assistant', '첫 소식', 'developer');
  await advance(1000);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 0);
  await advance(500);
  a.store.addMessage('assistant', '다음 소식', 'developer');
  await advance(500);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /첫 소식/);
  assert.match(calls[0].prompt, /다음 소식/);
});

test('내부 소식이 계속 와도 예정된 앞일 확인을 미루지 않는다', async (t) => {
  const { db, s, a, advance, calls } = setup(t);
  await advance();
  db.prepare('UPDATE routines SET seen_at = ?, next_run_at = ? WHERE user_id = 1').run(
    Date.now() - 3 * 3600_000,
    Date.now() + 3000,
  );
  a.store.addMessage('assistant', '내부 소식', 'developer');
  await advance();
  assert.equal(calls.length, 1);
  await advance(1000);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 2);
});

test('재시작과 내부 소식이 겹쳐도 느린 외부 요청보다 먼저 판단하고 뒤에 외부만 이어 본다', async (t) => {
  const { db, a, s } = setup(t);
  s.stop();
  const calls: string[] = [];
  const gate = Promise.withResolvers<void>();
  const scheduler = new RoutineScheduler(db, {
    timeZone: zone,
    chat: () => undefined,
    now: () => Date.now(),
    outsideNews: async (id) => {
      if (id !== 1) return [];
      await gate.promise;
      return [{ source: 'mail', items: [{ at: NOON, line: '외부 메일' }] }];
    },
    judge: async (_id, _r, news) => {
      calls.push(news);
      return { speak: false };
    },
  });
  t.after(() => scheduler.stop());
  a.store.addMessage('assistant', '먼저 볼 소식', 'developer');
  scheduler.start();
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /먼저 볼 소식/);
  gate.resolve();
  await scheduler.idle();
  t.mock.timers.tick(2000);
  await scheduler.idle();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /먼저 볼 소식/);
  assert.match(calls[1], /외부 메일/);
});

test('밤에 가입해 새벽 1시에 끝난 작업은 오전 8시 첫 확인에서 놓치지 않는다', async (t) => {
  const { app, db, s, calls, advance } = setup(t);
  await advance();
  const hour = 3_600_000;
  db.prepare('UPDATE routines SET next_run_at = ?').run(NOON + 24 * hour);
  t.mock.timers.setTime(NOON + 11 * hour);
  const user = { id: 3, email: 'night@example.invalid', name: '밤', createdAt: Date.now() };
  db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, ?, 'h', ?)").run(
    user.email,
    user.name,
    user.createdAt,
  );
  ensureAssistantChecks(db, Date.now(), zone, user.id);
  const { tasks } = app.scope(user);
  const task = tasks.start('developer', 'assistant', '야간 작업', '');
  await advance(2 * hour);
  await s.tick();
  tasks.finish(task.id, true, '새벽 1시 완료');
  await advance();
  assert.equal(calls.length, 0);
  t.mock.timers.setTime(NOON + 20 * hour);
  await s.tick();
  await s.idle();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /새벽 1시 완료/);
});

test('기본 예약 시각이 겹쳐도 먼저 내부 소식을 판단하고, 느린 외부 소식과 앞일을 이어 본다', async (t) => {
  const { db, s } = setup(t);
  s.stop();
  const calls: string[] = [];
  const google = Promise.withResolvers<void>();
  const scheduler = new RoutineScheduler(db, {
    timeZone: zone,
    chat: () => undefined,
    now: () => Date.now(),
    outsideNews: async (id) => {
      if (id !== 1 || Date.now() <= NOON + 2000) return [];
      await google.promise;
      return [{ source: 'mail', items: [{ at: NOON, line: '바깥 메일' }] }];
    },
    upcoming: async () => {
      await google.promise;
      return [{ at: Date.now() + 3600_000, line: '회의 준비' }];
    },
    judge: async (_id, _r, news, ahead) => {
      calls.push(news + ahead);
      return { speak: false };
    },
  });
  scheduler.start();
  t.after(() => scheduler.stop());
  t.mock.timers.tick(2000);
  await scheduler.idle();
  db.prepare('UPDATE routines SET seen_at = ?, next_run_at = ? WHERE user_id = 1').run(
    Date.now() - 3 * 3600_000,
    Date.now() + 1000,
  );
  new Store(db, 1, () => scheduler.wake(1)).addMessage('assistant', '즉시 결과', 'developer');
  t.mock.timers.tick(1000);
  await scheduler.tick();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /즉시 결과/);
  google.resolve();
  await scheduler.idle();
  t.mock.timers.tick(2000);
  await scheduler.tick();
  await scheduler.idle();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /즉시 결과/);
  assert.match(calls[1], /바깥 메일/);
  assert.match(calls[1], /회의 준비/);
});

test('첫 판단이 예약 시각을 넘겨도 그 사이 들어온 두 번째 작업은 끝난 직후에 본다', async (t) => {
  const { db, s } = setup(t);
  s.stop();
  const calls: string[] = [];
  const first = Promise.withResolvers<void>();
  const scheduler = new RoutineScheduler(db, {
    timeZone: zone,
    chat: () => undefined,
    now: () => Date.now(),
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
  db.prepare('UPDATE routines SET next_run_at = ? WHERE user_id = 1').run(Date.now() + 3000);
  store.addMessage('assistant', '첫 작업 완료', 'developer');
  t.mock.timers.tick(2000);
  store.addMessage('assistant', '둘째 작업 완료', 'developer');
  t.mock.timers.tick(1000);
  await scheduler.tick();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 1);
  first.resolve();
  await scheduler.idle();
  t.mock.timers.tick(2000);
  await scheduler.idle();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /첫 작업 완료/);
  assert.match(calls[1], /둘째 작업 완료/);
});

test('이미 결정한 요청의 만료 예정 시각이 판단 중 지나도 다른 소식은 그대로 알린다', async (t) => {
  const { db, a, runner, calls, advance } = setup(t);
  await advance();
  for (const id of [1, 2]) {
    const waiting = a.approvals.request(id, 'developer', 'Write', {}, '이미 결정');
    db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?').run(Date.now() + 3000, id);
    a.approvals.decide(id, id === 1);
    await waiting;
  }
  a.store.addMessage('assistant', '알려야 할 소식', 'researcher');
  runner.next = () => {
    if (calls.length === 1) t.mock.timers.tick(1500);
    return [done(calls.length === 1 ? 'SPEAK: 알려야 할 소식' : '새 소식이에요.')];
  };
  await advance();
  assert.doesNotMatch(calls[0].prompt, /Write 승인을 기다림/);
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /알려야 할 소식/);
});

for (const running of [true, false]) {
  test(`느린 일정 조회 중 두 번째 판단이 ${running ? '진행 중이어도' : '끝나도'} 일정만 다시 읽는다`, async (t) => {
    const { db, s } = setup(t);
    s.stop();
    const slow = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const calls: string[] = [];
    let reads = 0;
    const scheduler = new RoutineScheduler(db, {
      timeZone: zone,
      chat: () => undefined,
      now: () => Date.now(),
      upcoming: async (userId) => {
        if (userId !== 1 || Date.now() <= NOON + 2000) return [];
        if (++reads === 1) await slow.promise;
        return [{ timedId: 'meeting', at: NOON + 420_000, line: reads === 1 ? '이전 회의' : '바뀐 회의' }];
      },
      judge: async (_id, _r, news, ahead) => {
        calls.push(news + ahead);
        if (calls.length === 2 && running) await second.promise;
        return { speak: false };
      },
    });
    const store = new Store(db, 1, () => scheduler.wake(1));
    scheduler.start();
    t.after(() => scheduler.stop());
    t.mock.timers.tick(2000);
    await scheduler.idle();
    db.prepare('UPDATE routines SET seen_at = ?, next_run_at = ? WHERE user_id = 1').run(
      Date.now() - 3 * 3600_000,
      Date.now() + 1000,
    );
    store.addMessage('assistant', '첫 작업 결과', 'developer');
    t.mock.timers.tick(2000);
    await scheduler.idle();
    t.mock.timers.tick(2000);
    assert.equal(reads, 1);
    store.addMessage('assistant', '둘째 작업 결과', 'developer');
    t.mock.timers.tick(2000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 2);
    slow.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    second.resolve();
    await scheduler.idle();
    t.mock.timers.tick(2000);
    await scheduler.idle();
    assert.equal(reads, 2);
    assert.equal(calls.length, 3);
    assert.match(calls[2], /바뀐 회의/);
    assert.doesNotMatch(calls[2], /이전 회의|작업 결과/);
  });
}
