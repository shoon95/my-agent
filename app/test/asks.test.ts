import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ask } from '../src/features/asks/api.ts';
import { askError, chosenLabel, rememberText, shownAskStatus, threadAsks, upsertAsk } from '../src/features/asks/state.ts';
import { type ChatAction, initialChatState, reduce } from '../src/features/chat/state.ts';
import { routeForPush } from '../src/features/push/route.ts';

const ask = (id: number, status: Ask['status'] = 'pending', extra: Partial<Ask> = {}): Ask => ({
  id,
  botId: 'assistant',
  question: '내일 회의를 미룰까요?',
  options: [{ label: '미뤄 줘' }, { label: '그대로', remember: '회의는 미루지 않는다' }],
  status,
  answer: status === 'answered' ? 1 : null,
  createdAt: 1000 + id,
  expiresAt: 90_000 + id,
  answeredAt: status === 'answered' ? 2000 : null,
  ...extra,
});
const ev = (a: Ask): ChatAction => ({ type: 'event', name: 'ask', data: { botId: a.botId, ask: a } });
const play = (actions: ChatAction[]) => actions.reduce(reduce, initialChatState);

test('ask 이벤트로 받은 카드는 그 봇 대화에 뜨고, 답하면 같은 카드가 답함으로 바뀐다', () => {
  const s = play([ev(ask(1)), ev(ask(2, 'pending', { botId: 'researcher' })), ev(ask(1, 'answered'))]);
  assert.deepEqual(threadAsks(s.asks, 'assistant').map((a) => [a.id, a.status]), [[1, 'answered']]);
  assert.deepEqual(threadAsks(s.asks, 'researcher').map((a) => a.id), [2]);
});

test('끝난 카드는 기다림으로 되돌아가지 않고, 처음 보는 끝난 카드는 대화에 끼어들지 않는다', () => {
  let m = upsertAsk({}, ask(1, 'answered'));
  assert.deepEqual(threadAsks(m, 'assistant'), []);
  m = upsertAsk({}, ask(1));
  m = upsertAsk(m, ask(1, 'expired'));
  assert.equal(upsertAsk(m, ask(1)), m);
  assert.equal(upsertAsk(m, ask(1, 'answered')), m);
  assert.equal(upsertAsk(m, { id: 3 }), m);
  // 서버를 새로 만들어 같은 번호를 다시 쓰면 새 카드로 바꾼다.
  m = upsertAsk(m, ask(1, 'pending', { createdAt: 9999 }));
  assert.equal(m[1].status, 'pending');
});

test('reset은 기다리는 카드를 지우고, 그 전 epoch 응답은 끝난 상태만 받는다', () => {
  const s = play([ev(ask(1)), ev(ask(2)), ev(ask(2, 'answered')), { type: 'reset' }]);
  assert.deepEqual(Object.keys(s.asks), ['2']);
  const stale = reduce(s, { type: 'asks', epoch: 0, asks: [ask(3)] });
  assert.equal(stale, s);
  const fresh = reduce(s, { type: 'asks', epoch: s.epoch, asks: [ask(3)] });
  assert.deepEqual(threadAsks(fresh.asks, 'assistant').map((a) => a.id), [2, 3]);
});

test('기다리다 만료 시각이 지나면 서버 알림 전이라도 만료로 보인다', () => {
  const a = ask(1);
  assert.equal(shownAskStatus(a, a.expiresAt - 1), 'pending');
  assert.equal(shownAskStatus(a, a.expiresAt), 'expired');
  assert.equal(shownAskStatus(ask(2, 'answered'), Number.MAX_SAFE_INTEGER), 'answered');
});

test('기억할 문장이 있는 버튼만 "고르면 기억해요"를 붙이고, 고른 답의 이름을 찾는다', () => {
  const a = ask(1, 'answered');
  assert.equal(rememberText(a.options[0]), null);
  assert.equal(rememberText(a.options[1]), '고르면 기억해요: 회의는 미루지 않는다');
  assert.equal(chosenLabel(a), '그대로');
  assert.equal(chosenLabel(ask(2)), null);
  assert.equal(chosenLabel(ask(3, 'answered', { answer: 5 })), null);
});

test('답하기 오류 코드는 한국어 안내로 바뀐다', () => {
  assert.equal(askError('expired'), '시간이 지나 답할 수 없어요.');
  assert.equal(askError('already_answered'), '이미 답한 질문이에요.');
  assert.equal(askError('not_found'), '없는 질문이에요.');
  assert.match(askError('bad_choice'), /고를 수 없는 답/);
  assert.match(askError('daily_limit'), /오늘 쓸 수 있는 양/);
  assert.equal(askError(null), '답을 보내지 못했어요. 다시 눌러 주세요.');
});

test('묻기 카드 알림은 그 봇과의 대화로 연다', () => {
  assert.deepEqual(routeForPush({ type: 'ask', askId: 4, botId: 'researcher' }), { pathname: '/bot/[id]', params: { id: 'researcher' } });
  assert.equal(routeForPush({ type: 'ask', askId: 4 }), null);
  assert.equal(routeForPush({ type: 'ask', askId: 4, botId: '../approvals' }), null);
});
