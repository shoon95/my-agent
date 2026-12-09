import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { approvalRows, findFocus } from '../src/features/approvals/format.ts';
import { type ChatAction, type ChatState, initialChatState, reduce } from '../src/features/chat/state.ts';
import type { LoginAnswer, LoginRequest } from '../src/features/logins/api.ts';
import { answerError, emptyForm, fieldLabel, type LoginForm, sendAnswer, toAnswer } from '../src/features/logins/form.ts';
import { pendingLogins, reloadLogins, screenLogins, shownLoginStatus, threadLogins } from '../src/features/logins/state.ts';

const req = (id: number, status: LoginRequest['status'] = 'pending', extra: Partial<LoginRequest> = {}): LoginRequest => ({
  id,
  runId: 7,
  botId: 'assistant',
  kind: 'login',
  origin: 'https://shop.example.test',
  site: 'shop.example.test',
  title: '로그인',
  fields: [
    { name: 'username', label: '아이디' },
    { name: 'password', label: '비밀번호' },
  ],
  status,
  failures: 0,
  blocked: false,
  createdAt: 1000 + id,
  expiresAt: 600_000 + id,
  decidedAt: status === 'pending' || status === 'answered' ? null : 2000 + id,
  ...extra,
});
const ev = (r: LoginRequest): ChatAction => ({ type: 'event', name: 'login_request', data: { botId: r.botId, runId: r.runId, request: r } });
const play = (actions: ChatAction[], from: ChatState = initialChatState) => actions.reduce(reduce, from);

test('로그인 요청은 생길 때 대화에 뜨고, 넣는 중 → 성공·실패로 바뀌며 뒤로 돌아가지 않는다', () => {
  let s = play([ev(req(1)), ev(req(2, 'pending', { botId: 'researcher' }))]);
  assert.deepEqual(threadLogins(s.logins, 'assistant').map((r) => r.id), [1]);
  assert.deepEqual(pendingLogins(s.logins).map((r) => r.id), [1, 2]);

  s = play([ev(req(1, 'answered')), ev(req(1, 'succeeded'))], s);
  assert.equal(s.logins[1].status, 'succeeded');
  // 늦게 온 앞 단계 상태로 되돌아가지 않는다.
  s = play([ev(req(1, 'answered')), ev(req(1))], s);
  assert.equal(s.logins[1].status, 'succeeded');
  assert.equal(threadLogins(s.logins, 'assistant').length, 1);

  s = play([ev(req(2, 'answered', { botId: 'researcher' })), ev(req(2, 'failed', { botId: 'researcher', failures: 2 }))], s);
  assert.equal(s.logins[2].status, 'failed');
  assert.equal(s.logins[2].failures, 2);
});

test('연속 실패로 멈추면(login_blocked) 같은 봇·사이트 카드에 멈춤이 표시된다', () => {
  let s = play([ev(req(1, 'failed', { failures: 1 })), ev(req(2, 'pending', { origin: 'https://other.example.test' }))]);
  s = reduce(s, {
    type: 'event',
    name: 'login_blocked',
    data: { botId: 'assistant', runId: null, login: { id: 9, botId: 'assistant', origin: 'https://shop.example.test', failures: 3, blocked: true } },
  });
  assert.equal(s.logins[1].blocked, true);
  assert.equal(s.logins[1].failures, 1); // 그 요청 때의 실패 횟수는 그대로
  assert.equal(s.logins[2].blocked, false);
  // 모양이 맞지 않는 이벤트는 무시한다.
  assert.equal(reduce(s, { type: 'event', name: 'login_blocked', data: { botId: 'assistant', login: null } }), s);
  assert.equal(reduce(s, { type: 'event', name: 'login_request', data: { botId: 'assistant', request: { id: 'x' } } }), s);
});

