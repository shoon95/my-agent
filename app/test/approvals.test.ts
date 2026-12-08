import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Approval } from '../src/features/approvals/api.ts';
import { approvalRows, findFocus, inputLines, parseFocusId, timeLeft, toolLabel } from '../src/features/approvals/format.ts';
import { pendingApprovals, settledApprovals, shownStatus, threadApprovals } from '../src/features/approvals/state.ts';
import { type ChatAction, type ChatState, initialChatState, reduce } from '../src/features/chat/state.ts';

const approval = (id: number, status: Approval['status'] = 'pending', extra: Partial<Approval> = {}): Approval => ({
  id,
  runId: 7,
  botId: 'assistant',
  tool: 'Write',
  input: { file_path: 'a.txt', content: 'hi' },
  reason: '쓸 때마다 승인',
  status,
  createdAt: 1000 + id,
  expiresAt: 100_000 + id,
  decidedAt: status === 'pending' ? null : 2000 + id,
  ...extra,
});
const ev = (botId: string, a: Approval): ChatAction => ({ type: 'event', name: 'approval', data: { botId, runId: a.runId, approval: a } });
const play = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(reduce, from);

test('승인은 만들어질 때 대화에 뜨고, 승인·만료 알림이 오면 정해진 상태로 바뀐다', () => {
  const s = play([ev('assistant', approval(1)), ev('assistant', approval(2))]);
  assert.deepEqual(pendingApprovals(s.approvals).map((a) => a.id), [1, 2]);
  assert.deepEqual(threadApprovals(s.approvals, 'assistant').map((a) => a.id), [1, 2]);

  const after = play([ev('assistant', approval(1, 'approved')), ev('assistant', approval(2, 'expired'))], s);
  assert.deepEqual(pendingApprovals(after.approvals), []);
  assert.equal(after.approvals[1].status, 'approved');
  assert.equal(after.approvals[2].status, 'expired');
  // 정해진 뒤에도 대화에는 결과 카드로 남는다.
  assert.equal(threadApprovals(after.approvals, 'assistant').length, 2);
  assert.deepEqual(settledApprovals(after.approvals).map((a) => a.id), [2, 1]);
});

test('정해진 승인은 늦게 온 pending으로 되돌아가지 않는다', () => {
  const s = play([ev('assistant', approval(1, 'denied')), ev('assistant', approval(1))]);
  assert.equal(s.approvals[1].status, 'denied');
  const rest = reduce(s, { type: 'approvals', epoch: s.epoch, approvals: [approval(1)] });
  assert.equal(rest.approvals[1].status, 'denied');
});

test('reset은 기다리는 승인만 지우고 REST가 다시 채운다. reset 전 응답의 pending은 버리고 정해진 상태는 받는다', () => {
  const s = play([ev('assistant', approval(1)), ev('assistant', approval(2, 'approved')), { type: 'reset' }]);
  assert.deepEqual(Object.keys(s.approvals), ['2']);
  assert.deepEqual(Object.keys(reduce(s, { type: 'approvals', epoch: s.epoch, approvals: [approval(3)] }).approvals), ['2', '3']);

  assert.equal(reduce(s, { type: 'approvals', epoch: s.epoch - 1, approvals: [approval(4)] }), s);
  const decided = reduce(s, { type: 'approvals', epoch: s.epoch - 1, approvals: [approval(4, 'approved')] });
  assert.equal(decided.approvals[4].status, 'approved');
  // pending으로 본 적 없는 승인은 대화에 띄우지 않는다(승인 화면의 지난 요청에만).
  assert.deepEqual(threadApprovals(decided.approvals, 'assistant'), []);

  // reset 뒤 이벤트로 받은 승인은 그보다 늦게 온 REST 목록에 없어도 남는다.
  const live = reduce(s, ev('assistant', approval(5)));
  assert.equal(reduce(live, { type: 'approvals', epoch: s.epoch, approvals: [] }).approvals[5].status, 'pending');
});

test('일을 맡은 봇이 물은 승인은 실행을 시작한 봇의 대화에 뜬다', () => {
  const delegated = approval(6, 'pending', { botId: 'researcher' });
  const s = play([ev('assistant', delegated)]);
  assert.equal(threadApprovals(s.approvals, 'assistant').length, 1);
  assert.equal(threadApprovals(s.approvals, 'researcher').length, 0);

  // REST로만 받은 승인은 도는 실행 목록에서 대화 봇을 찾는다.
  const viaRest = play([
    { type: 'reset' },
    { type: 'runs', epoch: 1, runs: [{ id: 7, botId: 'assistant', status: 'running' }] },
    { type: 'approvals', epoch: 1, approvals: [delegated] },
  ]);
  assert.equal(threadApprovals(viaRest.approvals, 'assistant').length, 1);
});

