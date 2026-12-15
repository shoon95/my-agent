import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/infra/db.ts';
import { upcomingEvents } from '../src/modules/connections/news.ts';
import { calendarDue, completeCalendar, refreshCalendar } from '../src/modules/routines/calendar-revisit.ts';

const NOON = Date.UTC(2026, 11, 15, 3);
const HOUR = 3_600_000;
const event = (at: number, timedId = 'account-a:private-event') => ({ timedId, at, line: '개인 일정' });

test('시작 한 시간 전 한 번 확인하고 다음 회차로 넘어간다. 같은 시각에도 회원과 계정을 구분한다', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const first = event(NOON + HOUR);
  const both = [first, first, event(NOON + 2 * HOUR)];
  assert.equal(refreshCalendar(db, 1, both, NOON - 1), false);
  assert.equal(calendarDue(db, 1, NOON - 1), false);
  assert.equal(calendarDue(db, 1, NOON), true);
  assert.equal(calendarDue(db, 2, NOON), false);
  assert.equal(refreshCalendar(db, 1, both, NOON), true);
  completeCalendar(db, 1, NOON);
  assert.equal(refreshCalendar(db, 1, both, NOON + 1), false);
  const other = event(first.at, 'account-b:private-event');
  assert.equal(refreshCalendar(db, 1, [...both, other], NOON + 2), true);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM kv').all()), /개인 일정|private-event/);
  completeCalendar(db, 1, NOON + 2);
  assert.equal(calendarDue(db, 1, NOON + HOUR - 1), false);
  assert.equal(calendarDue(db, 1, NOON + HOUR), true);
  assert.equal(refreshCalendar(db, 1, both, NOON + HOUR), true);
});

test('미뤄진 일정과 취소된 예약은 원래 시각에 판단하지 않는다', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  refreshCalendar(db, 1, [event(NOON + HOUR)], NOON - HOUR);
  assert.equal(calendarDue(db, 1, NOON), true);
  assert.equal(refreshCalendar(db, 1, [event(NOON + 2 * HOUR)], NOON), false);
  assert.equal(calendarDue(db, 1, NOON), false);
  assert.equal(calendarDue(db, 1, NOON + HOUR), true);
  assert.equal(refreshCalendar(db, 1, [], NOON + HOUR), false);
  assert.equal(calendarDue(db, 1, NOON + HOUR), false);
});

test('임박한 새 일정은 실패 후 다시 확인하고 이전 결과가 늦게 와도 새 결과를 덮지 않는다', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const soon = [event(NOON + HOUR / 2)];
  assert.equal(refreshCalendar(db, 1, soon, NOON), true);
  assert.equal(calendarDue(db, 1, NOON + 1), true);
  assert.equal(refreshCalendar(db, 1, soon, NOON + 1), true);
  completeCalendar(db, 1, NOON);
  assert.equal(calendarDue(db, 1, NOON + 2), true);
  completeCalendar(db, 1, NOON + 1);
  assert.equal(calendarDue(db, 1, NOON + 2), false);
  assert.equal(refreshCalendar(db, 1, [event(NOON + HOUR / 2 + 1)], NOON + 2), true);
  assert.equal(refreshCalendar(db, 1, soon, NOON + HOUR / 2), false);
});

test('시각이 명확한 행사만 재확인하고 종일·취소·생략 안내는 제외한다', async () => {
  const start = { dateTime: '2026-12-15T12:30:00+09:00' };
  const items = await upcomingEvents(
    {
      token: async () => 'fake',
      fetch: async () =>
        Response.json({
          items: [
            { id: 'all', start: { date: '2026-12-15' } },
            { id: 'meeting', start },
            { id: 'cancelled', start, status: 'cancelled' },
          ],
          nextPageToken: 'page-2',
        }),
    },
    NOON,
    NOON + 24 * HOUR,
    'Asia/Seoul',
  );
  assert.deepEqual(
    items.map((i) => i.timedId),
    [undefined, 'meeting', undefined],
  );
  assert.equal(items[1].at, NOON + HOUR / 2);
});

test('계정 일부가 실패해도 성공한 일정을 처리하고 복구한 계정만 다시 본다', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const a = event(NOON + HOUR, 'A'),
    b = event(NOON + HOUR, 'B');
  assert.ok(refreshCalendar(db, 1, [a], NOON, true));
  completeCalendar(db, 1, NOON);
  assert.equal(calendarDue(db, 1, NOON + 5 * 60_000), true);
  assert.equal(refreshCalendar(db, 1, [], NOON + 5 * 60_000, true), false);
  assert.equal(refreshCalendar(db, 1, [a], NOON + 6 * 60_000, true), false);
  assert.ok(refreshCalendar(db, 1, [a, b], NOON + 7 * 60_000));
  completeCalendar(db, 1, NOON + 7 * 60_000);
  assert.equal(refreshCalendar(db, 1, [a, b], NOON + 8 * 60_000), false);
});

test('일부 계정이 계속 실패하면 5분, 15분, 30분 간격으로 확인하고 정상 일정 시각은 지킨다', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const minute = 60_000;
  const checks: number[] = [];
  for (let m = 0; m <= 82; m++) {
    const now = NOON + m * minute;
    if (m && !calendarDue(db, 1, now)) continue;
    checks.push(m);
    refreshCalendar(db, 1, [], now, true);
  }
  assert.deepEqual(checks, [0, 5, 20, 50, 80]);
  const now = NOON + 82 * minute;
  refreshCalendar(db, 1, [event(now + HOUR + minute)], now, true);
  assert.ok(calendarDue(db, 1, now + minute));
});
