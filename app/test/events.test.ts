import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventStream, MAX_RETRY_MS, MIN_RETRY_MS, type StreamFetch } from '../src/features/chat/events.ts';

/** 정해 둔 응답을 차례로 돌려주는 가짜 fetch. 응답이 바닥나면 stream을 멈춘다. */
function fakeFetch(responses: (string[] | number)[], stop: () => void) {
  const calls: Record<string, string>[] = [];
  // 브라우저 fetch처럼 this가 붙은 채 불리면 실패한다.
  const fetch: StreamFetch = async function (this: unknown, _url, init) {
    if (this !== undefined) {
      stop();
      throw new TypeError('Illegal invocation');
    }
    calls.push(init.headers);
    const next = responses.shift();
    if (next === undefined) {
      stop();
      throw new Error('끝');
    }
    if (typeof next === 'number') return { ok: false, status: next, body: null };
    const chunks = next.map((s) => new TextEncoder().encode(s));
    const read = async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true });
    return { ok: true, status: 200, body: { getReader: () => ({ read }) } };
  };
  return { fetch, calls };
}

function setup(responses: (string[] | number)[]) {
  const log: string[] = [];
  const waits: number[] = [];
  let stream: EventStream | undefined;
  let finished!: () => void;
  const done = new Promise<void>((r) => (finished = r));
  const { fetch, calls } = fakeFetch(responses, () => {
    stream?.stop();
    finished();
  });
  stream = new EventStream({
    url: 'http://test/v1/events',
    token: 't',
    fetch,
    onEvent: (name, data) => log.push(`${name}:${JSON.stringify(data)}`),
    onReset: () => log.push('reset'),
    onUnauthorized: () => (log.push('401'), finished()),
    wait: async (ms) => void waits.push(ms),
  });
  stream.start();
  return { log, waits, calls, done };
}

test('다시 연결할 때 마지막 id를 Last-Event-ID로 보내고, reset을 받으면 onReset을 부른다', async () => {
  const { log, calls, done } = setup([
    ['retry: 3000\n\n', 'id: e-1\nevent: text\ndata: {"botId":"assistant","runId":1,"text":"안"}\n\n: ping\n\n'],
    ['id: e2-5\nevent: reset\ndata: {}\n\n'],
    [],
  ]);
  await done;
  assert.equal(calls[0]['last-event-id'], undefined);
  assert.equal(calls[1]['last-event-id'], 'e-1');
  assert.equal(calls[2]['last-event-id'], 'e2-5');
  assert.equal(calls[0].authorization, 'Bearer t');
  // 처음 연결(이어 받을 위치 없음)과 서버의 reset 때 다시 읽는다.
  assert.deepEqual(log, ['reset', 'text:{"botId":"assistant","runId":1,"text":"안"}', 'reset']);
});

test('연결 실패마다 기다림이 두 배로 늘고(최대 30초), 이벤트를 받으면 1초로 돌아간다', async () => {
  const { waits, done } = setup([500, 500, 500, 500, 500, 500, ['id: a-1\nevent: x\ndata: {}\n\n'], 500]);
  await done;
  assert.deepEqual(waits, [MIN_RETRY_MS, 2000, 4000, 8000, 16000, MAX_RETRY_MS, MIN_RETRY_MS, 2000]);
});

test('401이면 다시 연결하지 않고 onUnauthorized를 부른다', async () => {
  const { log, calls, waits, done } = setup([401, ['id: a-1\nevent: x\ndata: {}\n\n']]);
  await done;
  assert.deepEqual(log, ['401']);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test('연결하는 사이 stop()이 불리면 onReset도 이벤트도 알리지 않는다', async () => {
  const log: string[] = [];
  let stream!: EventStream;
  let fetched!: () => void;
  const done = new Promise<void>((r) => (fetched = r));
  const fetch: StreamFetch = async () => {
    stream.stop();
    fetched();
    const chunks = [new TextEncoder().encode('id: a-1\nevent: x\ndata: {}\n\n')];
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true }) }) } };
  };
  stream = new EventStream({
    url: 'http://test/v1/events',
    token: 't',
    fetch,
    onEvent: (name) => log.push(name),
    onReset: () => log.push('reset'),
    onUnauthorized: () => log.push('401'),
    wait: async () => {},
  });
  stream.start();
  await done;
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(log, []);
});
