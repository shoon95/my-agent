import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/infra/config.ts';

const TOKEN = 'a'.repeat(16);

test('SIGNUP_CODE이 없거나 짧으면 서버를 띄우지 않는다', () => {
  assert.throws(() => loadConfig({}), ConfigError);
  assert.throws(() => loadConfig({ SIGNUP_CODE: 'short' }), ConfigError);
});

test('기본값을 채운다', () => {
  const c = loadConfig({ SIGNUP_CODE: TOKEN });
  assert.equal(c.port, 8787);
  assert.equal(c.host, '127.0.0.1');
  assert.ok(c.dataDir.endsWith('data'));
});

test('빈 PORT는 기본 포트를 쓴다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, PORT: '' }).port, 8787);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, PORT: '  ' }).port, 8787);
});

test('PORT가 숫자가 아니면 거절한다', () => {
  assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, PORT: 'abc' }), ConfigError);
  assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, PORT: '70000' }), ConfigError);
});

test('MAX_CONCURRENT_RUNS는 기본 3이고 1~20 정수만 받는다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN }).maxConcurrentRuns, 3);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, MAX_CONCURRENT_RUNS: ' 5 ' }).maxConcurrentRuns, 5);
  for (const bad of ['0', '21', '2.5', 'abc']) {
    assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, MAX_CONCURRENT_RUNS: bad }), ConfigError);
  }
});

test('ROUTINE_DAILY_RUN_LIMIT는 기본 100이고 1~10000 정수만 받는다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN }).routineDailyRunLimit, 100);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, ROUTINE_DAILY_RUN_LIMIT: ' 30 ' }).routineDailyRunLimit, 30);
  for (const bad of ['0', '10001', '1.5', 'abc']) {
    assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, ROUTINE_DAILY_RUN_LIMIT: bad }), ConfigError);
  }
});

test('TRUSTED_PROXIES는 쉼표로 나누고 빈 칸은 버린다', () => {
  assert.deepEqual(loadConfig({ SIGNUP_CODE: TOKEN }).trustedProxies, []);
  assert.deepEqual(
    loadConfig({ SIGNUP_CODE: TOKEN, TRUSTED_PROXIES: ' 100.64.0.1, ,10.0.0.2 ' }).trustedProxies,
    ['100.64.0.1', '10.0.0.2'],
  );
});

test('EXPO_ACCESS_TOKEN은 있을 때만 쓰고 빈 값은 없는 것으로 본다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN }).expoAccessToken, undefined);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, EXPO_ACCESS_TOKEN: ' ' }).expoAccessToken, undefined);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, EXPO_ACCESS_TOKEN: 'abc' }).expoAccessToken, 'abc');
});

test('PUBLIC_URL은 끝 /를 떼고, 쿼리·아이디가 있거나 http(s)가 아니면 띄우지 않는다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN }).publicUrl, undefined);
  assert.equal(
    loadConfig({ SIGNUP_CODE: TOKEN, PUBLIC_URL: 'https://a.example.com/' }).publicUrl,
    'https://a.example.com',
  );
  for (const bad of [
    'a.example.com',
    'ftp://a.example.com',
    'https://a.example.com/?x=1',
    'https://u:p@a.example.com',
  ])
    assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, PUBLIC_URL: bad }), ConfigError);
});

test('DAILY_LIMIT_USD는 비우면 한도 없음이고 0~10000 숫자만 받는다. ADMIN_USER_IDS는 양의 정수만 받는다', () => {
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN }).dailyLimitUsd, undefined);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, DAILY_LIMIT_USD: ' ' }).dailyLimitUsd, undefined);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, DAILY_LIMIT_USD: ' 2.5 ' }).dailyLimitUsd, 2.5);
  assert.equal(loadConfig({ SIGNUP_CODE: TOKEN, DAILY_LIMIT_USD: '0' }).dailyLimitUsd, 0);
  for (const bad of ['-1', '10001', 'abc', 'Infinity']) {
    assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, DAILY_LIMIT_USD: bad }), ConfigError);
  }
  assert.deepEqual(loadConfig({ SIGNUP_CODE: TOKEN }).adminUserIds, []);
  assert.deepEqual(loadConfig({ SIGNUP_CODE: TOKEN, ADMIN_USER_IDS: ' 1, ,12' }).adminUserIds, [1, 12]);
  for (const bad of ['0', '-1', '1.5', 'boss@example.invalid', '1e3']) {
    assert.throws(() => loadConfig({ SIGNUP_CODE: TOKEN, ADMIN_USER_IDS: bad }), ConfigError);
  }
});
