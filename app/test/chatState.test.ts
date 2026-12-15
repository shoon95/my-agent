import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Task } from '../src/features/chat/api.ts';
import { type ChatAction, type ChatState, initialChatState, isBusy, lastMessage, reduce } from '../src/features/chat/state.ts';

const msg = (id: number, botId: string, role: Message['role'] = 'assistant'): Message => ({ id, botId, role, text: `m${id}`, createdAt: id });
const ev = (name: string, data: unknown): ChatAction => ({ type: 'event', name, data });
const run = (id: number, botId: string, status: string) => ev('run', { botId, runId: id, run: { id, botId, status } });
const play = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(reduce, from);

test('두 봇이 동시에 답해도 글 조각이 각자의 대화로 간다', () => {
  const s = play([
    ev('user', { botId: 'assistant', runId: 1, message: msg(1, 'assistant', 'user') }),
    run(1, 'assistant', 'running'),
    ev('user', { botId: 'researcher', runId: 2, message: msg(2, 'researcher', 'user') }),
    run(2, 'researcher', 'running'),
    ev('text', { botId: 'assistant', runId: 1, text: '안' }),
    ev('text', { botId: 'researcher', runId: 2, text: '조사' }),
    ev('text', { botId: 'assistant', runId: 1, text: '녕' }),
  ]);
  assert.deepEqual(s.threads.assistant.live, { 1: { text: '안녕', status: 'running' } });
  assert.deepEqual(s.threads.researcher.live, { 2: { text: '조사', status: 'running' } });
  assert.equal(isBusy(s.threads.assistant), true);

  const after = play([ev('done', { botId: 'assistant', runId: 1, message: msg(3, 'assistant') }), run(1, 'assistant', 'done')], s);
  assert.equal(isBusy(after.threads.assistant), false);
  assert.equal(lastMessage(after.threads.assistant)?.id, 3);
  assert.equal(isBusy(after.threads.researcher), true);
});

test('같은 메시지가 REST와 이벤트로 두 번 와도 한 번만 남고 id 순서를 지킨다', () => {
  const s = play([
    ev('user', { botId: 'assistant', runId: 1, message: msg(5, 'assistant', 'user') }),
    { type: 'loaded', epoch: 0, botId: 'assistant', messages: [msg(4, 'assistant'), msg(5, 'assistant', 'user')] },
    ev('user', { botId: 'assistant', runId: 1, message: msg(5, 'assistant', 'user') }),
  ]);
  assert.deepEqual(s.threads.assistant.messages.map((m) => m.id), [4, 5]);
  assert.equal(s.threads.assistant.loaded, true);
});

test('실패한 실행은 쓰던 글을 지우고 오류를 남기며, 다음 메시지가 오류를 지운다', () => {
  const s = play([
    run(1, 'assistant', 'queued'),
    ev('text', { botId: 'assistant', runId: 1, text: '반쯤' }),
    ev('error', { botId: 'assistant', runId: 1, message: '실패했어요' }),
    run(1, 'assistant', 'failed'),
  ]);
  assert.deepEqual(s.threads.assistant.live, {});
  assert.equal(s.threads.assistant.error, '실패했어요');
  const next = reduce(s, ev('user', { botId: 'assistant', runId: 2, message: msg(9, 'assistant', 'user') }));
  assert.equal(next.threads.assistant.error, null);
});

test('reset은 다시 읽게 하고, runs는 도는 실행만 남긴다', () => {
  const s = play([
    { type: 'loaded', epoch: 0, botId: 'assistant', messages: [msg(1, 'assistant')] },
    run(7, 'assistant', 'running'),
    ev('text', { botId: 'assistant', runId: 7, text: '쓰는 중' }),
    { type: 'reset' },
  ]);
  assert.equal(s.threads.assistant.loaded, false);
  assert.deepEqual(s.threads.assistant.live, {});
  assert.equal(s.threads.assistant.messages.length, 1);

  const withRuns = reduce(s, { type: 'runs', epoch: s.epoch, runs: [{ id: 8, botId: 'researcher', status: 'queued' }] });
  assert.deepEqual(withRuns.threads.researcher.live, { 8: { text: '', status: 'queued' } });
  assert.equal(isBusy(withRuns.threads.assistant), false);
});

test('모르는 이벤트와 botId 없는 데이터는 상태를 바꾸지 않는다', () => {
  const s = play([run(1, 'assistant', 'running')]);
  assert.equal(reduce(s, ev('approval', { botId: 'assistant', runId: 1 })), s);
  assert.equal(reduce(s, ev('text', { text: 'x' })), s);
  assert.equal(reduce(s, ev('text', 'not json')), s);
});

