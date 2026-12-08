import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASSISTANT_ID, type ChatEvent, ChatService } from '../src/chat.ts';
import { openDb } from '../src/db.ts';
import { Store } from '../src/store.ts';
import { FakeRunner } from './fake-runner.ts';

function setup() {
  const store = new Store(openDb(':memory:'), 1);
  const runner = new FakeRunner();
  const chat = new ChatService(store, runner, {
    model: 'sonnet',
    cwd: '/tmp',
    userName: '상훈',
    timezone: 'UTC',
  });
  return { store, runner, chat };
}

test('보낸 말과 답을 기록하고, 다음 대화는 같은 세션을 이어 간다', async () => {
  const { store, runner, chat } = setup();
  const events: ChatEvent[] = [];
  await chat.send('첫 질문', (e) => events.push(e));
  await chat.send('두 번째');
  assert.deepEqual(
    events.map((e) => e.type),
    ['user', 'text', 'text', 'done'],
  );
  assert.equal(runner.calls[0].resume, undefined);
  assert.equal(runner.calls[1].resume, 's-1');
  assert.equal(store.getSession(ASSISTANT_ID), 's-2');
  const msgs = store.listMessages(ASSISTANT_ID);
  assert.deepEqual(
    msgs.map((m) => [m.role, m.text]),
    [
      ['user', '첫 질문'],
      ['assistant', '답:첫 질문'],
      ['user', '두 번째'],
      ['assistant', '답:두 번째'],
    ],
  );
});

test('비서는 웹 검색·읽기 도구만 받고, 사용자 이름이 시스템 프롬프트에 들어간다', async () => {
  const { runner, chat } = setup();
  await chat.send('hi');
  assert.deepEqual(runner.calls[0].allowedTools, ['WebSearch', 'WebFetch']);
  assert.match(runner.calls[0].systemPrompt, /상훈의 개인 비서/);
});

test('사용량을 기록한다', async () => {
  const { store, chat } = setup();
  await chat.send('a');
  await chat.send('b');
  const u = store.usageSince(0);
  assert.equal(u.requests, 2);
  assert.equal(u.inputTokens, 20);
  assert.equal(u.costUsd, 0.02);
});

test('듣는 쪽이 오류를 내도(연결 끊김) 답은 끝까지 기록한다', async () => {
  const { store, chat } = setup();
  const reply = await chat.send('끊김', () => {
    throw new Error('closed');
  });
  assert.equal(reply?.text, '답:끊김');
  assert.equal(store.listMessages(ASSISTANT_ID).length, 2);
});

test('동시에 보내도 차례로 처리한다', async () => {
  const { store, runner, chat } = setup();
  runner.delayMs = 5;
  await Promise.all([chat.send('1'), chat.send('2')]);
  assert.deepEqual(
    store.listMessages(ASSISTANT_ID).map((m) => m.text),
    ['1', '답:1', '2', '답:2'],
  );
  assert.equal(runner.calls[1].resume, 's-1');
});

test('봇 오류는 error 이벤트로 알리고 답은 기록하지 않는다', async () => {
  const { store, runner, chat } = setup();
  runner.next = () => [{ type: 'error', message: '실패' }];
  const events: ChatEvent[] = [];
  const reply = await chat.send('x', (e) => events.push(e));
  assert.equal(reply, null);
  assert.deepEqual(
    events.map((e) => e.type),
    ['user', 'error'],
  );
  assert.equal(store.getSession(ASSISTANT_ID), undefined);
});

test('봇 실행이 예외를 던지면 error로 알리고 다음 요청은 계속 받는다', async () => {
  const { runner, chat } = setup();
  const orig = runner.run.bind(runner);
  let first = true;
  runner.run = (opts) => {
    if (first) {
      first = false;
      throw new Error('boom');
    }
    return orig(opts);
  };
  const events: ChatEvent[] = [];
  assert.equal(await chat.send('x', (e) => events.push(e)), null);
  assert.equal(events.at(-1)?.type, 'error');
  assert.equal((await chat.send('y'))?.text, '답:y');
});

test('로그인 오류는 할 일이 보이는 문장으로 바꾼다', async () => {
  const { explainRunError } = await import('../src/chat.ts');
  assert.match(explainRunError(new Error('Not logged in · Please run /login')), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(explainRunError(new Error('other')), /비서를 부르지 못했어요: other/);
});

test('저장된 세션으로 이어 가다 실패하면 세션을 지우고 새 대화로 한 번 다시 한다', async () => {
  const { store, runner, chat } = setup();
  store.setSession(ASSISTANT_ID, 'gone');
  const orig = runner.run.bind(runner);
  runner.run = (opts) => {
    if (opts.resume === 'gone') {
      runner.calls.push(opts);
      throw new Error('No conversation found with session ID: gone');
    }
    return orig(opts);
  };
  const reply = await chat.send('안녕');
  assert.equal(reply?.text, '답:안녕');
  assert.equal(runner.calls[0].resume, 'gone');
  assert.equal(runner.calls[1].resume, undefined);
  assert.equal(store.getSession(ASSISTANT_ID), 's-2');
});

test('세션·사용량·답 저장은 한 번에 되고, 실패하면 아무것도 남기지 않는다', async () => {
  const { store, chat } = setup();
  const orig = store.addMessage.bind(store);
  let calls = 0;
  store.addMessage = (...args: Parameters<typeof store.addMessage>) => {
    calls += 1;
    if (calls === 2) throw new Error('disk full'); // 두 번째(비서 답) 저장 실패
    return orig(...args);
  };
  const events: ChatEvent[] = [];
  const reply = await chat.send('x', (e) => events.push(e));
  assert.equal(reply, null);
  assert.equal(events.at(-1)?.type, 'error');
  assert.equal(store.getSession(ASSISTANT_ID), undefined);
  assert.equal(store.usageSince(0).requests, 0);
});

test('토큰 만료·네트워크 오류로 이어 가기가 실패하면 세션을 지우지 않는다', async () => {
  const { store, runner, chat } = setup();
  store.setSession(ASSISTANT_ID, 'keep');
  runner.run = (opts) => {
    runner.calls.push(opts);
    throw new Error('Not logged in · Please run /login');
  };
  const events: ChatEvent[] = [];
  assert.equal(await chat.send('x', (e) => events.push(e)), null);
  assert.equal(store.getSession(ASSISTANT_ID), 'keep');
  assert.equal(runner.calls.length, 1);
  assert.equal(events.at(-1)?.type, 'error');
});

test('세션 없음 오류만 세션 없음으로 본다', async () => {
  const { isMissingSession } = await import('../src/chat.ts');
  assert.equal(isMissingSession(new Error('No conversation found with session ID: x')), true);
  assert.equal(isMissingSession(new Error('fetch failed: ECONNRESET')), false);
  assert.equal(isMissingSession(new Error('Not logged in')), false);
  // 실행 파일이 없는 일반 오류는 세션 문제가 아니다(세션을 지우면 대화만 잃는다).
  assert.equal(isMissingSession(new Error('spawn /usr/local/bin/claude ENOENT')), false);
});
