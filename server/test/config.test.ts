import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';

const TOKEN = 'a'.repeat(16);

test('APP_TOKEN이 없거나 짧으면 서버를 띄우지 않는다', () => {
  assert.throws(() => loadConfig({}), ConfigError);
  assert.throws(() => loadConfig({ APP_TOKEN: 'short' }), ConfigError);
});

test('기본값을 채운다', () => {
  const c = loadConfig({ APP_TOKEN: TOKEN });
  assert.equal(c.port, 8787);
  assert.equal(c.host, '127.0.0.1');
  assert.ok(c.dataDir.endsWith('data'));
});

test('PORT가 숫자가 아니면 거절한다', () => {
  assert.throws(() => loadConfig({ APP_TOKEN: TOKEN, PORT: 'abc' }), ConfigError);
  assert.throws(() => loadConfig({ APP_TOKEN: TOKEN, PORT: '70000' }), ConfigError);
});
