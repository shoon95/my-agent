import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LimitStatus } from '../src/features/usage/api.ts';
import { keepSaved, limitDraft, validateLimit } from '../src/features/usage/form.ts';
import { canManageLimits, formatRemaining, formatResetsAt, limitView, memberSummary, resetPassed, usedRatio } from '../src/features/usage/format.ts';
import { sendFailure } from '../src/features/chat/state.ts';
import { routeForPush } from '../src/features/push/route.ts';

const now = new Date(2026, 11, 9, 15, 0).getTime();
const midnight = new Date(2026, 11, 10, 0, 0).getTime();
const limit = (p: Partial<LimitStatus> = {}): LimitStatus => ({
  dailyUsd: 2,
  custom: false,
  usedUsd: 0.5,
  remainingUsd: 1.5,
  resetsAt: midnight,
  exceeded: false,
  ...p,
});

test('다시 열리는 시각은 기기 시간대로 오늘·내일·날짜를 붙여 보인다', () => {
  assert.equal(formatResetsAt(midnight, now), '내일 오전 12:00');
  assert.equal(formatResetsAt(new Date(2026, 11, 9, 21, 30).getTime(), now), '오늘 오후 9:30');
  assert.equal(formatResetsAt(new Date(2026, 11, 11, 9, 0).getTime(), now), '12월 11일 오전 9:00');
});

test('한도가 남았으면 남은 금액·쓴 비율·한도 출처·다시 열리는 시각을 보이고 안내는 없다', () => {
  const v = limitView(limit(), now);
  assert.equal(v.headline, '$1.50 남음');
  assert.equal(v.ratio, 0.25);
  assert.equal(v.notice, null);
  assert.deepEqual(v.rows, [
    { label: '오늘 쓴 금액', value: '$0.50' },
    { label: '하루 한도', value: '$2.00', note: '기본 한도' },
    { label: '다시 열리는 시각', value: '내일 오전 12:00' },
  ]);
});

test('다 썼으면 막대가 가득 차고 다시 열리는 시각을 담은 안내가 보인다', () => {
  const v = limitView(limit({ custom: true, dailyUsd: 1, usedUsd: 1.2, remainingUsd: 0, exceeded: true }), now);
  assert.equal(v.headline, '$0.00 남음');
  assert.equal(v.ratio, 1);
  assert.equal(v.notice, '오늘 한도를 다 썼어요. 내일 오전 12:00에 다시 열려요.');
  assert.equal(v.rows[1].note, '관리자가 정한 한도');
});

test('한도가 없으면 "한도 없음"이고 막대와 다시 열리는 시각을 보이지 않는다', () => {
  const v = limitView(limit({ dailyUsd: null, remainingUsd: null }), now);
  assert.equal(v.headline, '한도 없음');
  assert.equal(v.ratio, null);
  assert.deepEqual(v.rows.map((r) => r.label), ['오늘 쓴 금액', '하루 한도']);
  assert.equal(v.rows[1].value, '한도 없음');
  assert.equal(v.rows[1].note, undefined);
  // 관리자가 이 회원만 한도 없음으로 정했으면 그렇게 밝힌다.
  assert.equal(limitView(limit({ dailyUsd: null, remainingUsd: null, custom: true }), now).rows[1].note, '관리자가 정한 한도');
});

test('한도 0은 처음부터 다 쓴 것으로 본다', () => {
  assert.equal(usedRatio(limit({ dailyUsd: 0, usedUsd: 0, remainingUsd: 0, exceeded: true })), 1);
});

test('한도가 $0이면 기다려도 열리지 않으니 한도를 올려야 한다고 알리고, 다시 열리는 시각을 숨긴다', () => {
  const zero = (custom: boolean) => limitView(limit({ dailyUsd: 0, custom, usedUsd: 0, remainingUsd: 0, exceeded: true }), now);
  assert.equal(zero(true).notice, '하루 한도가 $0이라 쓸 수 없어요. 관리자가 한도를 올려야 쓸 수 있어요.');
  // 기본 한도가 $0이어도 관리자가 이 구성원의 한도만 정해 풀 수 있다.
  assert.match(zero(false).notice ?? '', /관리자가 이 구성원의 한도를 정하거나 서버 운영자가 기본 한도를 올려야/);
  assert.ok(!zero(true).rows.some((r) => r.label === '다시 열리는 시각'));
  assert.doesNotMatch(zero(true).notice ?? '', /다시 열려요/);
});

test('화면을 연 채 자정이 지나면 다시 읽을 때다(한도가 없어도 오늘 쓴 금액을 고친다)', () => {
  assert.equal(resetPassed(limit(), now), false);
  assert.equal(resetPassed(limit(), midnight), true);
  assert.equal(resetPassed(limit({ dailyUsd: null, remainingUsd: null }), midnight + 1), true);
});

