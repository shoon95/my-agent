import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { EXIT_BAD_TOKEN, WorkerClient } from '../src/client.ts';
import { machineInfo } from '../src/info.ts';
import { FakeClock } from './fakes.ts';

/** node:http로 띄운 가짜 두뇌 서버와 실제 fetch로 연결·재연결·토큰 교체를 확인한다. */
test('실제 HTTP: 연결해 info를 보내고, 끊긴 뒤 토큰이 바뀌었으면 2로 끝난다', async (t) => {
  let token = 'wk_first';
  const beats: unknown[] = [];
  const open = new Set<ServerResponse>();
  let streams = 0;
  const server = createServer((req, res) => {
    // 하트비트는 예전 토큰도 받아 준다. 토큰을 바꾼 뒤 스트림이 닫히는 것보다 하트비트 401이 먼저 와서
    // 끊김 로그 없이 끝나는 경쟁을 없앤다(스트림 다시 연결만 새 토큰을 요구한다).
    const known = req.url === '/v1/worker/stream' ? [token] : [token, 'wk_first'];
    if (!known.some((k) => req.headers.authorization === `Bearer ${k}`)) {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
      return;
    }
    if (req.url === '/v1/worker/stream') {
      streams++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('retry: 3000\n\n');
      res.write(`event: hello\ndata: {"workerId":7,"heartbeatSec":30}\n\n: ping\n\n`);
      open.add(res);
      res.on('close', () => open.delete(res));
      return;
    }
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      beats.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"serverTime":1}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const logs: string[] = [];
  // 실제 HTTP를 쓰되, 느린 환경에서 스트림을 닫기 전에 무응답 제한이 먼저 지나지 않게 시계만 직접 움직인다.
  const clock = new FakeClock();
  const client = new WorkerClient({
    url: `http://127.0.0.1:${port}`,
    token: 'wk_first',
    fetch: globalThis.fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    log: (l) => logs.push(l),
    info: machineInfo,
    backoff: { baseMs: 20, maxMs: 100 },
  });
  t.after(() => client.stop());
  const done = client.run();
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), logs.join('\n'));
  };

  await until(() => beats.length === 1);
  for (const n of [2, 3]) {
    await clock.advance(30_000);
    await until(() => beats.length === n);
  }
  const info = (beats[0] as { info: Record<string, string> }).info;
  assert.deepEqual(Object.keys(info), ['os', 'arch', 'hostname', 'version', 'node']);
  assert.ok(Buffer.byteLength(JSON.stringify(info)) < 2048);

  // 토큰을 다시 만들면 서버가 연결을 닫고, 다시 연결하면 401이다.
  token = 'wk_second';
  for (const res of open) res.end();
  await until(() => logs.some((l) => l.startsWith('끊김(서버가 연결을 닫음)')));
  await clock.advance(100); // 재연결 대기 상한
  assert.equal(await done, EXIT_BAD_TOKEN);
  assert.equal(streams, 1);
});
