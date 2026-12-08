import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatWhen, isLong } from '../src/shared/format.ts';

test('시각은 오늘·어제·올해·그 전으로 나눠 보인다', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime();
  assert.equal(formatWhen(new Date(2026, 11, 8, 9, 5).getTime(), now), '오전 9:05');
  assert.equal(formatWhen(new Date(2026, 11, 8, 0, 0).getTime(), now), '오전 12:00');
  assert.equal(formatWhen(new Date(2026, 11, 7, 13, 30).getTime(), now), '어제 오후 1:30');
  assert.equal(formatWhen(new Date(2026, 2, 3, 12, 0).getTime(), now), '3월 3일 오후 12:00');
  assert.equal(formatWhen(new Date(2025, 11, 31, 23, 0).getTime(), now), '2025년 12월 31일');
});

test('세 줄 넘거나 140자 넘는 글만 접는다', () => {
  assert.equal(isLong('짧은 글'), false);
  assert.equal(isLong('a\nb\nc'), false);
  assert.equal(isLong('a\nb\nc\nd'), true);
  assert.equal(isLong('가'.repeat(141)), true);
});