test('잘못된 승인 데이터는 상태를 바꾸지 않는다', () => {
  const s = play([ev('assistant', approval(1))]);
  assert.equal(reduce(s, { type: 'event', name: 'approval', data: { botId: 'assistant', runId: 7 } }), s);
  assert.equal(reduce(s, { type: 'event', name: 'approval', data: { botId: 'assistant', runId: 7, approval: { id: 'x' } } }), s);
});

test('만료 시각이 지난 pending은 서버 알림 전에도 만료로 보이고, 남은 시간은 분 단위로 올림한다', () => {
  const a = approval(1, 'pending', { expiresAt: 5000 });
  assert.equal(shownStatus(a, 4999), 'pending');
  assert.equal(shownStatus(a, 5000), 'expired');
  assert.equal(shownStatus(approval(2, 'approved', { expiresAt: 5000 }), 9999), 'approved');
  assert.equal(timeLeft(10_000, 10_000), null);
  assert.equal(timeLeft(70_000, 10_000), '1분 안에 만료돼요');
  assert.equal(timeLeft(29 * 60_000 + 1, 0), '30분 남았어요');
  assert.equal(timeLeft(90 * 60_000, 0), '1시간 30분 남았어요');
  assert.equal(timeLeft(120 * 60_000, 0), '2시간 남았어요');
});

test('입력은 이름: 값 줄로, 값은 바꾸지 않고 보인다', () => {
  assert.deepEqual(inputLines({ file_path: '/tmp/a.txt', content: '첫 줄\n둘째 줄', mode: 3, force: true, extra: null }), [
    { key: 'file_path', label: '파일', value: '/tmp/a.txt' },
    { key: 'content', label: '내용', value: '첫 줄\n둘째 줄' },
    { key: 'mode', label: 'mode', value: '3' },
    { key: 'force', label: 'force', value: '예' },
    { key: 'extra', label: 'extra', value: '없음' },
  ]);
  assert.deepEqual(inputLines({ schedule: { kind: 'daily', time: '08:00' } })[0].value, '{\n  "kind": "daily",\n  "time": "08:00"\n}');
  assert.deepEqual(inputLines('그냥 글'), [{ key: '', label: '입력', value: '그냥 글' }]);
  assert.deepEqual(inputLines(null), []);
  assert.deepEqual(inputLines({}), []);
  assert.equal(toolLabel('mcp__routines__routine_delete'), '루틴 지우기');
  assert.equal(toolLabel('mcp__other__thing'), 'mcp__other__thing');
});

test('라우트의 승인 id는 양의 정수만 받는다', () => {
  assert.equal(parseFocusId('12'), 12);
  assert.equal(parseFocusId(['34', '56']), 34);
  for (const bad of [undefined, '', '0', '-1', '1.5', 'abc', '12abc', '99999999999999999999']) assert.equal(parseFocusId(bad), null, String(bad));
});

test('승인 화면은 기다리는 요청, 지난 요청 순서이고 라우트로 받은 승인을 찾는다', () => {
  const pending = [approval(3)].map((a) => ({ ...a, threadBotId: null, seenPending: true }));
  const settled = [approval(1, 'approved')].map((a) => ({ ...a, threadBotId: null, seenPending: false }));
  const rows = approvalRows(pending, settled, false);
  assert.deepEqual(rows.map((r) => r.key), ['h-pending', 'a-3', 'h-settled', 'a-1']);
  assert.deepEqual(findFocus(rows, 1, true), { kind: 'found', index: 3 });
  assert.deepEqual(findFocus(rows, null, true), { kind: 'none' });
  assert.deepEqual(findFocus(rows, 9, false), { kind: 'waiting' });
  assert.deepEqual(findFocus(rows, 9, true), { kind: 'missing' });

  const empty = approvalRows([], [], false);
  assert.deepEqual(empty.map((r) => r.kind), ['header', 'empty', 'header', 'empty']);
  assert.equal((approvalRows([], [], true)[1] as { text: string }).text, '불러오는 중이에요.');
});
