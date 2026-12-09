import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { approvalRows, findFocus } from '../src/features/approvals/format.ts';
import type { Handoff } from '../src/features/browser/api.ts';
import { fitHeight, handoffError, inputGone, inputQueue, openScreen, screenEnd, screenGone, secondsLeft, textInput, toRatio, warnSoon } from '../src/features/browser/input.ts';
import { screenHandoffs, shownHandoffStatus, threadHandoffs } from '../src/features/browser/state.ts';
import type { StreamFetch } from '../src/features/chat/events.ts';
import { type ChatAction, initialChatState, reduce } from '../src/features/chat/state.ts';
import { routeForPush } from '../src/features/push/route.ts';

const ho = (id: number, status: Handoff['status'] = 'pending', extra: Partial<Handoff> = {}): Handoff => ({
  id,
  runId: 7,
  botId: 'assistant',
  reason: '사람 확인 화면을 넘지 못했어요',
  site: 'shop.example.test',
  title: '확인',
  status,
  createdAt: 1000 + id,
  expiresAt: 600_000 + id,
  startedAt: status === 'pending' ? null : 2000,
  lastInputAt: status === 'pending' ? null : 2000,
  endedAt: status === 'pending' || status === 'active' ? null : 3000 + id,
  ...extra,
});
const ev = (h: Handoff): ChatAction => ({ type: 'event', name: 'browser_handoff', data: { botId: h.botId, runId: h.runId, handoff: h } });
const play = (actions: ChatAction[]) => actions.reduce(reduce, initialChatState);

test('화면에 맞춘 프레임 위를 누르면 페이지 비율 좌표가 된다(여백은 빼고, 여백을 누르면 보내지 않는다)', () => {
  const frame = { width: 1280, height: 800 };
  // 폭에 꼭 맞춤: 상자 390×243.75
  assert.deepEqual(toRatio({ x: 195, y: 121.875 }, { width: 390, height: 243.75 }, frame), { x: 0.5, y: 0.5 });
  assert.deepEqual(toRatio({ x: 0, y: 243.75 }, { width: 390, height: 243.75 }, frame), { x: 0, y: 1 });
  // 상자가 더 높다: 위아래로 50씩 여백
  const tall = { width: 390, height: 343.75 };
  assert.deepEqual(toRatio({ x: 39, y: 50 + 24.375 }, tall, frame), { x: 0.1, y: 0.1 });
  assert.equal(toRatio({ x: 100, y: 20 }, tall, frame), null);
  assert.equal(toRatio({ x: 100, y: 330 }, tall, frame), null);
  // 상자가 더 넓다(높이를 잘라 맞춤): 좌우 여백
  const wide = { width: 600, height: 250 };
  assert.deepEqual(toRatio({ x: 300, y: 125 }, wide, frame), { x: 0.5, y: 0.5 });
  assert.equal(toRatio({ x: 50, y: 125 }, wide, frame), null);
  // 가장자리의 아주 작은 오차는 안으로 넣고, 크기를 모르면 보내지 않는다.
  assert.deepEqual(toRatio({ x: 390.5, y: -0.5 }, { width: 390, height: 243.75 }, frame), { x: 1, y: 0 });
  assert.equal(toRatio({ x: 1, y: 1 }, { width: 0, height: 0 }, frame), null);
});

test('프레임 높이는 폭에 맞춰 비율을 지키고, 최대 높이를 넘지 않는다', () => {
  assert.equal(fitHeight(390, { width: 1280, height: 800 }, 500), 243.75);
  assert.equal(fitHeight(390, { width: 400, height: 2000 }, 500), 500);
  assert.equal(fitHeight(400, null, 500), 300);
});

test('글 입력 검사는 서버와 같다: 1~500자, 제어 문자 없음. 오류 글에 입력 글을 넣지 않는다', () => {
  assert.deepEqual(textInput('안녕 abc'), { input: { type: 'text', text: '안녕 abc' } });
  assert.deepEqual(textInput(''), { error: '보낼 글을 넣어 주세요.' });
  assert.match((textInput('x'.repeat(501)) as { error: string }).error, /500자/);
  const bad = textInput('비밀\n값') as { error: string };
  assert.match(bad.error, /키 버튼/);
  assert.equal(bad.error.includes('비밀'), false);
  assert.equal('input' in textInput('x'.repeat(500)), true);
});

