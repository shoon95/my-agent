import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigError, loadConfig, loadJobSettings } from '../src/config.ts';

const TOKEN = 'wk_fileToken_123';
const ENV_TOKEN = 'wk_envToken_456';

function file(content: unknown, mode = 0o600): string {
  const path = join(mkdtempSync(join(tmpdir(), 'worker-config-')), 'config.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  chmodSync(path, mode);
  return path;
}

test('환경 변수가 설정 파일보다 먼저다', () => {
  const path = file({ url: 'http://file.test', token: TOKEN });
  const { config } = loadConfig({
    env: { MY_AGENT_URL: 'https://env.test/', MY_AGENT_WORKER_TOKEN: ENV_TOKEN },
    path,
  });
  assert.deepEqual(config, { url: 'https://env.test', token: ENV_TOKEN });
});

test('환경 변수에 없는 값은 설정 파일에서 읽는다', () => {
  const path = file({ url: 'http://file.test', token: TOKEN });
  assert.deepEqual(loadConfig({ env: {}, path }).config, { url: 'http://file.test', token: TOKEN });
  assert.deepEqual(loadConfig({ env: { MY_AGENT_URL: 'http://env.test' }, path }).config, {
    url: 'http://env.test',
    token: TOKEN,
  });
});

test('둘 다 없으면 무엇을 넣어야 하는지 알려 준다', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'worker-config-')), 'none.json');
  assert.throws(
    () => loadConfig({ env: {}, path }),
    (e: Error) => e instanceof ConfigError && /MY_AGENT_URL/.test(e.message) && e.message.includes(path),
  );
});

test('토큰 모양이 틀리거나 파일이 JSON이 아니면 오류이고, 오류 문구에 토큰을 넣지 않는다', () => {
  assert.throws(
    () =>
      loadConfig({
        env: { MY_AGENT_URL: 'http://a.test', MY_AGENT_WORKER_TOKEN: 'secret-xyz' },
        path: '/none',
      }),
    (e: Error) => e instanceof ConfigError && !e.message.includes('secret-xyz'),
  );
  const path = file(`{"token": "${TOKEN}"`);
  assert.throws(
    () => loadConfig({ env: {}, path }),
    (e: Error) => e instanceof ConfigError && !e.message.includes(TOKEN),
  );
  assert.throws(
    () => loadConfig({ env: { MY_AGENT_URL: 'ftp://a.test', MY_AGENT_WORKER_TOKEN: TOKEN }, path: '/none' }),
    ConfigError,
  );
  // 모양만 맞고 URL로 읽히지 않는 주소도 시작할 때 설정 오류로 멈춘다(끝없이 다시 연결하지 않게).
  for (const bad of ['https://my server', 'https://example.com:abc', 'http://'])
    assert.throws(
      () => loadConfig({ env: { MY_AGENT_URL: bad, MY_AGENT_WORKER_TOKEN: TOKEN }, path: '/none' }),
      ConfigError,
      bad,
    );
});

test('설정 파일을 다른 사용자도 읽을 수 있으면 경고만 한다', () => {
  const open = file({ url: 'http://file.test', token: TOKEN }, 0o644);
  const r = loadConfig({ env: {}, path: open, platform: 'linux' });
  assert.equal(r.config.token, TOKEN);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /chmod 600/);
  assert.ok(!r.warnings[0].includes(TOKEN));
  assert.deepEqual(loadConfig({ env: {}, path: file({ url: 'http://f.test', token: TOKEN }) }).warnings, []);
  assert.deepEqual(loadConfig({ env: {}, path: open, platform: 'win32' }).warnings, []);
});

test('작업 설정: 기본값과 환경 변수, 틀린 값은 알려 준다', () => {
  assert.deepEqual(loadJobSettings({}, '/home/me'), {
    workDir: '/home/me/.local/share/my-agent-worker',
    model: 'opus',
    pushSec: 300,
  });
  const env = { MY_AGENT_WORK_DIR: '/srv/work', MY_AGENT_MODEL: 'sonnet', MY_AGENT_PUSH_SEC: '30' };
  assert.deepEqual(loadJobSettings(env), { workDir: '/srv/work', model: 'sonnet', pushSec: 30 });
  for (const bad of [{ MY_AGENT_WORK_DIR: 'rel/dir' }, { MY_AGENT_PUSH_SEC: '5' }, { MY_AGENT_MODEL: 'a b' }])
    assert.throws(() => loadJobSettings(bad), ConfigError);
});
