import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '../src/lib/api.ts';
import { type ChatAction, type ChatState, initialChatState, isBusy, lastMessage, reduce } from '../src/lib/chatState.ts';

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
    { type: 'loaded', botId: 'assistant', messages: [msg(4, 'assistant'), msg(5, 'assistant', 'user')] },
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
    { type: 'loaded', botId: 'assistant', messages: [msg(1, 'assistant')] },
    run(7, 'assistant', 'running'),
    ev('text', { botId: 'assistant', runId: 7, text: '쓰는 중' }),
    { type: 'reset' },
  ]);
  assert.equal(s.threads.assistant.loaded, false);
  assert.deepEqual(s.threads.assistant.live, {});
  assert.equal(s.threads.assistant.messages.length, 1);

  const withRuns = reduce(s, { type: 'runs', runs: [{ id: 8, botId: 'researcher', status: 'queued' }] });
  assert.deepEqual(withRuns.threads.researcher.live, { 8: { text: '', status: 'queued' } });
  assert.equal(isBusy(withRuns.threads.assistant), false);
});

test('모르는 이벤트와 botId 없는 데이터는 상태를 바꾸지 않는다', () => {
  const s = play([run(1, 'assistant', 'running')]);
  assert.equal(reduce(s, ev('approval', { botId: 'assistant', runId: 1 })), s);
  assert.equal(reduce(s, ev('text', { text: 'x' })), s);
  assert.equal(reduce(s, ev('text', 'not json')), s);
});
