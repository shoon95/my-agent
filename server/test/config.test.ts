import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';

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
