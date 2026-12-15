import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/infra/db.ts';
import { Store } from '../src/modules/messages/store.ts';
import { calendarDue, refreshCalendar } from '../src/modules/routines/calendar-revisit.ts';
import type { NewsItem } from '../src/modules/routines/news.ts';
import { dueRevisits, scheduleRevisit } from '../src/modules/routines/revisit.ts';
import { ensureAssistantChecks, RoutineScheduler } from '../src/modules/routines/store.ts';

const zone = 'Asia/Seoul';
const start = Date.UTC(2026, 11, 14, 23, 15);
const hour = 3_600_000;

function prepare() {
  const db = openDb(':memory:');
  db.exec("INSERT INTO users(email,name,password_hash,created_at) VALUES ('a@test.invalid','a','h',0)");
  ensureAssistantChecks(db, start, zone);
  db.prepare('UPDATE routines SET next_run_at=?').run(start + 8 * hour);
  let now = start;
  let events: NewsItem[] = [];
  let failed = false;
  const calls: string[] = [];
  const scheduler = () =>
    new RoutineScheduler(db, {
      timeZone: zone,
      now: () => now,
      chat: () => undefined,
      upcoming: async () => {
        if (failed) throw new Error('일시 장애');
        return events;
      },
      judge: async (_id, _r, _news, ahead) => {
        calls.push(ahead);
        return { speak: false, revisit: { at: now + hour, topic: '자동 반복 금지' } };
      },
    });
  const tick = async (at: number, items: NewsItem[], outage = false) => {
    now = at;
    failed = outage;
    events = items;
    const s = scheduler();
    await s.tick();
    await s.idle();
  };
  return { db, calls, tick };
}

test('재시작해도 다시 볼 주제는 한 번만 보고 연쇄 예약을 만들지 않는다', async () => {
  const { db, tick, calls } = prepare();
  assert.ok(scheduleRevisit(db, 1, start + hour, '보고서 점검', start));
  await tick(start + hour - 1, []);
  assert.equal(calls.length, 0);
  await tick(start + hour, []);
  assert.match(calls[0], /보고서 점검/);
  await tick(start + 2 * hour, []);
  assert.equal(calls.length, 1);
  assert.deepEqual(dueRevisits(db, 1, start + 3 * hour), []);
  db.close();
});

test('한 시간 전 재확인은 최신 일정으로 옮기고 취소·일시 오류를 구별한다', async () => {
  for (const cancel of [false, true]) {
    const { db, tick, calls } = prepare();
    const at = start + 3 * hour;
    const event = { at, line: '회의', timedId: 'a' };
    assert.ok(scheduleRevisit(db, 1, start + hour, '오늘 준비', start));
    await tick(start + hour, [event]);
    assert.equal(calls.length, 1);
    assert.ok(calendarDue(db, 1, at - hour));
    const moved = cancel ? [] : [{ ...event, at: at + hour }];
    await tick(at - hour, moved);
    assert.equal(calls.length, 1);
    await tick(at, [], true);
    assert.equal(calendarDue(db, 1, at), !cancel);
    assert.equal(calls.length, 1);
    await tick(at + 60_000, moved);
    await tick(at + 120_000, moved);
    assert.equal(calls.length, cancel ? 1 : 2);
    assert.equal(calendarDue(db, 1, at + hour), false);
    db.close();
  }
});

test('재확인 판단이 실패해도 매분 한도를 소모하지 않고 15분 뒤 한 번 재시도한다', async () => {
  const { db } = prepare();
  assert.ok(scheduleRevisit(db, 1, start + hour, '다시 검토', start));
  let count = 0;
  for (let i = 0; i <= 16; i++) {
    const clock = start + hour + 60_000 * i;
    const s = new RoutineScheduler(db, {
      timeZone: zone,
      now: () => clock,
      chat: () => undefined,
      judge: async () => {
        if (++count === 1) throw new Error('일시 오류');
        return { speak: false };
      },
    });
    await s.tick();
    await s.idle();
    assert.equal(count, i < 15 ? 1 : 2);
  }
  assert.equal(dueRevisits(db, 1, start + 2 * hour).length, 0);
  db.close();
});