test('reset은 끝나지 않은 요청만 숨기고, reset 전 응답의 기다림·넣는 중은 버리며 끝난 상태는 받는다', () => {
  const s = play([ev(req(1)), ev(req(2, 'answered')), ev(req(3, 'denied')), { type: 'reset' }]);
  // 끝나지 않은 요청(1·2)은 숨기고(상태 모름), 끝난 요청(3)은 그대로 둔다.
  assert.deepEqual(Object.values(s.logins).map((r) => [r.id, !!r.stale]), [[1, true], [2, true], [3, false]]);
  assert.deepEqual(pendingLogins(s.logins), []);
  assert.deepEqual(threadLogins(s.logins, 'assistant'), []);
  const t = play([ev(req(1)), ev(req(3)), ev(req(3, 'denied')), { type: 'reset' }]);
  assert.deepEqual(threadLogins(t.logins, 'assistant').map((r) => r.id), [3]);

  assert.equal(reduce(t, { type: 'logins', epoch: t.epoch - 1, requests: [req(4)] }), t);
  const late = reduce(t, { type: 'logins', epoch: t.epoch - 1, requests: [req(4, 'expired')] });
  assert.equal(late.logins[4].status, 'expired');
  assert.deepEqual(threadLogins(late.logins, 'assistant').map((r) => r.id), [3]); // 본 적 없는 요청은 대화에 띄우지 않는다

  const fresh = reduce(t, { type: 'logins', epoch: t.epoch, requests: [req(5), req(6, 'answered')] });
  assert.deepEqual(threadLogins(fresh.logins, 'assistant').map((r) => r.id), [3, 5, 6]);
});

test('reset 전에 본 요청이 끊긴 사이 끝났으면, 다시 읽은 결과가 원래 카드로 보인다', () => {
  // 비밀번호를 보내 넣는 중(answered)일 때 끊겼고, 그 사이 실패했다.
  const s = play([ev(req(2)), ev(req(2, 'answered')), { type: 'reset' }]);
  assert.deepEqual(threadLogins(s.logins, 'assistant'), []);
  const after = reduce(s, { type: 'logins', epoch: s.epoch, requests: [req(2, 'failed', { failures: 1 })] });
  assert.deepEqual(threadLogins(after.logins, 'assistant').map((r) => [r.id, r.status]), [[2, 'failed']]);
  assert.deepEqual(screenLogins(after.logins).map((r) => r.id), [2]);
  // reset 전에 보낸 응답이라도 끝난 상태면 받는다.
  const late = reduce(s, { type: 'logins', epoch: s.epoch - 1, requests: [req(2, 'succeeded')] });
  assert.equal(threadLogins(late.logins, 'assistant')[0]?.status, 'succeeded');
  // 아직 넣는 중이면 다시 보인다.
  const still = reduce(s, { type: 'logins', epoch: s.epoch, requests: [req(2, 'answered')] });
  assert.deepEqual(threadLogins(still.logins, 'assistant').map((r) => r.status), ['answered']);
});

test('재연결 목록은 기다림 → 넣는 중 → 최근 순서로 넣어, 끊긴 사이 생겨 곧 만료된 요청도 만료 카드로 보인다', async () => {
  const s = play([{ type: 'reset' }]);
  // 최근 목록(만료)이 먼저 오고 넣는 중 목록은 실패해도, 기다림 목록의 pending을 먼저 넣는다.
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const requests = await reloadLogins(async (o) => {
    if (o.status === 'pending') return wait(30).then(() => ({ requests: [req(5)] }));
    if (o.status === 'answered') throw new Error('network');
    return { requests: [req(5, 'expired')] };
  });
  assert.deepEqual(requests.map((r) => [r.id, r.status]), [[5, 'pending'], [5, 'expired']]);
  const both = reduce(s, { type: 'logins', epoch: s.epoch, requests });
  assert.deepEqual(threadLogins(both.logins, 'assistant').map((r) => [r.id, r.status]), [[5, 'expired']]);
  // 기다림 목록 조회가 실패해 최근 목록만 왔으면, 처음 보는 끝난 요청은 카드로 끼어들지 않는다.
  const recentOnly = reduce(s, { type: 'logins', epoch: s.epoch, requests: [req(6, 'expired')] });
  assert.deepEqual(threadLogins(recentOnly.logins, 'assistant'), []);
});

