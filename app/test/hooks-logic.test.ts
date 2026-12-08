import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginError, signupError } from '../src/features/auth/errors.ts';
import { savedAssistantName } from '../src/features/onboarding/name.ts';
import { ApiError } from '../src/shared/api/client.ts';

test('가입 실패는 오류 코드에 맞는 칸 아래에 보인다', () => {
  assert.deepEqual(signupError(new ApiError(400, 'bad_email', '이메일 확인')), { field: 'email', message: '이메일 확인' });
  assert.deepEqual(signupError(new ApiError(409, 'email_taken', '이미 가입')), { field: 'email', message: '이미 가입' });
  assert.deepEqual(signupError(new ApiError(400, 'weak_password', '8자 이상')), { field: 'password', message: '8자 이상' });
  assert.deepEqual(signupError(new ApiError(403, 'bad_signup_code', '코드 확인')), { field: 'code', message: '코드 확인' });
});

test('칸을 모르는 가입 실패는 폼 아래에, 서버 오류가 아니면 기본 문구로 보인다', () => {
  assert.deepEqual(signupError(new ApiError(0, 'offline', '연결 없음')), { field: undefined, message: '연결 없음' });
  assert.deepEqual(signupError(new Error('x')), { message: '가입하지 못했어요.' });
});

test('로그인 실패는 서버 문구를, 그 밖의 오류는 기본 문구를 보인다', () => {
  assert.equal(loginError(new ApiError(401, 'bad_login', '이메일이나 비밀번호가 달라요')), '이메일이나 비밀번호가 달라요');
  assert.equal(loginError(new TypeError('x')), '로그인하지 못했어요.');
});

test('온보딩은 회원이 정한 비서 이름만 미리 채운다(기본값 "비서"는 채우지 않는다)', () => {
  assert.equal(savedAssistantName([{ id: 'assistant', name: '모모' }]), '모모');
  assert.equal(savedAssistantName([{ id: 'assistant', name: '비서' }]), null);
  assert.equal(savedAssistantName([{ id: 'researcher', name: '리서처' }]), null);
});