test('reset 뒤 /v1/runs 응답보다 먼저 끝난 실행은 되살아나지 않고, reset 뒤 시작한 실행의 글은 남는다', () => {
  const s = play([
    run(7, 'assistant', 'running'),
    { type: 'reset' },
    // 응답이 오기 전에 7은 끝나고, 9가 새로 시작해 글을 쓴다.
    ev('done', { botId: 'assistant', runId: 7, message: msg(3, 'assistant') }),
    run(9, 'researcher', 'running'),
    ev('text', { botId: 'researcher', runId: 9, text: '쓰는 중' }),
  ]);
  // 응답은 7이 끝나기 전에 만들어졌다.
  const after = reduce(s, {
    type: 'runs',
    epoch: s.epoch,
    runs: [
      { id: 7, botId: 'assistant', status: 'running' },
      { id: 9, botId: 'researcher', status: 'queued' },
      { id: 11, botId: 'writer', status: 'queued' },
    ],
  });
  assert.equal(isBusy(after.threads.assistant), false);
  assert.deepEqual(after.threads.researcher.live, { 9: { text: '쓰는 중', status: 'running' } });
  assert.deepEqual(after.threads.writer.live, { 11: { text: '', status: 'queued' } });
});

test('run 이벤트로 실패한 실행도 늦게 온 /v1/runs 응답이 되살리지 않는다', () => {
  const s = play([{ type: 'reset' }, run(4, 'assistant', 'failed')]);
  const after = reduce(s, { type: 'runs', epoch: s.epoch, runs: [{ id: 4, botId: 'assistant', status: 'running' }] });
  assert.equal(isBusy(after.threads.assistant), false);
});

test('이전 reset 때 보낸 /v1/runs 응답은 다음 reset 뒤에 와도 버린다', () => {
  const first = play([{ type: 'reset' }]);
  const s = play([{ type: 'reset' }], first);
  const after = reduce(s, { type: 'runs', epoch: first.epoch, runs: [{ id: 4, botId: 'assistant', status: 'running' }] });
  assert.equal(after, s);
});

test('reset 전에 보낸 메시지 요청의 응답은 대화를 읽음으로 만들지 않는다', () => {
  const before = initialChatState.epoch;
  const s = play([{ type: 'reset' }, { type: 'loaded', epoch: before, botId: 'assistant', messages: [msg(1, 'assistant')] }]);
  assert.equal(s.threads.assistant, undefined);
  const fresh = reduce(s, { type: 'loaded', epoch: s.epoch, botId: 'assistant', messages: [msg(1, 'assistant')] });
  assert.equal(fresh.threads.assistant.loaded, true);
});

test('reset마다 epoch가 올라 읽기에 실패했던 대화도 다시 읽을 수 있다', () => {
  const s = play([ev('user', { botId: 'assistant', runId: 1, message: msg(1, 'assistant', 'user') })]);
  assert.equal(s.threads.assistant.loaded, false);
  const after = reduce(s, { type: 'reset' });
  assert.equal(after.epoch, s.epoch + 1);
  assert.equal(after.threads.assistant.loaded, false);
});

test('reset은 끝나지 않은 할 일을 지우고, 진행 중 할 일 응답을 합치되 reset 뒤 이벤트를 덮지 않는다', () => {
  const task = (id: number, status: Task['status']): Task => ({
    id,
    botId: 'researcher',
    fromBotId: 'assistant',
    title: `t${id}`,
    status,
    result: null,
    createdAt: id,
    updatedAt: id,
  });
  const s = play([
    ev('task', { botId: 'assistant', runId: 1, task: task(1, 'running') }),
    ev('task', { botId: 'assistant', runId: 1, task: task(2, 'done') }),
    ev('task', { botId: 'assistant', runId: 1, task: task(3, 'waiting_approval') }),
    { type: 'reset' },
  ]);
  assert.deepEqual(Object.keys(s.threads.assistant.tasks), ['2']);

  const withEvent = reduce(s, ev('task', { botId: 'assistant', runId: 1, task: task(3, 'done') }));
  const after = reduce(withEvent, { type: 'tasks', epoch: s.epoch, tasks: [task(1, 'running'), task(3, 'waiting_approval')] });
  assert.equal(after.threads.assistant.tasks[1].status, 'running');
  assert.equal(after.threads.assistant.tasks[3].status, 'done');
  assert.equal(after.threads.researcher, undefined, '일을 맡은 봇이 아니라 맡긴 봇의 대화에 둔다');
  assert.equal(reduce(withEvent, { type: 'tasks', epoch: s.epoch - 1, tasks: [task(1, 'running')] }), withEvent);
});

test('message가 null인 user·done 이벤트는 무시한다', () => {
  const s = play([run(1, 'assistant', 'running')]);
  assert.equal(reduce(s, ev('user', { botId: 'assistant', runId: 1, message: null })), s);
  assert.equal(reduce(s, ev('done', { botId: 'assistant', runId: 1, message: null })), s);
});

test('개발 작업 결과는 상태 알림과 구분해 한 번만 추가하고, 진행 중인 답은 그대로 둔다', () => {
  const botId = 'developer';
  const message = msg(9, botId);
  const start = play([run(2, botId, 'running'), ev('text', { botId, runId: 2, text: '작성 중' })]);
  assert.equal(reduce(start, ev('job', { botId, job: { id: 5 } })), start);
  const report = ev('job', { botId, message, job: { id: 5 } });
  const live = play([report, report], start);
  assert.deepEqual(live.threads[botId].messages, [message]);
  assert.deepEqual(live.threads[botId].live, start.threads[botId].live);
  const loaded = reduce(live, { type: 'loaded', epoch: 0, botId, messages: [message] });
  assert.deepEqual(loaded.threads[botId].messages, [message]);
});