test('단톡방 실행의 로그인 요청과 멈춤도 받는다(봇이 답을 기다린다)', () => {
  const roomRun: ChatAction = {
    type: 'event',
    name: 'run',
    data: { botId: 'assistant', runId: 7, run: { id: 7, status: 'running', roomId: 3 } },
  };
  const s = play([roomRun, ev(req(1))]);
  assert.deepEqual(pendingLogins(s.logins).map((r) => r.id), [1]);
  const blocked = reduce(s, {
    type: 'event',
    name: 'login_blocked',
    data: { botId: 'assistant', runId: 7, roomId: 3, login: { botId: 'assistant', origin: req(1).origin } },
  });
  assert.equal(blocked.logins[1].blocked, true);
});

test('만료 시각이 지나면 알림 전이라도 만료로 보이고, 승인 화면은 끝나지 않은 요청을 먼저 보인다', () => {
  assert.equal(shownLoginStatus(req(1), 700_000), 'expired');
  assert.equal(shownLoginStatus(req(1), 1000), 'pending');
  assert.equal(shownLoginStatus(req(1, 'answered'), 700_000), 'answered');

  const s = play([ev(req(1)), ev(req(1, 'denied')), ev(req(2)), ev(req(3, 'answered'))]);
  assert.deepEqual(screenLogins(s.logins).map((r) => r.id), [2, 3, 1]);

  const rows = approvalRows([], [], false, screenLogins(s.logins));
  assert.deepEqual(rows.slice(0, 4).map((r) => r.key), ['h-logins', 'l-2', 'l-3', 'l-1']);
  assert.deepEqual(findFocus(rows, 3, true, 'login'), { kind: 'found', index: 2 });
  assert.deepEqual(findFocus(rows, 3, true), { kind: 'missing' }); // 같은 번호라도 승인을 찾을 때는 로그인 줄을 고르지 않는다
  assert.deepEqual(findFocus(rows, 8, false, 'login'), { kind: 'waiting' });
  // 로그인 요청이 없으면 절을 그리지 않는다.
  assert.equal(approvalRows([], [], false)[0].key, 'h-pending');
});

const SECRETS = { username: 'demo-user-4471', password: 'pw-Fake-2093', code: '559012' };
const filled: LoginForm = { username: SECRETS.username, password: SECRETS.password, code: '', save: 'session' };

test('값 검사: 아이디 칸이 있을 때만 아이디가 필요하고, 코드는 공백 없이 32자까지', () => {
  assert.deepEqual(toAnswer(req(1), filled), { body: { username: SECRETS.username, password: SECRETS.password, save: 'session' } });
  assert.deepEqual(toAnswer(req(1), { ...filled, save: 'password' }), { body: { username: SECRETS.username, password: SECRETS.password, save: 'password' } });
  assert.deepEqual(toAnswer(req(1), { ...filled, username: '' }), { error: '아이디를 넣어 주세요.' });
  assert.deepEqual(toAnswer(req(1), { ...filled, password: '' }), { error: '비밀번호를 넣어 주세요.' });
  const pwOnly = req(1, 'pending', { fields: [{ name: 'password', label: '' }] });
  assert.deepEqual(toAnswer(pwOnly, { ...filled, username: '' }), { body: { username: '', password: SECRETS.password, save: 'session' } });
  assert.equal(fieldLabel(pwOnly, 'password'), '비밀번호');
  // 칸 이름은 앱이 정한다. 사이트가 붙인 이름은 출처를 밝혀 뒤에 붙인다.
  assert.equal(fieldLabel(req(1, 'pending', { fields: [{ name: 'username', label: '이메일' }] }), 'username'), '아이디 (사이트 표기: 이메일)');
  assert.equal(fieldLabel(req(1), 'username'), '아이디');
  // 사이트가 아이디 칸에 '비밀번호'라고 붙여도 칸 이름은 아이디다.
  assert.match(fieldLabel(req(1, 'pending', { fields: [{ name: 'username', label: '비밀번호' }] }), 'username'), /^아이디 /);
  assert.ok('error' in toAnswer(req(1), { ...filled, password: 'x'.repeat(513) }));

  const code = req(2, 'pending', { kind: 'code', fields: [{ name: 'code', label: '인증 코드' }] });
  assert.deepEqual(toAnswer(code, { ...emptyForm, code: ` ${SECRETS.code} ` }), { body: { code: SECRETS.code } });
  for (const bad of ['', '   ', '12 34', '1'.repeat(33)]) assert.ok('error' in toAnswer(code, { ...emptyForm, code: bad }), bad);
  // 오류 글에는 넣은 값이 들어가지 않는다.
  for (const f of [{ ...emptyForm, code: `${SECRETS.code} 1` }, { ...emptyForm, code: SECRETS.code.repeat(6) }]) {
    const r = toAnswer(code, f);
    assert.ok('error' in r && !r.error.includes(SECRETS.code));
  }
});

