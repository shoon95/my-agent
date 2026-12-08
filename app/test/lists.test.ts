import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Task } from '../src/features/chat/api.ts';
import { groupTasks, mergeTasks, taskRows } from '../src/features/tasks/group.ts';
import { formatUsd, usageRows } from '../src/features/usage/format.ts';
import { formatCount } from '../src/shared/format.ts';

const task = (id: number, status: Task['status'], createdAt: number, updatedAt = createdAt): Task => ({
  id,
  botId: 'researcher',
  fromBotId: 'assistant',
  title: `t${id}`,
  status,
  result: null,
  createdAt,
  updatedAt,
});

test('할 일은 진행 중(진행·승인 대기)과 끝남(끝남·실패)으로 나뉜다', () => {
  const g = groupTasks([task(1, 'done', 1, 50), task(2, 'running', 5), task(3, 'waiting_approval', 9), task(4, 'failed', 2, 60)]);
  assert.deepEqual(g.active.map((t) => t.id), [3, 2], '최근에 맡긴 것부터');
  assert.deepEqual(g.done.map((t) => t.id), [4, 1], '최근에 끝난 것부터');
  assert.deepEqual(taskRows(g).map((r) => r.key), ['h-active', 't-3', 't-2', 'h-done', 't-4', 't-1']);
  assert.deepEqual(taskRows({ active: [], done: [] }).map((r) => r.kind), ['header', 'empty', 'header', 'empty']);
});

test('이벤트로 받은 할 일이 REST 목록을 덮되, 끝난 할 일은 진행 중으로 돌아가지 않는다', () => {
  const merged = mergeTasks([task(1, 'running', 1), task(2, 'done', 1, 9)], [task(1, 'done', 1, 5), task(2, 'running', 1, 20), task(3, 'running', 30)]);
  const byId = Object.fromEntries(merged.map((t) => [t.id, t.status]));
  assert.deepEqual(byId, { 1: 'done', 2: 'done', 3: 'running' });
  const newer = mergeTasks([task(1, 'done', 1, 5)], [{ ...task(1, 'done', 1, 8), result: '새 결과' }]);
  assert.equal(newer[0].result, '새 결과');
});

test('사용량은 요금, 호출 수, 토큰 순으로 보인다', () => {
  assert.deepEqual(usageRows({ requests: 1234, inputTokens: 1234567, outputTokens: 0, cacheReadTokens: 999, costUsd: 1.5 }), [
    { label: 'API 요금 환산', value: '$1.50' },
    { label: '모델 호출', value: '1,234번' },
    { label: '입력 토큰', value: '1,234,567' },
    { label: '출력 토큰', value: '0' },
    { label: '캐시에서 읽은 토큰', value: '999' },
  ]);
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.0042), '$0.0042');
  assert.equal(formatUsd(12.345), '$12.35');
  assert.equal(formatCount(1000), '1,000');
});
