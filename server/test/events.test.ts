import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventHub, type HubEvent } from '../src/modules/events/hub.ts';

const noop = () => {};

test('아는 id 뒤의 이벤트만 다시 보내고, id가 없으면 다시 보내지 않고 새 이벤트만 보낸다', () => {
  const hub = new EventHub();
  const first = hub.publish('a', 1);
  hub.publish('b', 2);
  hub.publish('c', 3);
  const live: HubEvent[] = [];
  const sub = hub.subscribe(first.id, (e) => live.push(e));
  assert.ok(sub.replay !== 'reset');
  assert.deepEqual(
    sub.replay.map((e) => [e.type, e.data]),
    [
      ['b', 2],
      ['c', 3],
    ],
  );
  assert.deepEqual(hub.subscribe(undefined, noop).replay, []);
  assert.deepEqual(hub.subscribe(hub.lastId, noop).replay, []);
  hub.publish('d', 4);
  sub.unsubscribe();
  hub.publish('e', 5);
  assert.deepEqual(
    live.map((e) => e.data),
    [4],
  );
});

test('다른 epoch·잘못된 형식·아직 없는 id·버퍼에서 밀려난 id는 reset', () => {
  const hub = new EventHub({ bufferSize: 2 });
  const first = hub.publish('a', 1);
  hub.publish('b', 2);
  hub.publish('c', 3);
  hub.publish('d', 4);
  const epoch = first.id.split('-')[0];
  assert.equal(hub.subscribe(first.id, noop).replay, 'reset');
  assert.equal(hub.subscribe('zzz-1', noop).replay, 'reset');
  assert.equal(hub.subscribe('nope', noop).replay, 'reset');
  assert.equal(hub.subscribe(`${epoch}-99`, noop).replay, 'reset');
  const kept = hub.subscribe(`${epoch}-2`, noop).replay;
  assert.ok(kept !== 'reset');
  assert.deepEqual(
    kept.map((e) => e.data),
    [3, 4],
  );
});

test('듣는 쪽 하나가 오류를 내도 다른 쪽은 이벤트를 받는다', () => {
  const hub = new EventHub();
  const got: unknown[] = [];
  hub.subscribe(undefined, () => {
    throw new Error('closed');
  });
  hub.subscribe(undefined, (e) => got.push(e.data));
  hub.publish('x', 1);
  assert.deepEqual(got, [1]);
});

test('listenerCount는 지금 붙어 있는 연결 수다', () => {
  const hub = new EventHub();
  assert.equal(hub.listenerCount, 0);
  const sub = hub.subscribe(undefined, noop);
  assert.equal(hub.listenerCount, 1);
  sub.unsubscribe();
  assert.equal(hub.listenerCount, 0);
});
