import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/infra/config.ts';
import { openDb } from '../src/infra/db.ts';
import { SealError, seal, unseal, Vault } from '../src/modules/vault/service.ts';

const SIGNUP = 'a'.repeat(16);
const VALUE = 'secret-value-of-user-0000';

function setup(key = randomBytes(32)) {
  const db = openDb(':memory:');
  const add = db.prepare("INSERT INTO users(email, name, password_hash, created_at) VALUES (?, 'n', 'x', 0)");
  for (const email of ['a@example.invalid', 'b@example.invalid']) add.run(email);
  return { db, key, vault: new Vault(db, key) };
}
const sealedOf = (db: ReturnType<typeof setup>['db'], name: string) =>
  (db.prepare('SELECT sealed FROM secrets WHERE name = ?').get(name) as { sealed: Uint8Array }).sealed;

test('봉인: 같은 키·AAD로만 풀리고, 매번 IV가 달라 같은 값도 암호문이 다르다', () => {
  const key = randomBytes(32);
  const a = seal(key, Buffer.from('hello'), 'aad');
  assert.notDeepEqual(a, seal(key, Buffer.from('hello'), 'aad'));
  assert.equal(a[0], 1); // 형식 버전
  assert.equal(unseal(key, a, 'aad').toString(), 'hello');
  assert.throws(() => unseal(key, a, 'other'), SealError);
  assert.throws(() => unseal(randomBytes(32), a, 'aad'), SealError);
  assert.throws(() => unseal(key, a.subarray(0, 20), 'aad'), SealError);
  // IV·태그·암호문 어느 바이트를 바꿔도 풀리지 않는다.
  for (const i of [1, 13, 29, a.length - 1]) {
    const t = Buffer.from(a);
    t[i] = (t[i] as number) ^ 1;
    assert.throws(() => unseal(key, t, 'aad'), SealError, `byte ${i}`);
  }
});

test('보관함: 저장한 값을 풀고, DB에는 평문이 없다. 짧은 값은 끝 4자도 남기지 않는다', () => {
  const { db, vault } = setup();
  assert.deepEqual(vault.put(1, 'connection:1', VALUE), { hint: '0000' });
  assert.equal(vault.reveal(1, 'connection:1'), VALUE);
  assert.equal(vault.reveal(1, 'connection:2'), undefined);
  const rows = [...db.prepare('SELECT * FROM secrets').all(), ...db.prepare('SELECT * FROM user_keys').all()];
  const raw = JSON.stringify(rows, (_k, v) =>
    v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v,
  );
  assert.ok(!raw.includes(VALUE.slice(0, 20)));
  const keyRow = db.prepare('SELECT key_version AS v, length(wrapped_dek) AS n FROM user_keys').get();
  assert.deepEqual({ ...keyRow }, { v: 1, n: 1 + 12 + 16 + 32 });
  assert.deepEqual(vault.put(1, 'short', 'abcdefgh'), { hint: null });
  assert.deepEqual(vault.info(1, 'short'), { hint: null });
});

test('보관함: 다른 이름·다른 회원 행으로 옮긴 암호문과 남의 DEK는 풀리지 않는다', () => {
  const { db, vault } = setup();
  vault.put(1, 'connection:1', VALUE);
  vault.put(1, 'connection:2', VALUE);
  vault.put(2, 'connection:3', VALUE);
  const sealed = sealedOf(db, 'connection:1');
  db.prepare("UPDATE secrets SET sealed = ? WHERE name = 'connection:2'").run(sealed);
  assert.throws(() => vault.reveal(1, 'connection:2'), SealError);
  db.prepare("UPDATE secrets SET sealed = ?, name = 'connection:1' WHERE user_id = 2").run(sealed);
  assert.throws(() => vault.reveal(2, 'connection:1'), SealError);
  // DEK의 AAD에 회원 id가 있어 남의 감싼 DEK를 가져와도 열리지 않는다.
  const dek1 = db.prepare('SELECT wrapped_dek AS w FROM user_keys WHERE user_id = 1').get() as {
    w: Uint8Array;
  };
  db.prepare('UPDATE user_keys SET wrapped_dek = ? WHERE user_id = 2').run(dek1.w);
  assert.throws(() => vault.reveal(2, 'connection:1'), { code: 'secrets_key_mismatch' });
  assert.equal(vault.reveal(1, 'connection:1'), VALUE);
});

test('보관함: 서버 키가 없으면 저장·꺼내기는 503, 정보 보기·지우기는 된다. 키가 바뀌면 열 수 없다고 알린다', () => {
  const { db, vault } = setup();
  vault.put(1, 'c', VALUE);
  const none = new Vault(db, undefined);
  assert.throws(() => none.assertReady(), { kind: 'unavailable', code: 'secrets_unavailable' });
  assert.throws(() => none.put(1, 'c', 'v'), { code: 'secrets_unavailable' });
  assert.throws(() => none.reveal(1, 'c'), { code: 'secrets_unavailable' });
  assert.deepEqual(none.info(1, 'c'), { hint: '0000' });
  const mismatch = (e: Error & { code?: string }) =>
    e.code === 'secrets_key_mismatch' && !e.message.includes(VALUE);
  assert.throws(() => new Vault(db, randomBytes(32)).reveal(1, 'c'), mismatch);
  none.remove(1, 'c');
  assert.equal(none.info(1, 'c'), undefined);
});

test('설정: SECRETS_KEY는 hex 64자·base64 44자만 받고, 없으면 비워 둔 채 뜬다. MCP 허용 설정을 읽는다', () => {
  const key = randomBytes(32);
  const load = (env: Record<string, string>) => loadConfig({ SIGNUP_CODE: SIGNUP, ...env });
  assert.deepEqual(load({ SECRETS_KEY: key.toString('hex') }).secretsKey, key);
  assert.deepEqual(load({ SECRETS_KEY: key.toString('base64') }).secretsKey, key);
  assert.equal(load({}).secretsKey, undefined);
  assert.equal(load({ SECRETS_KEY: ' ' }).secretsKey, undefined);
  const bads = ['short', 'z'.repeat(64), randomBytes(16).toString('hex'), randomBytes(31).toString('base64')];
  for (const bad of bads)
    assert.throws(
      () => load({ SECRETS_KEY: bad }),
      (e) => e instanceof ConfigError && !e.message.includes(bad),
    );
  const c = load({ MCP_ALLOW_HTTP: '1', MCP_ALLOW_PRIVATE_HOSTS: 'Mcp.Lan., x.internal' });
  assert.deepEqual([c.mcpAllowHttp, c.mcpAllowPrivateHosts], [true, ['mcp.lan', 'x.internal']]);
});
