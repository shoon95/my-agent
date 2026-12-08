import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SseParser } from '../src/shared/api/sse.ts';

test('여러 조각으로 나뉘어 들어와도 이벤트를 온전히 모은다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('event: text\ndata: {"te'), []);
  assert.deepEqual(p.push('xt":"안녕"}\n\nevent: done\n'), [{ event: 'text', data: { text: '안녕' } }]);
  assert.deepEqual(p.push('data: {"id":2}\n\n'), [{ event: 'done', data: { id: 2 } }]);
});

test('한 조각에 이벤트가 여러 개면 모두 돌려주고, CRLF도 읽는다', () => {
  const p = new SseParser();
  const out = p.push('event: user\r\ndata: {"id":1}\r\n\r\nevent: text\r\ndata: {"text":"a"}\r\n\r\n');
  assert.deepEqual(
    out.map((e) => e.event),
    ['user', 'text'],
  );
});

test('JSON이 아닌 data는 문자열로, data 없는 블록은 버린다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('event: ping\n\nevent: note\ndata: hello\n\n'), [{ event: 'note', data: 'hello' }]);
});

test('id 줄을 읽고, 주석(: ping)과 retry만 있는 블록은 버린다', () => {
  const p = new SseParser();
  assert.deepEqual(p.push('retry: 3000\n\n: ping\n\nid: a-2\nevent: reset\ndata: {}\n\n'), [{ event: 'reset', data: {}, id: 'a-2' }]);
});
