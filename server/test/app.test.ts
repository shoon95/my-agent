import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';
import { tokenOk } from '../src/http.ts';

const TOKEN = 'test-token-1234567890';
let base = '';
const app = createApp(
  { appToken: TOKEN, port: 0, host: '127.0.0.1', dataDir: ':memory:' },
  openDb(':memory:'),
);

before(async () => {
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(() => {
  app.server.close();
});

test('/health는 토큰 없이 열린다', async () => {
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});

test('보호된 경로는 토큰이 없거나 틀리면 401', async () => {
  assert.equal((await fetch(`${base}/v1/status`)).status, 401);
  const wrong = await fetch(`${base}/v1/status`, { headers: { authorization: 'Bearer nope' } });
  assert.equal(wrong.status, 401);
  assert.equal(((await wrong.json()) as { error: { code: string } }).error.code, 'unauthorized');
});

test('맞는 토큰이면 상태를 돌려준다', async () => {
  const r = await fetch(`${base}/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 200);
  const body = (await r.json()) as { ok: boolean; schemaVersion: number };
  assert.equal(body.ok, true);
  assert.equal(body.schemaVersion, 1);
});

test('없는 경로는 404', async () => {
  const r = await fetch(`${base}/nope`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 404);
});

test('토큰 비교는 Bearer 형식과 길이까지 본다', () => {
  assert.equal(tokenOk(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(tokenOk(TOKEN, TOKEN), false);
  assert.equal(tokenOk(`Bearer ${TOKEN}x`, TOKEN), false);
  assert.equal(tokenOk(undefined, TOKEN), false);
});

test('읽을 수 없는 경로는 400이고 서버는 계속 응답한다', async () => {
  const net = await import('node:net');
  const port = (app.server.address() as AddressInfo).port;
  const status = await new Promise<string>((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () =>
      sock.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'),
    );
    let data = '';
    sock.on('data', (d) => {
      data += d;
    });
    sock.on('end', () => resolve(data.split('\r\n')[0]));
    sock.on('error', reject);
  });
  assert.match(status, / 400 /);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
