import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BAD_TOKEN_MESSAGE, type ClientDeps, EXIT_BAD_TOKEN, EXIT_OK, WorkerClient } from '../src/client.ts';
import { FakeServer, flush } from './fakes.ts';

const TOKEN = 'wk_testToken';
const STREAM = '/v1/worker/stream';
const BEAT = '/v1/worker/heartbeat';
const times = (server: FakeServer, path: string) => server.paths(path).map((c) => c.at);
const hello = (sec: number) => `event: hello\ndata: {"workerId":1,"heartbeatSec":${sec}}\n\n`;

function setup(extra: Partial<ClientDeps> = {}, prepare?: (server: FakeServer) => void) {
  const server = new FakeServer();
  const clock = server.clock;
  prepare?.(server);
  const logs: string[] = [];
  const client = new WorkerClient({
    url: 'http://brain.test',
    token: TOKEN,
    fetch: server.fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    log: (l) => logs.push(l),
    info: () => ({ os: 'test-1', hostname: 'mini' }),
    random: () => 0.5,
    ...extra,
  });
  let code: number | undefined;
  void client.run().then((c) => {
    code = c;
  });
  return { clock, server, logs, client, code: () => code };
}

test('hello를 받으면 바로 하트비트를 보내고 hello의 간격으로 이어 간다', async () => {
  const { clock, server, logs, client } = setup();
  await flush();
  assert.equal(server.paths(STREAM).length, 1);
  assert.equal(server.calls[0].authorization, `Bearer ${TOKEN}`);
  assert.equal(server.paths(BEAT).length, 0);
  server.streams[0].send(hello(5));
  await flush();
  assert.deepEqual(
    server.paths(BEAT).map((c) => [c.at, c.body]),
    [[0, { info: { os: 'test-1', hostname: 'mini' } }]],
  );
  assert.match(logs.join('\n'), /연결됨: http:\/\/brain\.test \(작업자 #1, 하트비트 5초\)/);
  await clock.advance(10_000);
  assert.deepEqual(times(server, BEAT), [0, 5000, 10_000]);
  client.stop();
});

test('스트림이 401이면 다시 시도하지 않고 종료 코드 2로 끝난다', async () => {
  const { clock, server, logs, code } = setup({}, (s) => {
    s.streamStatus = 401;
  });
  await flush();
  assert.equal(code(), EXIT_BAD_TOKEN);
  assert.ok(logs.includes(BAD_TOKEN_MESSAGE));
  await clock.advance(120_000);
  assert.equal(server.paths(STREAM).length, 1);
  assert.equal(clock.timers.size, 0);
});

test('하트비트가 401이어도(토큰을 다시 만듦) 종료 코드 2로 끝나고 연결을 닫는다', async () => {
  const { server, code, clock } = setup();
  server.heartbeatStatus = 401;
  await flush();
  server.streams[0].send(hello(30));
  await flush();
  assert.equal(code(), EXIT_BAD_TOKEN);
  assert.equal(server.streams[0].aborted, true);
  assert.equal(clock.timers.size, 0);
});

test('스트림이 heartbeatSec×3 동안 아무것도 보내지 않으면 끊고 다시 연결한다. ping 주석은 살아 있음으로 센다', async () => {
  const { clock, server, logs, client } = setup();
  await flush();
  server.streams[0].send(hello(10));
  await clock.advance(25_000);
  server.streams[0].send(': ping\n\n');
  await clock.advance(25_000);
  assert.equal(server.paths(STREAM).length, 1);
  await clock.advance(5_001);
  assert.equal(server.streams[0].aborted, true);
  assert.ok(logs.some((l) => l.startsWith('끊김(30초 동안 응답 없음). 1.0초 뒤')));
  await clock.advance(1000);
  assert.equal(server.paths(STREAM).length, 2);
  client.stop();
});

test('네트워크 오류면 백오프로 늘려 가며 다시 연결하고, 연결되면 백오프를 처음으로 돌린다', async () => {
  const { clock, server, logs, client, code } = setup({}, (s) => {
    s.down = true;
  });
  await clock.advance(1000 + 2000 + 4000);
  assert.deepEqual(times(server, STREAM), [0, 1000, 3000, 7000]);
  assert.match(logs[0], /^끊김\(fetch failed: ECONNREFUSED\)\. 1\.0초 뒤 다시 연결해요\.$/);
  server.down = false;
  await clock.advance(8000);
  assert.equal(server.paths(STREAM).length, 5);
  server.streams[0].send(hello(30));
  await flush();
  server.streams[0].close();
  await flush();
  assert.match(logs.at(-1) ?? '', /^끊김\(서버가 연결을 닫음\)\. 1\.0초 뒤/);
  // 다시 연결을 기다리는 중에 stop해도 바로 끝난다.
  client.stop();
  await flush();
  assert.equal(code(), EXIT_OK);
  assert.equal(clock.timers.size, 0);
});

test('스트림이 끊겨 있어도 하트비트는 따로 계속 보낸다', async () => {
  const { clock, server, client } = setup();
  await flush();
  server.streams[0].send(hello(5));
  await flush();
  server.down = true;
  server.streams[0].close();
  await clock.advance(20_000);
  assert.deepEqual(times(server, BEAT), [0, 5000, 10_000, 15_000, 20_000]);
  client.stop();
});

test('hello가 아닌 이벤트는 onEvent 한 곳으로 모은다', async () => {
  const got: [string, string][] = [];
  const { server, client } = setup({ onEvent: (name, data) => got.push([name, data]) });
  await flush();
  server.streams[0].send('event: job\ndata: {"id":1}\ndata: 2\n\ndata: plain\n\n');
  await flush();
  assert.deepEqual(got, [
    ['job', '{"id":1}\n2'],
    ['message', 'plain'],
  ]);
  client.stop();
});

test('stop하면 타이머와 연결을 정리하고 0으로 끝난다', async () => {
  const { clock, server, client, code, logs } = setup();
  await flush();
  server.streams[0].send(hello(30));
  await flush();
  assert.ok(clock.timers.size > 0);
  client.stop();
  await flush();
  assert.equal(code(), EXIT_OK);
  assert.equal(server.streams[0].aborted, true);
  assert.equal(clock.timers.size, 0);
  assert.equal(logs.at(-1), '종료해요.');
  await clock.advance(120_000);
  assert.equal(server.calls.length, 2);
});