/** 값이 어디로 흐르는지 기록하는 가짜. 값은 answer로만 나가야 한다. */
function harness(form: LoginForm, fail?: { code: string; message: string }) {
  let current = { ...form };
  const sent: LoginAnswer[] = [];
  const order: string[] = [];
  let state = reduce(initialChatState, ev(req(1)));
  const deps = {
    answer: async (id: number, body: LoginAnswer) => {
      order.push('answer');
      // 보내는 순간 카드 입력은 이미 비어 있어야 한다.
      assert.deepEqual(current, { ...emptyForm, save: form.save });
      sent.push(body);
      if (fail) throw Object.assign(new Error(fail.message), { code: fail.code });
      return { request: req(id, 'answered') };
    },
    clear: () => {
      order.push('clear');
      current = { ...emptyForm, save: current.save };
    },
    received: (r: LoginRequest) => {
      state = reduce(state, { type: 'logins', epoch: state.epoch, requests: [r] });
      state = reduce(state, ev(req(1, 'succeeded')));
    },
  };
  return { deps, sent, order, current: () => current, state: () => state };
}

const leaks = (x: unknown) => Object.values(SECRETS).filter((v) => JSON.stringify(x).includes(v));

test('보내면 서버로 보내기 전에 입력을 비우고, 값은 api 호출로만 나가며 상태에는 남지 않는다', async () => {
  const h = harness(filled);
  assert.equal(await sendAnswer(req(1), filled, h.deps), null);
  assert.deepEqual(h.order, ['clear', 'answer']);
  assert.deepEqual(h.sent, [{ username: SECRETS.username, password: SECRETS.password, save: 'session' }]);
  assert.deepEqual(h.current(), emptyForm);
  assert.equal(h.state().logins[1].status, 'succeeded');
  assert.deepEqual(leaks(h.state()), []);
});

test('보내다 실패해도 입력은 비워진 채이고, 오류 글은 앱이 정한 말이라 값이 섞이지 않는다', async () => {
  // 서버(또는 중간 장비)가 오류 글에 값을 섞어 돌려줘도 그 글을 보이지 않는다.
  const h = harness(filled, { code: 'bad_login', message: `틀림: ${SECRETS.password}` });
  const res = await sendAnswer(req(1), filled, h.deps);
  assert.deepEqual(res, { error: answerError('bad_login'), code: 'bad_login' });
  assert.deepEqual(h.current(), emptyForm);
  assert.deepEqual(leaks(res), []);
  assert.deepEqual(leaks(h.state()), []);

  const off = harness(filled, { code: 'offline', message: 'x' });
  assert.match((await sendAnswer(req(1), filled, off.deps))?.error ?? '', /연결/);
  assert.equal(answerError('secrets_unavailable').includes('로그인 상태만 기억'), true);
  assert.equal(answerError('something_new'), answerError(null));
});

test('검사에 걸리면 보내지도 비우지도 않는다(고쳐서 다시 보낼 수 있게)', async () => {
  const form = { ...filled, password: '' };
  const h = harness(form);
  const res = await sendAnswer(req(1), form, h.deps);
  assert.deepEqual(res, { error: '비밀번호를 넣어 주세요.', code: null });
  assert.deepEqual(h.order, []);
  assert.equal(h.current().username, SECRETS.username);
});

