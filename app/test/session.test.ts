import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSavedUser, shouldDropToken, userKey } from '../src/features/auth/session.ts';

test('세션이 끝났을 때(401)만 토큰을 지우고, 오프라인이면 남긴다', () => {
  assert.equal(shouldDropToken({ status: 401, code: 'unauthorized' }), true);
  assert.equal(shouldDropToken({ status: 0, code: 'offline' }), false);
  assert.equal(shouldDropToken({ status: 500 }), false);
  assert.equal(shouldDropToken(new Error('network')), false);
  assert.equal(shouldDropToken(null), false);
});

test('온보딩·얼굴 색 저장 키는 회원마다 다르다', () => {
  assert.notEqual(userKey('onboarded', 1), userKey('onboarded', 2));
  assert.equal(userKey('assistant_avatar', 7), 'assistant_avatar_7');
});

test('저장해 둔 회원 정보는 모양이 맞을 때만 읽는다(오프라인 시작용)', () => {
  assert.deepEqual(parseSavedUser('{"id":3,"email":"a@example.invalid","name":"민지"}'), {
    id: 3,
    email: 'a@example.invalid',
    name: '민지',
  });
  assert.equal(parseSavedUser(null), null);
  assert.equal(parseSavedUser('not json'), null);
  assert.equal(parseSavedUser('null'), null);
  assert.equal(parseSavedUser('{"id":"3","email":"a","name":"b"}'), null);
});