test('남은 시간: 마지막 입력부터 1분, 잡은 때부터 10분', () => {
  assert.deepEqual(secondsLeft({ startedAt: 0, lastInputAt: 30_000 }, 45_000), { idle: 45, hold: 555 });
  assert.deepEqual(secondsLeft({ startedAt: 0, lastInputAt: null }, 70_000), { idle: 0, hold: 530 });
  // 기기 시계가 서버보다 늦어도 60초를 넘겨 보이지 않는다.
  assert.deepEqual(secondsLeft({ startedAt: 10_000, lastInputAt: 10_000 }, 9_000), { idle: 60, hold: 600 });
  assert.equal(handoffError('handoff_busy').includes('돌려주세요'), true);
  assert.equal(handoffError('뭔가 새 코드'), handoffError(null));
  // 경고는 무입력과 조작 상한 중 먼저 오는 쪽으로 본다(계속 입력 중이어도 10분 끝이 다가오면 켜진다).
  assert.equal(warnSoon({ idle: 50, hold: 10 }), true);
  assert.equal(warnSoon({ idle: 10, hold: 300 }), true);
  assert.equal(warnSoon({ idle: 50, hold: 300 }), false);
});

test('이미 끝난 조작: 화면 스트림 404·409와 입력 not_active·not_found는 다시 시도하지 않고 상태를 다시 읽는다', () => {
  assert.deepEqual([404, 409].map(screenGone), [true, true]);
  assert.deepEqual([0, 500, 502, 401].map(screenGone), [false, false, false, false]);
  assert.deepEqual(['not_active', 'not_found', 'input_failed', null].map(inputGone), [true, true, false, false]);
});

test('넘겨받기 상태: 기다림 → 조작 중 → 끝남으로만 가고, 늦게 온 앞 상태나 끝난 뒤 상태는 무시한다', () => {
  let s = play([ev(ho(1)), ev(ho(1, 'active')), ev(ho(1))]);
  assert.equal(s.handoffs[1].status, 'active');
  s = play([ev(ho(1)), ev(ho(1, 'active')), ev(ho(1, 'idle')), ev(ho(1, 'returned'))]);
  assert.equal(s.handoffs[1].status, 'idle');
  // 모양이 틀린 이벤트는 버린다.
  assert.equal(reduce(s, { type: 'event', name: 'browser_handoff', data: { botId: 'x', handoff: { id: 9 } } }), s);
});

test('reset은 열린 넘겨받기를 지우고, reset 전 응답은 끝난 상태만 받는다', () => {
  let s = play([ev(ho(1)), ev(ho(2, 'active')), ev(ho(3, 'denied'))]);
  s = reduce(s, { type: 'reset' });
  assert.deepEqual(Object.keys(s.handoffs), ['3']);
  const stale = reduce(s, { type: 'handoffs', epoch: s.epoch - 1, handoffs: [ho(1), ho(2, 'expired')] });
  assert.deepEqual(Object.keys(stale.handoffs).sort(), ['2', '3']);
  const fresh = reduce(s, { type: 'handoffs', epoch: s.epoch, handoffs: [ho(1)] });
  assert.equal(fresh.handoffs[1].status, 'pending');
});

