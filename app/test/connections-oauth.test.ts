import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchProblem, FETCH_TEXT } from '../src/features/connections/form.ts';
import {
  authSession, finishFailure, finishOnce, holdForSession, isOAuthOutcome, isOAuthReturn, OAUTH_TEXT, oauthErrorText, oauthReturnOf, oauthStep,
  oauthView, parseOAuthReturn, sessionStep
} from '../src/features/connections/oauth.ts';

const H = 'A'.repeat(20) + '_-' + 'z9'.repeat(10);
const back = (q: string) => `myagent://oauth?${q}`;

test('돌아온 주소: 연결 id·결과·handle을 읽고, 다른 주소·모르는 결과는 버린다', () => {
  assert.deepEqual(parseOAuthReturn(back(`connection=7&result=authorized&handle=${H}`)), { connection: 7, result: 'authorized', handle: H });
  assert.deepEqual(parseOAuthReturn(back('result=expired')), { connection: null, result: 'expired', handle: null });
  assert.deepEqual(parseOAuthReturn(`myagent:///oauth?connection=2&result=denied`), { connection: 2, result: 'denied', handle: null });
  assert.equal(parseOAuthReturn('myagent://other?result=authorized'), null);
  assert.equal(parseOAuthReturn('https://evil.example/oauth?result=authorized'), null);
  assert.equal(parseOAuthReturn(back('result=hacked')), null);
  // 모양이 틀린 handle·id는 없는 것으로 본다
  assert.deepEqual(parseOAuthReturn(back('connection=-1&result=authorized&handle=short')), { connection: null, result: 'authorized', handle: null });
  assert.deepEqual(oauthReturnOf({ connection: ['4', '5'], result: 'failed' }), { connection: 4, result: 'failed', handle: null });
  assert.ok(isOAuthReturn('/oauth?result=failed') && isOAuthReturn('myagent://oauth') && !isOAuthReturn('/oauthx'));
});

test('다음 할 일: authorized에 연결·handle이 있어야 finish, 아니면 결과 그대로', () => {
  const ok = parseOAuthReturn(back(`connection=7&result=authorized&handle=${H}`));
  assert.deepEqual(oauthStep(ok), { finish: { id: 7, handle: H } });
  assert.deepEqual(oauthStep(ok, 8), { done: 'failed' }, '다른 연결로 돌아온 값');
  assert.deepEqual(oauthStep(parseOAuthReturn(back('connection=7&result=authorized'))), { done: 'failed' });
  assert.deepEqual(oauthStep(parseOAuthReturn(back('connection=7&result=denied'))), { done: 'denied' });
  assert.deepEqual(oauthStep(null), { done: 'failed' });
});

test('로그인 창 결과: 성공이면 돌아온 주소, 닫았으면 그 사이 앱 링크로 온 주소, 둘 다 없으면 cancelled', () => {
  const url = back(`connection=3&result=authorized&handle=${H}`);
  assert.deepEqual(sessionStep({ type: 'success', url }, 3, null), { finish: { id: 3, handle: H } });
  assert.deepEqual(sessionStep({ type: 'dismiss' }, 3, url), { finish: { id: 3, handle: H } });
  assert.deepEqual(sessionStep({ type: 'cancel' }, 3, null), { done: 'cancelled' });
  assert.deepEqual(sessionStep({ type: 'success', url: back('connection=3&result=expired') }, 3, null), { done: 'expired' });
});

test('로그인 창이 열린 동안 온 앱 링크는 창 흐름이 받고, 닫힌 뒤에는 화면으로 연다', () => {
  const url = back('connection=1&result=denied');
  assert.equal(holdForSession(url), false, '창이 없으면 그대로 연다');
  authSession.begin();
  assert.equal(holdForSession('/bots'), false, '다른 주소는 그대로');
  assert.equal(holdForSession(url), true);
  assert.equal(authSession.end(), url);
  assert.equal(authSession.end(), null);
  assert.equal(holdForSession(url), false);
});

test('같은 handle은 한 번만 마치고, 두 번째는 첫 결과를 같이 받는다', async () => {
  let calls = 0;
  const fn = async () => ++calls;
  const [a, b] = await Promise.all([finishOnce('h1', fn), finishOnce('h1', fn)]);
  assert.deepEqual([a, b, calls], [1, 1, 1]);
  assert.equal(await finishOnce('h2', fn), 2);
});

test('결과·오류 코드는 고정 문구로 보이고, 모르는 코드는 기본 문구', () => {
  assert.ok(Object.values(OAUTH_TEXT).every((t) => t.length > 0));
  assert.ok(isOAuthOutcome('connected') && !isOAuthOutcome('authorized') && !isOAuthOutcome('toString'));
  assert.match(oauthErrorText('public_url_missing', 'x'), /운영자.*공개 주소/);
  assert.match(oauthErrorText('oauth_unsupported', 'x'), /토큰/);
  assert.match(oauthErrorText('oauth_expired', 'x'), /다시 로그인/);
  for (const code of ['secrets_unavailable', 'not_found', 'oauth_no_pkce', 'oauth_no_registration', 'oauth_bad_metadata', 'oauth_register_failed', 'oauth_unreachable', 'bad_url', 'private_address'])
    assert.notEqual(oauthErrorText(code, '기본'), '기본', code);
  assert.equal(oauthErrorText('weird', '기본'), '기본');
  assert.equal(oauthErrorText('constructor', '기본'), '기본');
  assert.deepEqual([finishFailure('oauth_expired'), finishFailure('oauth_invalid_grant'), finishFailure('offline')], ['expired', 'expired', 'failed']);
});

test('다시 받기의 oauth_reauth_required는 다시 로그인 까닭이다', () => {
  assert.equal(fetchProblem('oauth_reauth_required', 'x'), 'reauth');
  assert.match(FETCH_TEXT.reauth, /다시 로그인/);
});

test('버튼 상태: 로그인 전·연결됨·다시 로그인 필요', () => {
  assert.deepEqual(oauthView({ oauth: null }, null), { status: null, login: '로그인으로 연결', loginPrimary: false, disconnect: false, token: true });
  assert.equal(oauthView({ oauth: null }, 'auth').loginPrimary, true, '인증을 거절당하면 로그인을 앞세운다');
  const on = { oauth: { status: 'connected' as const, expiresAt: null } };
  assert.deepEqual(oauthView(on, null), { status: '로그인 연결됨', login: null, loginPrimary: false, disconnect: true, token: false });
  const again = { status: '다시 로그인 필요', login: '다시 로그인', loginPrimary: true, disconnect: true, token: false };
  assert.deepEqual(oauthView({ oauth: { status: 'reauth_required', expiresAt: 1 } }, null), again);
  assert.deepEqual(oauthView(on, 'reauth'), again, '다시 받기에서 알게 된 경우');
});
