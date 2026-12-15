import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppError } from '../src/core/errors.ts';
import { openDb } from '../src/infra/db.ts';
import { type Approval, ApprovalService } from '../src/modules/approvals/service.ts';

function setup(ttlMs?: number) {
  const db = openDb(':memory:');
  return { db, approvals: new ApprovalService(db, 1, { ttlMs }) };
}

test('승인하면 기다리던 요청이 true로 풀리고, 요청과 결정을 알린다', async () => {
  const { approvals } = setup();
  const seen: Approval[] = [];
  const waiting = approvals.request(7, 'developer', 'Write', { file_path: 'a.txt' }, '이유', (a) =>
    seen.push(a),
  );
  assert.equal(seen[0].status, 'pending');
  assert.deepEqual(
    approvals.list({ status: 'pending' }).map((a) => [a.runId, a.botId, a.tool, a.input]),
    [[7, 'developer', 'Write', { file_path: 'a.txt' }]],
  );
  const decided = approvals.decide(seen[0].id, true);
  assert.equal(decided?.status, 'approved');
  assert.ok(decided?.decidedAt);
  assert.equal(await waiting, true);
  assert.deepEqual(
    seen.map((a) => a.status),
    ['pending', 'approved'],
  );
});

test('거절하면 false, 두 번 정하면 409, 다른 사람의 요청은 없는 것으로 본다', async () => {
  const { db, approvals } = setup();
  let id = 0;
  const waiting = approvals.request(1, 'assistant', 'Edit', {}, '이유', (a) => {
    id = a.id;
  });
  assert.equal(new ApprovalService(db, 2).decide(id, true), undefined);
  assert.equal(approvals.decide(id, false)?.status, 'denied');
  assert.equal(await waiting, false);
  assert.throws(
    () => approvals.decide(id, true),
    (e: AppError) => e.kind === 'conflict' && e.code === 'already_decided',
  );
  assert.equal(approvals.decide(9999, true), undefined);
});

test('정해진 시간 안에 답이 없으면 만료되고 false로 풀린다', async () => {
  const { approvals } = setup(10);
  const seen: string[] = [];
  assert.equal(
    await approvals.request(1, 'assistant', 'Write', {}, '이유', (a) => seen.push(a.status)),
    false,
  );
  assert.deepEqual(seen, ['pending', 'expired']);
  assert.equal(approvals.list()[0].status, 'expired');
});

test('서버가 다시 뜰 때 남은 pending은 만료로 닫는다', () => {
  const { db, approvals } = setup();
  void approvals.request(1, 'assistant', 'Write', {}, '이유');
  assert.equal(new ApprovalService(db, 0).expireStale(), 1);
  assert.deepEqual(approvals.list({ status: 'pending' }), []);
});

test('expireRun은 그 실행의 pending만 만료로 닫고 기다리던 요청을 false로 푼다', async () => {
  const { approvals } = setup();
  const seen: string[] = [];
  const mine = approvals.request(1, 'assistant', 'Write', {}, '이유', (a) => seen.push(a.status));
  void approvals.request(2, 'assistant', 'Write', {}, '이유');
  assert.equal(approvals.expireRun(1), 1);
  assert.equal(await mine, false);
  assert.deepEqual(seen, ['pending', 'expired']);
  assert.deepEqual(
    approvals.list().map((a) => [a.runId, a.status]),
    [
      [2, 'pending'],
      [1, 'expired'],
    ],
  );
  assert.equal(approvals.expireRun(1), 0, '이미 닫힌 건 다시 닫지 않는다');
});

test('만료 타이머가 아직 실행되지 않아도 기한부터 승인을 거부하고 한 번만 알린다', async () => {
  const { approvals } = setup(1000);
  for (const elapsed of [999, 1000, 1001]) {
    const seen: Approval[] = [];
    const waiting = approvals.request(1, 'developer', 'Write', {}, '이유', (a) => seen.push(a), 100);
    const decide = () => approvals.decide(seen[0].id, true, 100 + elapsed);
    const expired = elapsed >= 1000;
    if (expired) assert.throws(decide, (e: AppError) => e.code === 'already_decided');
    else assert.equal(decide()?.status, 'approved');
    assert.equal(await waiting, !expired);
    assert.throws(decide);
    const statuses = seen.map((a) => a.status);
    assert.deepEqual(statuses, ['pending', expired ? 'expired' : 'approved']);
  }
});