test('구성원 한도: 저장 전에 보낸 읽기가 늦게 와도 저장값을 남기고, 저장 뒤에 시작한 읽기만 저장값을 대신한다', () => {
  // 읽기 1번이 도는 중에 저장이 끝났다(at=1). 늦게 온 1번 목록은 저장 전 값이다.
  const saved = { 7: { value: '$5', at: 1 } };
  assert.deepEqual(keepSaved(saved, 1), saved);
  // 저장 뒤에 시작한 2번 읽기는 서버의 지금 값이라 저장값을 버린다.
  assert.deepEqual(keepSaved(saved, 2), {});
});

test('구성원 한 줄 요약은 한도가 없으면 남은 금액을 빼고, 1센트 미만은 넷째 자리까지 보인다', () => {
  assert.equal(memberSummary(limit()), '오늘 $0.50 · 남음 $1.50');
  assert.equal(memberSummary(limit({ dailyUsd: null, remainingUsd: null, usedUsd: 0.0042 })), '오늘 $0.0042');
});

test('한도 입력: 비우면 기본값으로 되돌리고, 한도 없음은 null, 숫자는 0~10000·소수 둘째 자리까지', () => {
  assert.deepEqual(validateLimit({ amount: '  ', noLimit: false }), { ok: true, change: { kind: 'reset' } });
  assert.deepEqual(validateLimit({ amount: '3', noLimit: true }), { ok: true, change: { kind: 'set', dailyUsd: null } });
  assert.deepEqual(validateLimit({ amount: '2.5', noLimit: false }), { ok: true, change: { kind: 'set', dailyUsd: 2.5 } });
  assert.deepEqual(validateLimit({ amount: '$ 0', noLimit: false }), { ok: true, change: { kind: 'set', dailyUsd: 0 } });
  // $만 남기고 저장하면 기본값으로 되돌리지 않고 형식 오류
  assert.equal(validateLimit({ amount: '$', noLimit: false }).ok, false);
  assert.equal(validateLimit({ amount: ' $ ', noLimit: false }).ok, false);
  assert.deepEqual(validateLimit({ amount: '10000', noLimit: false }), { ok: true, change: { kind: 'set', dailyUsd: 10000 } });
  for (const amount of ['10000.01', '-1', 'abc', '1.234', '1e3', '1,000', '.5'])
    assert.equal(validateLimit({ amount, noLimit: false }).ok, false, amount);
  const bad = validateLimit({ amount: 'abc', noLimit: false });
  assert.ok(!bad.ok && bad.error.includes('10,000'));
});

test('한도 칸은 따로 정한 값만 채우고, 기본값을 쓰는 구성원은 비워 둔다', () => {
  assert.deepEqual(limitDraft({ custom: false, dailyUsd: 2 }), { amount: '', noLimit: false });
  assert.deepEqual(limitDraft({ custom: true, dailyUsd: 5 }), { amount: '5', noLimit: false });
  assert.deepEqual(limitDraft({ custom: true, dailyUsd: null }), { amount: '', noLimit: true });
});

test('대화 보내기가 하루 한도로 거절되면 일반 오류와 나눠 서버 문구를 그대로 보인다', () => {
  const apiError = (code: string, message: string) => Object.assign(new Error(message), { status: 429, code });
  assert.deepEqual(sendFailure(apiError('daily_limit', '오늘 쓸 수 있는 한도를 다 썼어요. 00:00에 다시 열려요.')), {
    message: '오늘 쓸 수 있는 한도를 다 썼어요. 00:00에 다시 열려요.',
    limit: true,
  });
  assert.deepEqual(sendFailure(apiError('too_many', '잠시 뒤 다시 보내 주세요.')), { message: '잠시 뒤 다시 보내 주세요.', limit: false });
  assert.deepEqual(sendFailure(new Error('boom')), { message: '보내지 못했어요.', limit: false });
  assert.deepEqual(sendFailure('x'), { message: '보내지 못했어요.', limit: false });
});

test('구성원 한도 메뉴는 /v1/me의 admin이 true일 때만 보인다', () => {
  assert.equal(canManageLimits({ admin: true }), true);
  for (const me of [{ admin: false }, {}, { admin: 'true' }, null, undefined]) assert.equal(canManageLimits(me), false);
});

test('한도 알림을 누르면 사용량 화면을 연다', () => {
  assert.deepEqual(routeForPush({ type: 'daily_limit' }), { pathname: '/usage' });
});

test('남은 금액은 센트 아래를 버려 실제보다 많아 보이지 않는다', () => {
  assert.equal(formatRemaining(0.9976), '$0.99');
  assert.equal(formatRemaining(1.5), '$1.50');
  assert.equal(formatRemaining(0.29), '$0.29');
  assert.equal(formatRemaining(0.001), '$0.0010');
  assert.equal(formatRemaining(0), '$0.00');
  assert.equal(memberSummary(limit({ dailyUsd: 1, usedUsd: 0.0024, remainingUsd: 0.9976 })), '오늘 $0.0024 · 남음 $0.99');
});
