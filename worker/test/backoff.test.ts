import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Backoff } from '../src/backoff.ts';

test('지터가 없으면 1초에서 2배씩 늘고 30초에서 멈춘다', () => {
  const b = new Backoff({ random: () => 0.5 });
  const got = Array.from({ length: 8 }, () => b.next());
  assert.deepEqual(got, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('지터는 ±20% 안이다', () => {
  const lo = new Backoff({ random: () => 0 });
  const hi = new Backoff({ random: () => 0.999999 });
  assert.equal(lo.next(), 800);
  assert.equal(Math.round(hi.next()), 1200);
  for (let i = 0; i < 10; i++) lo.next();
  assert.equal(lo.next(), 24000);
});

test('reset하면 처음(1초)으로 돌아간다', () => {
  const b = new Backoff({ random: () => 0.5 });
  b.next();
  b.next();
  b.next();
  b.reset();
  assert.equal(b.next(), 1000);
});