test('카드 표시: 기다림이 시간 지나면 만료로, 승인 화면은 조작 중 → 기다림 → 끝난 것 순, 대화는 그 봇 것만', () => {
  assert.equal(shownHandoffStatus(ho(1), 600_001), 'expired');
  assert.equal(shownHandoffStatus(ho(1, 'active'), 10_000_000), 'active');
  const s = play([ev(ho(1)), ev(ho(2, 'active')), ev(ho(3)), ev(ho(3, 'returned')), ev(ho(4, 'pending', { botId: 'researcher' }))]);
  assert.deepEqual(screenHandoffs(s.handoffs).map((h) => h.id), [2, 1, 4, 3]);
  assert.deepEqual(threadHandoffs(s.handoffs, 'researcher').map((h) => h.id), [4]);
  const rows = approvalRows([], [], false, [], screenHandoffs(s.handoffs));
  assert.deepEqual(rows.slice(0, 2).map((r) => r.key), ['h-handoffs', 'b-2']);
  assert.deepEqual(findFocus(rows, 3, true, 'handoff'), { kind: 'found', index: 4 });
  assert.deepEqual(findFocus(rows, 9, true, 'handoff'), { kind: 'missing' });
  assert.equal(approvalRows([], [], false).some((r) => r.key === 'h-handoffs'), false);
});

test('열린 상태로 본 적 없는 지난 넘겨받기는 승인 화면·대화에 끼어들지 않는다', () => {
  // 목록 응답으로 예전에 끝난 기록만 받으면 보이지 않는다.
  let s = reduce(initialChatState, { type: 'handoffs', epoch: initialChatState.epoch, handoffs: [ho(5, 'returned'), ho(6, 'expired')] });
  assert.deepEqual(screenHandoffs(s.handoffs), []);
  assert.deepEqual(threadHandoffs(s.handoffs, 'assistant'), []);
  // 이번에 기다림으로 본 것은 끝난 뒤에도 끝난 카드로 남는다.
  s = play([ev(ho(7)), ev(ho(7, 'denied'))]);
  assert.deepEqual(screenHandoffs(s.handoffs).map((h) => h.id), [7]);
  assert.deepEqual(threadHandoffs(s.handoffs, 'assistant').map((h) => h.id), [7]);
});

test('브라우저 도움 알림은 승인 화면의 그 요청 카드로 연다', () => {
  assert.deepEqual(routeForPush({ type: 'browser_handoff', handoffId: 3, botId: 'assistant' }), { pathname: '/approvals', params: { handoff: '3' } });
  assert.equal(routeForPush({ type: 'browser_handoff', handoffId: 'x' }), null);
});

function sse(chunks: string[] | number): { fetch: StreamFetch; headers: Record<string, string>[] } {
  const headers: Record<string, string>[] = [];
  const fetch: StreamFetch = async (_url, init) => {
    headers.push(init.headers);
    if (typeof chunks === 'number') return { ok: false, status: chunks, body: null };
    const queue = chunks.map((s) => new TextEncoder().encode(s));
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (queue.length ? { done: false, value: queue.shift() } : { done: true }) }) } };
  };
  return { fetch, headers };
}

function watch(chunks: string[] | number) {
  const got: string[] = [];
  const { fetch, headers } = sse(chunks);
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  const stop = openScreen({
    url: 'http://test/s',
    token: 't',
    fetch,
    frame: (f) => got.push(`frame ${f.width}x${f.height}`),
    end: (h) => (got.push(`end ${(h as Handoff).status}`), done()),
    drop: (status) => (got.push(`drop ${status}`), done()),
  });
  return { got, headers, finished, stop };
}

test('화면 SSE: 프레임을 넘기고 end에서 끝낸다. 끊기면 drop을 한 번 부른다', async () => {
  const frame = (w: number) => `event: frame\ndata: ${JSON.stringify({ data: 'AAA', width: w, height: 10, at: 1 })}\n\n`;
  const a = watch([frame(20).slice(0, 15), frame(20).slice(15), ': ping\n\n', frame(30), `event: end\ndata: ${JSON.stringify({ handoff: ho(1, 'idle') })}\n\n`]);
  await a.finished;
  assert.deepEqual(a.got, ['frame 20x10', 'frame 30x10', 'end idle']);
  assert.equal(a.headers[0].authorization, 'Bearer t');

  const b = watch([frame(20)]);
  await b.finished;
  assert.deepEqual(b.got, ['frame 20x10', 'drop 200']);
  const c = watch(409);
  await c.finished;
  assert.deepEqual(c.got, ['drop 409']);
});

