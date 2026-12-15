import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageParams } from '../src/infra/http/params.ts';
import { periodStarts } from '../src/modules/usage/period.ts';

const u = (q: string) => new URL(`http://x/v1/messages${q}`);

test('limit은 1~200 정수로 자르고, 음수·0·숫자 아님은 기본 50', () => {
  assert.deepEqual(pageParams(u('')), { limit: 50, before: undefined });
  assert.equal(pageParams(u('?limit=-1')).limit, 50);
  assert.equal(pageParams(u('?limit=0')).limit, 50);
  assert.equal(pageParams(u('?limit=abc')).limit, 50);
  assert.equal(pageParams(u('?limit=999')).limit, 200);
  assert.equal(pageParams(u('?limit=7.9')).limit, 7);
});

test('before는 양의 정수일 때만 쓴다', () => {
  assert.equal(pageParams(u('?before=10')).before, 10);
  assert.equal(pageParams(u('?before=0')).before, undefined);
  assert.equal(pageParams(u('?before=-3')).before, undefined);
});

test('오늘·이번 달 시작은 서버 시간대가 아니라 설정 시간대 기준이다', () => {
  // 2026-12-07 01:30 KST = 2026-12-06 16:30 UTC
  const now = Date.UTC(2026, 11, 6, 16, 30);
  const seoul = periodStarts(now, 'Asia/Seoul');
  assert.equal(new Date(seoul.day).toISOString(), '2026-12-06T15:00:00.000Z'); // 12/7 0시 KST
  assert.equal(new Date(seoul.month).toISOString(), '2026-11-30T15:00:00.000Z'); // 12/1 0시 KST
  const utc = periodStarts(now, 'UTC');
  assert.equal(new Date(utc.day).toISOString(), '2026-12-06T00:00:00.000Z');
});

test('접속 주소: 믿는 프록시에서 온 요청만 X-Forwarded-For를 읽는다', async () => {
  const { clientAddress } = await import('../src/infra/http/router.ts');
  const proxy = ['100.64.0.1'];
  // 프록시가 아닌 곳에서 보낸 헤더는 위조일 수 있어 무시한다
  assert.equal(clientAddress('203.0.113.9', '1.2.3.4', proxy), '203.0.113.9');
  // 프록시 뒤: 오른쪽부터 프록시가 아닌 첫 주소(앞쪽은 클라이언트가 꾸며 넣을 수 있다)
  assert.equal(clientAddress('100.64.0.1', '6.6.6.6, 198.51.100.7', proxy), '198.51.100.7');
  assert.equal(clientAddress('100.64.0.1', undefined, proxy), '100.64.0.1');
  assert.equal(clientAddress('100.64.0.1', '1.1.1.1', []), '100.64.0.1');
  assert.equal(clientAddress(undefined, undefined, proxy), 'unknown');
});

test('서머타임 전환 전후의 사용량은 일별·월별 자정 각각의 시차를 적용한다', () => {
  for (const [date, day, month] of [
    ['03-08', '03-08T05', '03-01T05'],
    ['03-12', '03-12T04', '03-01T05'],
    ['11-01', '11-01T04', '11-01T04'],
    ['11-02', '11-02T05', '11-01T04'],
  ]) {
    assert.deepEqual(periodStarts(Date.parse(`2026-${date}T16:00:00Z`), 'America/New_York'), {
      day: Date.parse(`2026-${day}:00:00Z`),
      month: Date.parse(`2026-${month}:00:00Z`),
    });
  }
});
