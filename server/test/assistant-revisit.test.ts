import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/infra/db.ts';
import { calendarDue } from '../src/modules/routines/calendar-revisit.ts';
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