test('stop() 뒤에는 아무것도 알리지 않는다', async () => {
  const s = watch([`event: frame\ndata: ${JSON.stringify({ data: 'A', width: 1, height: 1, at: 1 })}\n\n`]);
  s.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(s.got, []);
});

test('넘겨받기 코드는 사람이 쓴 글을 기기 저장소·로그에 쓰지 않는다', () => {
  const bad = /console\.|AsyncStorage|SecureStore|expo-secure-store|localStorage|sessionStorage|features\/auth\/storage/;
  const dir = join(import.meta.dirname, '../src/features/browser');
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(import.meta.dirname, '../src/app/handoff/[id].tsx')];
  const found = files.filter((f) => bad.test(readFileSync(f, 'utf8')));
  assert.deepEqual(found, [], `넘겨받기 파일이 저장소·로그를 써요: ${found.join(', ')}. 입력 글은 화면 지역 상태에만 두세요.`);
});

test('서버가 다시 시작해 같은 번호의 새 요청이 오면 끝난 이전 요청을 바꾸고, 이전 요청의 늦은 응답은 버린다', () => {
  const old = ho(1, 'returned');
  const fresh = ho(1, 'pending', { createdAt: 9000, reason: '새 요청' });
  let s = play([ev(ho(1)), ev(old), ev(fresh)]);
  assert.equal(s.handoffs[1]?.status, 'pending');
  assert.equal(s.handoffs[1]?.reason, '새 요청');
  assert.equal(screenHandoffs(s.handoffs)[0]?.id, 1, '새 요청이 승인 화면에 보인다');
  // 이전 요청(더 먼저 만든)의 늦은 응답은 새 요청을 덮지 않는다.
  s = reduce(s, ev(ho(1, 'denied')));
  assert.equal(s.handoffs[1]?.status, 'pending');
  assert.equal(s.handoffs[1]?.createdAt, 9000);
});

test('입력 줄: 순서대로 보내고, flush는 실패한 입력이 있었는지 한 번 알린 뒤 지운다', async () => {
  const q = inputQueue();
  const order: string[] = [];
  const slow = (name: string, ok: boolean | 'throw', ms: number) => () =>
    new Promise<boolean>((resolve, reject) =>
      setTimeout(() => {
        order.push(name);
        if (ok === 'throw') reject(new Error('x'));
        else resolve(ok);
      }, ms),
    );
  q.push(slow('a', true, 20));
  q.push(slow('b', true, 1));
  assert.equal(await q.flush(), true);
  assert.deepEqual(order, ['a', 'b'], '먼저 넣은 입력이 먼저 간다');
  q.push(slow('c', false, 5));
  q.push(slow('d', true, 1));
  assert.equal(await q.flush(), false, '중간에 실패한 입력이 있으면 돌려주기 전에 알린다');
  assert.equal(await q.flush(), true, '한 번 알린 뒤에는 그대로 돌려줄 수 있다');
  q.push(slow('e', 'throw', 1));
  assert.equal(await q.flush(), false, '예외도 실패로 센다');
  // 화면이 끊기면 보내는 중인 입력은 끝나고, 아직 시작하지 않은 입력은 보내지 않는다(다시 연결해도).
  q.push(slow('f', true, 20));
  q.push(slow('g', true, 1));
  await new Promise((r) => setTimeout(r, 5));
  q.cancel();
  q.push(slow('h', true, 1));
  assert.equal(await q.flush(), false, '버린 입력은 닿지 않은 것으로 알린다');
  assert.deepEqual(order.slice(-2), ['f', 'h'], 'g는 보내지 않고, 끊긴 뒤 새로 넣은 h는 보낸다');
});

test('화면 스트림 end: 넘겨받기가 아직 열려 있으면 다른 화면에서 연 것이고, 끝난 상태면 끝남이다', () => {
  assert.equal(screenEnd(ho(1, 'active')), 'elsewhere');
  assert.equal(screenEnd(ho(1, 'pending')), 'elsewhere');
  for (const s of ['returned', 'denied', 'idle', 'expired', 'closed'] as const) assert.equal(screenEnd(ho(1, s)), 'ended', s);
  assert.equal(screenEnd(undefined), 'ended');
});