test('재확인 판단이 실패한 직후 재시작해도 기본 예약이나 시작 확인이 재시도 간격을 건너뛰지 않는다', async (t) => {
  const { db } = prepare();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start + hour });
  assert.ok(scheduleRevisit(db, 1, start + hour, '약속 확인', start));
  let count = 0;
  const build = () =>
    new RoutineScheduler(db, {
      timeZone: zone,
      now: () => Date.now(),
      chat: () => undefined,
      judge: async () => {
        if (++count === 1) throw new Error('일시 장애');
        return { speak: false };
      },
    });
  const old = build();
  await old.tick();
  await old.idle();
  assert.equal(count, 1);
  db.prepare('UPDATE routines SET next_run_at=?').run(Date.now() + 60_000);
  const s = build();
  t.after(() => s.stop());
  s.start();
  for (const ms of [2_000, 58_000, 14 * 60_000]) {
    t.mock.timers.tick(ms);
    await s.tick();
    await s.idle();
    assert.equal(count, Date.now() < start + hour + 15 * 60_000 ? 1 : 2);
  }
});

function observe(now: () => number, calls: string[], failFirst = false) {
  return {
    timeZone: zone,
    now,
    chat: () => undefined,
    judge: async (_id: number, _r: unknown, news: string, ahead: string) => {
      calls.push(news + ahead);
      if (failFirst && calls.length === 1) throw new Error('일시 장애');
      return { speak: false as const };
    },
  };
}

test('주제와 소식을 함께 보다가 실패하면 15분 뒤에 다시 보되 새 사건은 기다리지 않는다', async () => {
  for (const fresh of [false, true]) {
    const { db } = prepare();
    const messages = new Store(db, 1);
    let now = start + hour;
    assert.ok(scheduleRevisit(db, 1, now, '약속 확인', start));
    messages.addMessage('assistant', '첫 결과', 'developer', now - 1);
    const calls: string[] = [];
    const clock = () => now;
    const s = new RoutineScheduler(db, observe(clock, calls, true));
    for (let i = 0; i <= 15; i++) {
      if (fresh && i === 2) messages.addMessage('assistant', '새 결과', 'developer', now - 1);
      await s.tick();
      await s.idle();
      assert.equal(calls.length, i < (fresh ? 2 : 15) ? 1 : 2);
      now += 60_000;
    }
    assert.match(calls[1], /첫 결과/);
    assert.match(calls[1], /약속 확인/);
    if (fresh) assert.match(calls[1], /새 결과/);
    db.close();
  }
});

test('일정이 옮겨지거나 일부 조회에 실패해도 겹친 세 시간 앞일 확인은 건너뛰지 않는다', async () => {
  for (const sweep of [false, true]) {
    for (const partial of [false, true]) {
      const { db } = prepare();
      const now = start + 3 * hour;
      const event = { timedId: 'a', at: now + hour, line: '회의' };
      refreshCalendar(db, 1, [event], start);
      db.prepare('UPDATE routines SET next_run_at = ?, seen_at = ?').run(now, sweep ? start - 1 : now - hour);
      const calls: string[] = [];
      const s = new RoutineScheduler(db, {
        ...observe(() => now, calls),
        upcoming: async () => ({ items: partial ? [] : [{ ...event, at: now + 2 * hour }], partial }),
      });
      await s.tick();
      await s.idle();
      assert.equal(calls.length, sweep ? 1 : 0);
      db.close();
    }
  }
});