test('로그인 기능 코드는 값을 기기 저장소·로그에 쓰지 않는다', () => {
  const dir = join(import.meta.dirname, '../src/features/logins');
  const bad = /console\.|AsyncStorage|SecureStore|expo-secure-store|localStorage|sessionStorage|features\/auth\/storage/;
  const found = readdirSync(dir).filter((f) => bad.test(readFileSync(join(dir, f), 'utf8')));
  assert.deepEqual(found, [], `로그인 기능 파일이 저장소·로그를 써요: ${found.join(', ')}. 입력값은 카드 지역 상태에만 두세요.`);
});

test('저장된 로그인 표시: 저장 방식, 실패·멈춤, 마지막 사용, 사용 기록 한 줄', async () => {
  const { SAVE_LABEL, savedState, lastUsedText, historyLine } = await import('../src/features/logins/saved.ts');
  assert.equal(SAVE_LABEL.password, '비밀번호도 저장');
  assert.equal(savedState({ failures: 0, blocked: false }), null);
  assert.deepEqual(savedState({ failures: 2, blocked: false }), { text: '연속 실패 2번', strong: false });
  assert.equal(savedState({ failures: 3, blocked: true })?.strong, true);
  assert.equal(lastUsedText({ lastUsedAt: null }, Date.now()), '아직 쓰지 않음');
  const now = new Date(2026, 11, 9, 15, 0).getTime();
  assert.equal(lastUsedText({ lastUsedAt: new Date(2026, 11, 9, 9, 5).getTime() }, now), '오전 9:05에 사용');
  assert.deepEqual(historyLine({ kind: 'code', status: 'failed', createdAt: new Date(2026, 11, 8, 13, 0).getTime() }, now), {
    when: '어제 오후 1:00',
    what: '인증 코드',
    result: '실패',
    failed: true,
  });
});

test('지우기 뒤 이동: 상세 화면이 아직 보일 때만 뒤로 가고, 응답 전에 목록으로 돌아갔으면 그 자리에 둔다', async () => {
  const { afterRemove } = await import('../src/features/logins/saved.ts');
  assert.equal(afterRemove(true, true, true), 'back');
  assert.equal(afterRemove(true, false, false), 'stay', '응답 전에 목록으로 돌아갔으면 연결 화면까지 밀려나지 않는다');
  assert.equal(afterRemove(true, true, false), 'refresh', '알림 등으로 가려졌으면 뒤로 가지 않고 지운 결과를 반영한다');
  for (const [open, focused] of [[true, true], [true, false], [false, false]])
    assert.equal(afterRemove(false, open, focused), 'error');
  // 상세 화면은 이 판단을 거쳐서만 뒤로 간다(화면이 닫혔거나 가려졌는지 함께 넘긴다).
  const screen = readFileSync(join(import.meta.dirname, '../src/app/logins/[id].tsx'), 'utf8');
  assert.match(screen, /afterRemove\(await removeSaved\(\), shown\.current, nav\.isFocused\(\)\)/);
  // 가려진 채 지웠으면 확인창·로딩·두 번 누름 막기를 풀고 다시 읽는다.
  const refresh = screen.slice(screen.indexOf("if (next === 'refresh')"), screen.indexOf("setError('지우지"));
  for (const step of ['setConfirm(false)', 'setRemoving(false)', 'busy.current = false', 'setRemoved(true)'])
    assert.ok(refresh.includes(step), `refresh에서 ${step}`);
  // 지운 것으로 표시하면 다시 읽기 결과와 상관없이 상세 대신 '없는 저장 로그인' 안내가 보인다.
  assert.match(screen, /const l = removed \? undefined : data\?\.login;/);
  assert.match(screen, /!l \? \(\s*<Text[^>]*>없는 저장 로그인이에요/);
  assert.doesNotMatch(screen, /if \(await removeSaved\(\)\) return goBack/);
});
