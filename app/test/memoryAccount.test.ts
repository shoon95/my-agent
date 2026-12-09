import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeviceSession } from '../src/features/account/api.ts';
import { deviceRows } from '../src/features/account/format.ts';
import type { Memory } from '../src/features/memory/api.ts';
import { categoryLabel, memoryWhen, visibleMemories } from '../src/features/memory/format.ts';

const NOW = new Date(2026, 11, 8, 15, 0).getTime();
const at = (day: number, h: number) => new Date(2026, 11, day, h, 5).getTime();
const mem = (id: number, updatedAt: number, createdAt = updatedAt): Memory => ({ id, content: `m${id}`, category: 'preference', createdAt, updatedAt });
const session = (device: string, lastUsedAt: number, createdAt: number, current?: boolean): DeviceSession => ({ device, lastUsedAt, createdAt, current });

test('기억은 최근에 기억하거나 고친 것부터 보이고, 지운 기억은 바로 빠진다', () => {
  const list = [mem(1, at(1, 9)), mem(2, at(8, 9)), mem(3, at(8, 9)), mem(4, at(5, 9))];
  assert.deepEqual(visibleMemories(list, new Set()).map((m) => m.id), [3, 2, 4, 1], '같은 때면 나중에 생긴 것(id 큰 것)이 먼저');
  assert.deepEqual(visibleMemories(list, new Set([2, 4])).map((m) => m.id), [3, 1]);
  assert.deepEqual(visibleMemories([mem(1, 1)], new Set([1])), []);
  assert.deepEqual(list.map((m) => m.id), [1, 2, 3, 4], '받은 목록은 바꾸지 않는다');
});

test('기억 시각은 기억한 때, 고친 적이 있으면 고친 때를 보이고 종류는 우리말 이름으로 보인다', () => {
  assert.equal(memoryWhen(mem(1, at(8, 9)), NOW), '오전 9:05 기억');
  assert.equal(memoryWhen(mem(1, at(7, 14), at(1, 9)), NOW), '어제 오후 2:05 고침');
  assert.equal(categoryLabel('relationship'), '주변 사람');
  assert.equal(categoryLabel('새종류'), '기타');
});

test('로그인 기기는 이 기기가 맨 위, 나머지는 최근에 쓴 것부터 보인다', () => {
  const rows = deviceRows(
    [session('노트북', at(7, 20), at(1, 9)), session('내 폰', at(8, 14), at(2, 9), true), session('태블릿', at(8, 14), at(3, 9)), session('  ', at(8, 10), at(8, 10))],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.name), ['내 폰', '태블릿', '이름 없는 기기', '노트북']);
  assert.deepEqual(rows.map((r) => r.current), [true, false, false, false]);
  assert.equal(rows[0].detail, '지금 쓰는 중 · 처음 로그인 12월 2일 오전 9:05');
  assert.equal(rows[3].detail, '마지막 사용 어제 오후 8:05 · 처음 로그인 12월 1일 오전 9:05');
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, '줄 key가 겹치지 않는다');
});

test('서버가 current를 아직 주지 않으면 "이 기기" 표시 없이 최근에 쓴 것부터 보인다', () => {
  const rows = deviceRows([session('A', at(1, 9), at(1, 9)), session('B', at(8, 9), at(1, 9))], NOW);
  assert.deepEqual(rows.map((r) => [r.name, r.current]), [['B', false], ['A', false]]);
  assert.equal(rows[0].detail, '마지막 사용 오전 9:05 · 처음 로그인 12월 1일 오전 9:05');
  assert.deepEqual(deviceRows([], NOW), []);
});