test('주제와 내부 소식은 느린 메일 조회가 끝나기 전에 한 번에 판단한다', async () => {
  const { db } = prepare();
  const now = start + hour;
  assert.ok(scheduleRevisit(db, 1, now, '보고서 준비', start));
  new Store(db, 1).addMessage('assistant', '새 결과', 'developer', now - 1);
  const wait = Promise.withResolvers<void>();
  const calls: string[] = [];
  const s = new RoutineScheduler(db, {
    ...observe(() => now, calls),
    outsideNews: () => wait.promise.then(() => []),
  });
  await s.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const early = calls.length;
  wait.resolve();
  await s.idle();
  assert.deepEqual([early, calls.length], [1, 1]);
  assert.match(calls[0], /보고서 준비/);
  assert.match(calls[0], /새 결과/);
  db.close();
});

test('임박한 일정과 함께 들어온 계정 오류 한 번은 한 번만 센다', async (t) => {
  const { db } = prepare();
  t.after(() => db.close());
  let now = start + hour;
  const event = { timedId: 'a', at: now + hour, line: '회의' };
  refreshCalendar(db, 1, [event], start);
  const reads: number[] = [];
  const calls: string[] = [];
  const s = new RoutineScheduler(db, {
    ...observe(() => now, calls),
    upcoming: async () => {
      reads.push((now - start - hour) / 60_000);
      return { items: [event], partial: true };
    },
  });
  for (let i = 0; i <= 20; i++) {
    now = start + hour + i * 60_000;
    await s.tick();
    await s.idle();
  }
  assert.deepEqual(reads, [0, 5, 20]);
  assert.equal(calls.length, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM routine_runs').get()?.n, 1);
});

test('보류를 푼 뒤 같은 일정 조회 하나만 시작하고 재시작 전 늦은 응답으로 취소를 되돌리지 않는다', async (t) => {
  const { db } = prepare();
  t.after(() => db.close());
  const now = start + hour;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const event = { timedId: 'a', at: now + hour, line: '취소된 회의' };
  refreshCalendar(db, 1, [event], start);
  const calls: string[] = [];
  const slow = Promise.withResolvers<NewsItem[]>();
  let reads = 0,
    blocked = true;
  const s = new RoutineScheduler(db, {
    ...observe(() => Date.now(), calls),
    blocked: () => (blocked ? '잠시 보류' : null),
    upcoming: async () => (++reads === 1 ? slow.promise : []),
  });
  t.after(() => s.stop());
  s.start();
  t.mock.timers.tick(2000);
  blocked = false;
  await s.tick();
  await s.tick();
  const first = reads;
  s.start();
  t.mock.timers.tick(2000);
  await new Promise((resolve) => setImmediate(resolve));
  slow.resolve([event]);
  await s.idle();
  assert.deepEqual([first, reads, calls.length], [1, 2, 0]);
  assert.ok(!calendarDue(db, 1, now));
});

test('일정 조회 중 들어온 업무 판단이 실패해도 먼저 읽은 회의가 취소를 덮지 않는다', async (t) => {
  const { db } = prepare();
  t.after(() => db.close());
  let now = start + hour;
  const old = { timedId: 'a', at: now + hour, line: '취소된 회의' };
  refreshCalendar(db, 1, [old], start);
  const slow = Promise.withResolvers<NewsItem[]>();
  const calls: string[] = [];
  let reads = 0;
  const s = new RoutineScheduler(db, {
    ...observe(() => now, calls, true),
    upcoming: async () => (++reads === 1 ? slow.promise : []),
  });
  await s.tick();
  new Store(db, 1).addMessage('assistant', '새 업무', 'developer', now++);
  await s.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const early = [reads, calls.length];
  slow.resolve([old]);
  await s.idle();
  now += 15 * 60_000;
  await s.tick();
  await s.idle();
  assert.deepEqual(early, [1, 1]);
  assert.equal(reads, 2);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls.join(''), /취소된 회의/);
  assert.ok(!calendarDue(db, 1, now));
});
