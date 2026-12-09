import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SseParser } from '../src/sse.ts';

test('이벤트 이름과 data를 읽고, 이름이 없으면 message다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('event: hello\ndata: {"a":1}\n\ndata: x\n\n'), [
    { event: 'hello', data: '{"a":1}' },
    { event: 'message', data: 'x' },
  ]);
});

test('data 여러 줄은 줄바꿈으로 잇고, 주석·id·retry는 무시한다', () => {
  const p = new SseParser();
  const out = p.push(
    ': ping\n\nretry: 3000\n\nid: 7\nevent: job\ndata: 첫 줄\ndata:둘째 줄\n: 중간 주석\n\n',
  );
  assert.deepEqual(out, [{ event: 'job', data: '첫 줄\n둘째 줄' }]);
});

test('이벤트 사이 빈 줄이 여러 개여도 빈 이벤트를 만들지 않는다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('\n\n\ndata: a\n\n\n\ndata: b\n\n'), [
    { event: 'message', data: 'a' },
    { event: 'message', data: 'b' },
  ]);
});

test('조각나서 온 청크(줄 중간, \\r\\n 사이)를 이어 붙인다', () => {
  const p = new SseParser();
  const text = 'event: hel|lo\r|\ndata: {"workerId":|3}\r\n|\r\nda|ta: 끝\n|\n';
  const out = text.split('|').flatMap((c) => p.push(c));
  assert.deepEqual(out, [
    { event: 'hello', data: '{"workerId":3}' },
    { event: 'message', data: '끝' },
  ]);
});

test('끝나지 않은 이벤트는 내보내지 않고, 다음 이벤트는 이름을 이어받지 않는다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('event: a\ndata: 1'), []);
  assert.deepEqual(p.push('\n\ndata: 2\n\n'), [
    { event: 'a', data: '1' },
    { event: 'message', data: '2' },
  ]);
});
